//! [INPUT]: 依赖节点启动快照、心跳与会话身份。
//! [OUTPUT]: 校验 ACP 目录和健康，生成当前连接的能力确认。
//! [POS]: gRPC 连接握手的能力协商边界。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::protocol::Command;
use artifactory_emissary_protocol::{
    acp,
    acp_capabilities::{AcpHealth, AdapterCatalog, HEALTH_KEY},
    commands,
    nodes::MetadataSnapshot,
    ota,
};
use serde_json::Value;
use tonic::Status;
use uuid::Uuid;

pub(super) fn advertised_acp_catalog(
    startup: Option<&MetadataSnapshot>,
) -> Result<Option<AdapterCatalog>, Status> {
    let acp_catalog = startup
        .map(AdapterCatalog::from_startup)
        .transpose()
        .map_err(|_| Status::invalid_argument("invalid ACP startup metadata"))?
        .flatten();
    if acp_catalog.is_some()
        && !startup.is_some_and(|snapshot| {
            snapshot
                .capabilities
                .iter()
                .any(|value| value == commands::CAPABILITY)
        })
    {
        return Err(Status::invalid_argument("ACP requires command negotiation"));
    }
    Ok(acp_catalog)
}

pub(super) fn capability_ack(
    snapshot: &MetadataSnapshot,
    session: Uuid,
    acp_enabled: bool,
) -> Option<Command> {
    if !snapshot
        .capabilities
        .iter()
        .any(|value| value == commands::CAPABILITY)
    {
        return None;
    }
    let mut responses = vec!["command_rejected".into(), "node_operation_update".into()];
    if snapshot
        .capabilities
        .iter()
        .any(|value| value == ota::CAPABILITY)
    {
        responses.push(ota::CAPABILITY.into());
    }
    if acp_enabled {
        responses.push(acp::CAPABILITY.into());
    }
    let ack = commands::CapabilitiesAck {
        schema_version: 1,
        server_time_ms: chrono::Utc::now().timestamp_millis(),
        responses,
    };
    Some(Command {
        kind: "capabilities_ack".into(),
        signing_session_id: session.to_string(),
        payload_json: serde_json::to_string(&ack).expect("typed capability acknowledgment"),
        ..Default::default()
    })
}

pub(super) fn validate_acp_health(
    payload: &Value,
    catalog: Option<&AdapterCatalog>,
) -> Result<Option<AcpHealth>, Status> {
    let Some(value) = payload["diagnostics"].get(HEALTH_KEY) else {
        return Ok(None);
    };
    let catalog = catalog.ok_or_else(|| Status::invalid_argument("ACP capability missing"))?;
    let health: AcpHealth = serde_json::from_value(value.clone())
        .map_err(|_| Status::invalid_argument("invalid ACP health"))?;
    health
        .validate(catalog)
        .map_err(|_| Status::invalid_argument("invalid ACP health"))?;
    Ok(Some(health))
}
