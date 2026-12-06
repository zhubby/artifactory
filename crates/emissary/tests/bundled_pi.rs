//! [INPUT]: 内嵌 Pi 的原生程序、mTLS 控制夹具和固定模型响应。
//! [OUTPUT]: 验证默认 Pi 登记、模型未授权状态、流式诊断和实测预检。
//! [POS]: 原生发行资产验证入口。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
mod support;

use artifactory_emissary::{config::atomic_json, ota, protocol as pb};
use pb::{
    acp::{
        CAPABILITY, DiagnosticInput, DiagnosticKind, DiagnosticState, Evidence,
        PREFLIGHT_CAPABILITY, PREFLIGHT_EVIDENCE_ID, PreflightInput, StartTask, TaskGrant,
        TaskUpdate,
    },
    acp_capabilities::{AcpHealth, AdapterCatalog, AdapterState, PREFLIGHT_ADAPTERS_KEY},
    nodes::MetadataSnapshot,
};
use serde_json::{Value, json};
use std::{path::Path, process::Stdio, sync::Arc, time::Duration};
use tokio::{process::Command, time::timeout};
use tonic::Status;
use uuid::Uuid;

#[tokio::test]
#[ignore = "需要 ARTIFACTORY_BUNDLED_PI_BINARY 指向最终原生发行文件"]
async fn bundled_pi_uses_device_session_for_model_access() {
    let binary = std::env::var_os("ARTIFACTORY_BUNDLED_PI_BINARY")
        .expect("需要指定内嵌 Pi 的 Emissary 程序");
    let disabled = exercise(binary.as_ref(), false);
    let enabled = exercise(binary.as_ref(), true);
    timeout(Duration::from_secs(75), async {
        tokio::join!(disabled, enabled);
    })
    .await
    .expect("内置 Pi 验证超时");
}

async fn exercise(binary: &Path, allow_model: bool) {
    let directory = tempfile::tempdir().unwrap();
    let mut peer = support::Fixture::start(directory.path(), &[&rustls::version::TLS13]).await;
    assert!(peer.cfg.acp.adapters.is_empty());
    let config = directory.path().join("emissary.json");
    peer.cfg.save(&config).unwrap();
    let ota_dir = peer.cfg.root.join("ota");
    atomic_json(&ota_dir.join("state.json"), &ota::State::default()).unwrap();
    let mut runtime = Command::new(binary)
        .args(["run", "--config"])
        .arg(&config)
        .env("ARTIFACTORY_OTA_DIRECTORY", &ota_dir)
        .stdin(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let runtime_input = runtime.stdin.take().expect("运行程序需要 OTA 输入管道");
    let mut connection = tokio::select! {
        connection = peer.connection() => connection,
        exit = runtime.wait() => panic!("发行程序在登记 Pi 前退出: {exit:?}"),
    };
    let hello: Value = serde_json::from_str(&connection.hello.payload_json).unwrap();
    let startup: MetadataSnapshot = serde_json::from_value(hello["startup"].clone()).unwrap();
    let catalog = AdapterCatalog::from_startup(&startup)
        .unwrap()
        .expect("发行程序未登记内置 Pi");
    assert_eq!(catalog.adapters.len(), 1);
    assert_eq!(catalog.adapters[0].id, "pi");
    assert!(
        startup
            .capabilities
            .iter()
            .any(|flag| flag == PREFLIGHT_CAPABILITY)
    );
    assert_eq!(startup.metadata[PREFLIGHT_ADAPTERS_KEY], json!(["pi"]));
    let session = Uuid::new_v4();
    let mut task = StartTask {
        grant: TaskGrant {
            task_id: Uuid::new_v4(),
            node_id: peer.cfg.emissary_id.parse().unwrap(),
            startup_id: startup.startup_id,
            control_session: session,
            grant_id: Uuid::new_v4(),
            expires_at_ms: 0,
        },
        adapter_id: "pi".into(),
        source_digest: "a".repeat(64),
        input_digest: String::new(),
        input: DiagnosticInput {
            kind: DiagnosticKind::Sdk,
            evidence: vec![Evidence {
                id: "log-1".into(),
                text: "SDK 12 found, SDK 13 required".into(),
            }],
        },
        preflight: None,
        source_trial: None,
        maintenance: None,
    };
    let probe_scope = pb::AcpModelRequest {
        startup_id: startup.startup_id.to_string(),
        control_session: session.to_string(),
        grant_json: String::new(),
    };
    let scope = probe_scope.clone();
    peer.set_acp_model(
        Arc::new(move |request| {
            if allow_model && request == &scope {
                Ok(model_profile())
            } else {
                Err(Status::permission_denied("model access disabled"))
            }
        }),
        Arc::new(move |call| diagnose(&probe_scope, "probe-1", call)),
    );
    connection
        .commands
        .send(pb::Command {
            kind: "capabilities_ack".into(),
            signing_session_id: session.to_string(),
            payload_json: json!({
                "schema_version": 1,
                "server_time_ms": chrono::Utc::now().timestamp_millis(),
                "responses": [CAPABILITY, PREFLIGHT_CAPABILITY]
            })
            .to_string(),
            ..Default::default()
        })
        .await
        .unwrap();
    let expected_state = if allow_model {
        AdapterState::Ready
    } else {
        AdapterState::AuthenticationRequired
    };
    let mut last_health = None;
    timeout(Duration::from_secs(30), async {
        loop {
            let event = connection.event("heartbeat").await;
            let heartbeat: Value = serde_json::from_str(&event.payload_json).unwrap();
            let health: AcpHealth =
                serde_json::from_value(heartbeat["diagnostics"]["acp"].clone()).unwrap();
            health.validate(&catalog).unwrap();
            let ready = health.adapters.iter().any(|adapter| {
                adapter.id == "pi"
                    && adapter.state == expected_state
                    && adapter.free_slots == u8::from(allow_model)
            });
            last_health = Some(health);
            if ready {
                break;
            }
        }
    })
    .await
    .unwrap_or_else(|_| panic!("Pi 未进入 {expected_state:?}，最后一次观测为 {last_health:?}"));
    for preflight in [false, true].into_iter().filter(|_| allow_model) {
        task.grant.task_id = Uuid::new_v4();
        task.grant.grant_id = Uuid::new_v4();
        task.grant.expires_at_ms = chrono::Utc::now().timestamp_millis() + 14_500;
        task.preflight = preflight.then(|| PreflightInput {
            objective: "Measure Git availability".into(),
            probes: vec!["git".into()],
        });
        task.input_digest = task.computed_input_digest().unwrap();
        let task_scope = pb::AcpModelRequest {
            startup_id: startup.startup_id.to_string(),
            control_session: session.to_string(),
            grant_json: serde_json::to_string(&task.grant).unwrap(),
        };
        let scope = task_scope.clone();
        peer.set_acp_model(
            Arc::new(move |request| {
                if request == &scope {
                    Ok(model_profile())
                } else {
                    Err(Status::permission_denied("wrong task scope"))
                }
            }),
            Arc::new(move |call| diagnose(&task_scope, "log-1", call)),
        );
        connection
            .commands
            .send(pb::Command {
                kind: "acp_start".into(),
                command_id: task.grant.task_id.to_string(),
                signing_session_id: session.to_string(),
                payload_json: serde_json::to_string(&task).unwrap(),
                ..Default::default()
            })
            .await
            .unwrap();
        let update = timeout(Duration::from_secs(20), async {
            loop {
                let event = connection.event("acp_update").await;
                let update: TaskUpdate = serde_json::from_str(&event.payload_json).unwrap();
                if update.grant.task_id == task.grant.task_id
                    && update.state != DiagnosticState::Running
                {
                    break update;
                }
            }
        })
        .await
        .expect("内置 Pi 未返回工单终态");
        assert_eq!(update.state, DiagnosticState::Succeeded, "{update:?}");
        assert_eq!(update.grant, task.grant);
        assert!(update.cleaned_up);
        let result = update.result.unwrap();
        if preflight {
            assert_eq!(result.evidence_ids, [PREFLIGHT_EVIDENCE_ID]);
            let observation = update.preflight_observation.unwrap();
            assert!(
                task.preflight
                    .as_ref()
                    .unwrap()
                    .valid_observation(&observation)
            );
        } else {
            assert_eq!(result.summary, "SDK version mismatch");
            assert_eq!(result.evidence_ids, ["log-1"]);
        }
        assert_eq!(
            std::fs::read_dir(peer.cfg.root.join("acp-sessions"))
                .unwrap()
                .count(),
            0
        );
    }
    drop(runtime_input);
    assert!(
        timeout(Duration::from_secs(15), runtime.wait())
            .await
            .unwrap()
            .unwrap()
            .success()
    );
}

fn model_profile() -> pb::AcpModelReply {
    pb::AcpModelReply {
        api: "openai-completions".into(),
        model: "fixture-model".into(),
        parameters_json: "{}".into(),
    }
}

fn diagnose(
    scope: &pb::AcpModelRequest,
    evidence: &str,
    call: &pb::AcpModelCall,
) -> Result<Vec<pb::AcpModelChunk>, Status> {
    if call.scope.as_ref() != Some(scope) || call.path != "/v1/chat/completions" {
        return Err(Status::permission_denied("wrong request scope"));
    }
    let body: Value = serde_json::from_slice(&call.body).unwrap();
    assert_eq!(body["model"], "fixture-model");
    assert_eq!(body["stream"], true);
    assert!(body["messages"].to_string().contains(evidence));
    let tools = body["tools"].as_array().filter(|tools| !tools.is_empty());
    let tool_result = body["messages"]
        .as_array()
        .unwrap()
        .iter()
        .find(|message| message["role"] == "tool");
    let (delta, stop) = if let Some(tool_result) = tool_result {
        assert!(
            tool_result["content"]
                .to_string()
                .contains(PREFLIGHT_EVIDENCE_ID)
        );
        let result = json!({
            "summary": "Measured Git availability",
            "evidence_ids": [PREFLIGHT_EVIDENCE_ID],
            "recommendations": []
        });
        (
            json!({"role": "assistant", "content": result.to_string()}),
            "stop",
        )
    } else if let Some(tools) = tools {
        assert_eq!(tools.len(), 1);
        assert_eq!(
            tools[0]["function"]["name"],
            "emissary_preflight_probe_tool"
        );
        (
            json!({"role":"assistant","tool_calls":[{
                "index":0,"id":"fixture-git","type":"function","function":{
                    "name":"emissary_preflight_probe_tool","arguments":"{\"id\":\"git\"}"
                }
            }]}),
            "tool_calls",
        )
    } else {
        let result = json!({
            "summary": "SDK version mismatch",
            "evidence_ids": [evidence],
            "recommendations": ["Select SDK 13"]
        });
        (
            json!({"role": "assistant", "content": result.to_string()}),
            "stop",
        )
    };
    let chunk = |delta, finish_reason| {
        let object = json!({
            "id": "fixture-completion",
            "object": "chat.completion.chunk",
            "created": 1,
            "model": "fixture-model",
            "choices": [{"index": 0, "delta": delta, "finish_reason": finish_reason}]
        });
        pb::AcpModelChunk {
            data: format!("data: {object}\n\n").into_bytes(),
            ..Default::default()
        }
    };
    Ok(vec![
        pb::AcpModelChunk {
            status: 200,
            content_type: "text/event-stream".into(),
            ..Default::default()
        },
        chunk(delta, Value::Null),
        chunk(json!({}), json!(stop)),
        pb::AcpModelChunk {
            data: b"data: [DONE]\n\n".to_vec(),
            ..Default::default()
        },
    ])
}
