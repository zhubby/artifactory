//! [INPUT]: 依赖真实 mTLS 会话、规划工具入口和独立 PostgreSQL。
//! [OUTPUT]: 验证 ACP 能力协商、实测预检投影、健康时效和授权查询。
//! [POS]: 设备握手与项目构建查询的跨服务验收。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;
use artifactory_emissary_protocol::{
    acp::{CAPABILITY, PREFLIGHT_CAPABILITY},
    acp_capabilities::{METADATA_KEY, PREFLIGHT_ADAPTERS_KEY},
    commands,
    nodes::MetadataSnapshot,
};
use std::collections::BTreeMap;

fn health(state: &str, free_slots: u8) -> Value {
    json!({"adapters":[{"id":"codex","state":state,"free_slots":free_slots}]})
}

async fn connect_acp(
    device: &mut Device,
    snapshot: &MetadataSnapshot,
    observation: Option<Value>,
) -> (
    mpsc::Sender<pb::EmissaryEvent>,
    tonic::Streaming<pb::Command>,
    Uuid,
) {
    let (events, stream) = mpsc::channel(8);
    let mut payload = json!({"startup":snapshot});
    if let Some(observation) = observation {
        payload["diagnostics"]["acp"] = observation;
    }
    events
        .send(pb::EmissaryEvent {
            kind: "hello".into(),
            emissary_id: device.id.to_string(),
            protocol_major: 1,
            payload_json: payload.to_string(),
            ..Default::default()
        })
        .await
        .unwrap();
    let mut commands = device
        .client
        .connect(ReceiverStream::new(stream))
        .await
        .unwrap()
        .into_inner();
    let session = read_acp_ack(&mut commands).await;
    (events, commands, session)
}

async fn read_acp_ack(commands: &mut tonic::Streaming<pb::Command>) -> Uuid {
    let ack = commands.message().await.unwrap().unwrap();
    assert_eq!(ack.kind, "capabilities_ack");
    let capabilities: commands::CapabilitiesAck = serde_json::from_str(&ack.payload_json).unwrap();
    assert!(
        capabilities
            .responses
            .iter()
            .any(|value| value == CAPABILITY)
    );
    let session = Uuid::parse_str(&ack.signing_session_id).unwrap();
    assert_eq!(
        commands.message().await.unwrap().unwrap().kind,
        "metadata_ack"
    );
    session
}

async fn heartbeat(events: &mpsc::Sender<pb::EmissaryEvent>, node: Uuid, observation: Value) {
    events
        .send(pb::EmissaryEvent {
            kind: "heartbeat".into(),
            emissary_id: node.to_string(),
            protocol_major: 1,
            payload_json: json!({"diagnostics":{"acp":observation},"ota":{}}).to_string(),
            ..Default::default()
        })
        .await
        .unwrap();
}

async fn query(router: &axum::Router, run: Uuid, name: &str, arguments: Value) -> Value {
    let token = std::env::var("ARTIFACTORY_SERVICE_TOKEN").unwrap();
    let request = Request::builder()
        .method("POST")
        .uri("/internal/planning/tool")
        .header("content-type", "application/json")
        .header("authorization", format!("Bearer {token}"))
        .body(Body::from(
            json!({"run_id":run,"name":name,"arguments":arguments}).to_string(),
        ))
        .unwrap();
    let response = router.clone().oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    serde_json::from_slice(
        &axum::body::to_bytes(response.into_body(), 131072)
            .await
            .unwrap(),
    )
    .unwrap()
}

async fn planning_run(database: &Database, build: Uuid) -> Uuid {
    let run = Uuid::new_v4();
    sql::execute(&mut database.pool.clone(),
        "UPDATE builds SET status='planning',planning_context=jsonb_build_object('pool_ids',jsonb_build_array('00000000-0000-0000-0000-000000000001'),'signing_profiles','[]'::jsonb) WHERE id=$1",
        params![build]).await.unwrap();
    sql::execute(
        &mut database.pool.clone(),
        "INSERT INTO planning_runs(id,build_id,purpose,model_config) VALUES($1,$2,'initial','{}')",
        params![run, build],
    )
    .await
    .unwrap();
    run
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn node_acp_details_expose_only_the_authorized_summary() {
    let database = Database::with_workspace().await;
    let (_, authorized_build, _) = database.fixture().await;
    let (unrelated, _, _) = database.fixture().await;
    sql::execute(
        &mut database.pool.clone(),
        "UPDATE projects SET pool_ids='{}' WHERE id=$1",
        params![unrelated],
    )
    .await
    .unwrap();
    let certs = Certificates::new();
    let replica = Replica::start(database.state.clone(), &certs).await;
    let mut device = Device::new(&database.pool, &replica, &certs).await;
    let snapshot = MetadataSnapshot::new(
        Uuid::new_v4(),
        BTreeMap::from([
            (METADATA_KEY.into(), json!({"adapters":[{"id":"codex","adapter_version":"2.13.0","protocol_version":1,"model_origins":["https://model.example"]}]})),
            (PREFLIGHT_ADAPTERS_KEY.into(), json!(["codex"])),
        ]),
        vec![commands::CAPABILITY.into(), CAPABILITY.into(), PREFLIGHT_CAPABILITY.into()],
    )
    .unwrap();
    let (_events, _commands, _session) =
        connect_acp(&mut device, &snapshot, Some(health("ready", 1))).await;
    let viewer = Uuid::new_v4();
    let token = "node-acp-summary-viewer";
    let workspace = "00000000-0000-0000-0000-000000000001";
    sql::execute(&mut database.pool.clone(), "INSERT INTO users(id,username,password_hash,role) VALUES($1,'acp-viewer','unused','viewer')",params![viewer]).await.unwrap();
    sql::execute(
        &mut database.pool.clone(),
        "INSERT INTO sessions VALUES($1,$2,now()+interval '1 hour')",
        params![crypto::hash(token), viewer],
    )
    .await
    .unwrap();
    let router = api::router(database.state.clone());
    let read = |workspace: &str| {
        router.clone().oneshot(
            Request::builder()
                .uri(format!("/api/v1/nodes/{}/metadata", device.id))
                .header("cookie", format!("artifactory_session={token}"))
                .header("x-artifactory-workspace", workspace)
                .body(Body::empty())
                .unwrap(),
        )
    };
    let response = read(workspace).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body: Value = serde_json::from_slice(
        &axum::body::to_bytes(response.into_body(), 131072)
            .await
            .unwrap(),
    )
    .unwrap();
    let observed = body["acp"]["observed_at"].as_str().unwrap();
    assert!(chrono::DateTime::parse_from_rfc3339(observed).is_ok());
    assert_eq!(
        body["acp"]["adapters"],
        json!([{"id":"codex","adapter_version":"2.13.0","protocol_version":1,"state":"ready","available":true,"preflight_verified":true}])
    );
    assert_eq!(body["metadata"], json!({}));
    assert!(!body.to_string().contains("model.example"));
    assert!(!body.to_string().contains("control_session"));

    sql::execute(&mut database.pool.clone(),
        "DELETE FROM project_members WHERE user_id=$1 AND project_id=(SELECT project_id FROM builds WHERE id=$2)",
        params![viewer,authorized_build]).await.unwrap();
    assert_eq!(
        read(workspace).await.unwrap().status(),
        StatusCode::FORBIDDEN
    );
    replica.stop().await;
    database.close().await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL and ARTIFACTORY_SERVICE_TOKEN"]
async fn acp_capabilities_are_fenced_by_session_freshness_and_project() {
    let database = Database::with_workspace().await;
    let (_, build, _) = database.fixture().await;
    let run = planning_run(&database, build).await;
    let (private_project, private_build, _) = database.fixture().await;
    let private_run = planning_run(&database, private_build).await;
    sql::execute(
        &mut database.pool.clone(),
        "UPDATE projects SET pool_ids='{}' WHERE id=$1",
        params![private_project],
    )
    .await
    .unwrap();
    let certs = Certificates::new();
    let replica = Replica::start(database.state.clone(), &certs).await;
    let mut device = Device::new(&database.pool, &replica, &certs).await;
    let router = api::router(database.state.clone());
    let args = json!({"node_id":device.id});

    let legacy = query(&router, run, "get_node", args.clone()).await;
    assert_eq!(legacy["nodes"][0]["node_id"], json!(device.id));
    assert!(legacy["nodes"][0].get("acp").is_none());
    assert_eq!(legacy["nodes"][0]["execution_path"], "mcp");

    let snapshot = MetadataSnapshot::new(
        Uuid::new_v4(),
        BTreeMap::from([(
            "emissary.acp".into(),
            json!({"adapters":[{"id":"codex","adapter_version":"2.13.0","protocol_version":1,"model_origins":["https://model.example"]}]}),
        )]),
        vec![commands::CAPABILITY.into(), CAPABILITY.into()],
    )
    .unwrap();
    let (old_events, mut old_commands, first) =
        connect_acp(&mut device, &snapshot, Some(health("ready", 1))).await;
    let ready = query(&router, run, "get_node", args.clone()).await;
    assert_eq!(ready["nodes"][0]["execution_path"], "mcp");
    assert_eq!(
        ready["nodes"][0]["acp"]["adapters"][0],
        json!({
            "id":"codex","adapter_version":"2.13.0","protocol_version":1,"state":"ready","available":true
        })
    );
    assert_eq!(
        query(&router, private_run, "query_nodes", args.clone()).await["nodes"],
        json!([])
    );
    sql::execute(
        &mut database.pool.clone(),
        "UPDATE nodes SET acp_enabled=true WHERE id=$1",
        params![device.id],
    )
    .await
    .unwrap();
    let enabled = query(&router, run, "query_nodes", args.clone()).await;
    assert_eq!(enabled["nodes"][0]["execution_path"], "acp");
    assert_eq!(
        query(&router, private_run, "query_nodes", args.clone()).await["nodes"],
        json!([])
    );

    // A different replica leaves the original stream open until its next request.
    let mut current_state = database.state.clone();
    current_state.coordination = Default::default();
    current_state.connections = Default::default();
    let current_replica = Replica::start(current_state, &certs).await;
    let (_client, current_events, mut current_commands) = Device::try_open_metadata(
        device.id,
        &device.certificate,
        &device.key,
        &current_replica.url,
        &certs.ca,
        Some(&snapshot),
    )
    .await
    .unwrap();
    let second = read_acp_ack(&mut current_commands).await;
    assert_ne!(first, second);
    assert_eq!(
        query(&router, run, "get_node", args.clone()).await["nodes"][0]["acp"]["adapters"][0]["available"],
        false
    );

    heartbeat(&current_events, device.id, health("ready", 1)).await;
    assert_eq!(
        current_commands.message().await.unwrap().unwrap().kind,
        "emissary_health"
    );
    heartbeat(&old_events, device.id, health("unavailable", 0)).await;
    let stale_session = tokio::time::timeout(Duration::from_secs(5), old_commands.message())
        .await
        .unwrap()
        .unwrap_err();
    assert_eq!(stale_session.code(), tonic::Code::Unauthenticated);
    let current = query(&router, run, "get_node", args.clone()).await;
    assert_eq!(current["nodes"][0]["acp"]["adapters"][0]["available"], true);

    sql::execute(&mut database.pool.clone(),
        "UPDATE nodes SET diagnostics=jsonb_set(diagnostics,'{acp,observed_at_ms}',to_jsonb((extract(epoch FROM clock_timestamp())*1000)::bigint-31000)) WHERE id=$1",
        params![device.id]).await.unwrap();
    let stale = query(&router, run, "get_node", args).await;
    assert_eq!(stale["nodes"][0]["online"], true);
    assert_eq!(stale["nodes"][0]["acp"]["adapters"][0]["available"], false);
    let unsolicited = json!({"adapters":[{"id":"unregistered","state":"ready","free_slots":1}]});
    heartbeat(&current_events, device.id, unsolicited).await;
    let invalid = tokio::time::timeout(Duration::from_secs(5), current_commands.message())
        .await
        .unwrap()
        .unwrap_err();
    assert_eq!(invalid.code(), tonic::Code::InvalidArgument);
    current_replica.stop().await;
    replica.stop().await;
    database.close().await;
}
