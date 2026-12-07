//! [INPUT]: 依赖真实 Runner 与 mTLS 控制流夹具。
//! [OUTPUT]: 验证握手和业务心跳超时重连与启动身份保留。
//! [POS]: 控制会话的集成回归。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
mod support;
use artifactory_emissary::protocol as pb;
use std::time::Duration;
use tokio_util::sync::CancellationToken;

#[tokio::test]
async fn control_retries_when_stream_handshake_stalls() {
    use artifactory_emissary::runner;
    use std::sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    };

    let root = tempfile::tempdir().unwrap();
    let mut fixture = support::Fixture::start(root.path(), &[&rustls::version::TLS13]).await;
    let stalled = Arc::new(AtomicBool::new(false));
    fixture.set_hello_hook(Arc::new(move |_| {
        let first = !stalled.swap(true, Ordering::SeqCst);
        Box::pin(async move {
            if first {
                std::future::pending::<()>().await;
            }
            Ok(())
        })
    }));
    let cancel = CancellationToken::new();
    let cfg = fixture.cfg.clone();
    let token = cancel.clone();
    let runner = tokio::spawn(async move { runner::run(cfg, token).await });
    let mut connection = fixture.connection_after(Duration::from_secs(50)).await;
    let payload: serde_json::Value = serde_json::from_str(&connection.hello.payload_json).unwrap();
    assert_eq!(payload["diagnostics"]["connection"]["reconnect_count"], 1);
    assert_eq!(
        payload["diagnostics"]["connection"]["last_disconnect_reason"],
        "handshake_timeout"
    );
    connection.event("heartbeat").await;
    cancel.cancel();
    tokio::time::timeout(Duration::from_secs(10), runner)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
}

#[tokio::test]
async fn control_reconnects_when_negotiated_heartbeat_ack_stops() {
    use artifactory_emissary::runner;
    use artifactory_emissary_protocol::commands::HEARTBEAT_ACK_CAPABILITY;
    use serde_json::{Value, json};
    use uuid::Uuid;

    let root = tempfile::tempdir().unwrap();
    let mut fixture = support::Fixture::start(root.path(), &[&rustls::version::TLS13]).await;
    let cancel = CancellationToken::new();
    let cfg = fixture.cfg.clone();
    let token = cancel.clone();
    let runner = tokio::spawn(async move { runner::run(cfg, token).await });
    let mut first = fixture.connection().await;
    let hello: Value = serde_json::from_str(&first.hello.payload_json).unwrap();
    assert!(
        hello["startup"]["capabilities"]
            .as_array()
            .unwrap()
            .iter()
            .any(|value| value == HEARTBEAT_ACK_CAPABILITY)
    );
    let session = Uuid::new_v4();
    first
        .commands
        .send(pb::Command {
            kind: "capabilities_ack".into(),
            signing_session_id: session.to_string(),
            payload_json: json!({
                "schema_version": 1,
                "server_time_ms": chrono::Utc::now().timestamp_millis(),
                "responses": [HEARTBEAT_ACK_CAPABILITY],
            })
            .to_string(),
            ..Default::default()
        })
        .await
        .unwrap();
    let heartbeat = first.event("heartbeat").await;
    first
        .commands
        .send(pb::Command {
            kind: "heartbeat_ack".into(),
            request_id: heartbeat.command_id,
            signing_session_id: session.to_string(),
            ..Default::default()
        })
        .await
        .unwrap();
    let heartbeat = first.event("heartbeat").await;
    let payload: Value = serde_json::from_str(&heartbeat.payload_json).unwrap();
    assert!(payload["diagnostics"]["connection"]["last_ack_at"].is_string());

    // 保持服务端流与 HTTP/2 活跃，仅停止业务心跳确认。
    tokio::time::timeout(Duration::from_secs(40), async {
        while first.events.recv().await.is_some() {}
    })
    .await
    .expect("missing heartbeats must close the control stream");
    let mut second = fixture.connection().await;
    let hello2: Value = serde_json::from_str(&second.hello.payload_json).unwrap();
    assert_eq!(hello2["startup"], hello["startup"]);
    assert_eq!(hello2["diagnostics"]["connection"]["reconnect_count"], 1);
    assert_eq!(
        hello2["diagnostics"]["connection"]["last_disconnect_reason"],
        "heartbeat_ack_timeout"
    );
    let heartbeat = second.event("heartbeat").await;
    let payload: Value = serde_json::from_str(&heartbeat.payload_json).unwrap();
    assert_eq!(payload["diagnostics"]["connection"]["state"], "connected");
    cancel.cancel();
    tokio::time::timeout(Duration::from_secs(10), runner)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
}
