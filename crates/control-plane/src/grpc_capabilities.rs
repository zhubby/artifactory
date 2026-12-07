//! [INPUT]: 依赖节点启动快照、心跳与会话身份。
//! [OUTPUT]: 校验 ACP 目录和健康，确认当前连接的命令及心跳能力。
//! [POS]: gRPC 连接握手的能力协商边界。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::protocol::Command;
use artifactory_emissary_protocol::{
    acp,
    acp_capabilities::{AcpHealth, AdapterCatalog, HEALTH_KEY},
    commands, maintenance,
    nodes::MetadataSnapshot,
    ota, source_trial,
};
use serde_json::Value;
use tonic::Status;
use uuid::Uuid;

pub(super) fn advertised_acp_catalog(
    startup: Option<&MetadataSnapshot>,
) -> Result<Option<AdapterCatalog>, Status> {
    if let Some(snapshot) = startup {
        source_trial::recipes_from_startup(snapshot)
            .map_err(|_| Status::invalid_argument("invalid ACP source trial metadata"))?;
        let maintenance = snapshot.metadata.get(maintenance::METADATA_KEY);
        let advertised = snapshot
            .capabilities
            .iter()
            .any(|flag| flag == maintenance::CAPABILITY);
        if advertised != maintenance.is_some()
            || advertised
                && !snapshot
                    .capabilities
                    .iter()
                    .any(|flag| flag == acp::PREFLIGHT_CAPABILITY)
            || maintenance.is_some_and(|value| {
                !serde_json::from_value::<Vec<maintenance::Action>>(value.clone()).is_ok_and(
                    |actions| {
                        (1..=maintenance::MAX_RESOURCES).contains(&actions.len())
                            && actions.iter().all(|action| {
                                let project = match action {
                                    maintenance::Action::ReclaimCache { .. } => Uuid::nil(),
                                    maintenance::Action::PrepareDependency {
                                        project_id, ..
                                    } => *project_id,
                                };
                                action.valid_for(project)
                            })
                    },
                )
            })
        {
            return Err(Status::invalid_argument("invalid ACP maintenance metadata"));
        }
    }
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
        .any(|value| value == commands::HEARTBEAT_ACK_CAPABILITY)
    {
        responses.push(commands::HEARTBEAT_ACK_CAPABILITY.into());
    }
    if snapshot
        .capabilities
        .iter()
        .any(|value| value == ota::CAPABILITY)
    {
        responses.push(ota::CAPABILITY.into());
    }
    if acp_enabled {
        responses.push(acp::CAPABILITY.into());
        if snapshot
            .capabilities
            .iter()
            .any(|value| value == acp::PREFLIGHT_CAPABILITY)
        {
            responses.push(acp::PREFLIGHT_CAPABILITY.into());
            for capability in [
                acp::SOURCE_TRIAL_CAPABILITY,
                source_trial::ARTIFACT_CAPABILITY,
                maintenance::CAPABILITY,
            ] {
                if snapshot
                    .capabilities
                    .iter()
                    .any(|value| value == capability)
                {
                    responses.push(capability.into());
                }
            }
        }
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
