//! [INPUT]: 依赖 ACP v1 和设备启动身份。
//! [OUTPUT]: 校验适配器、实测预检名单、试跑配方、模型来源和心跳。
//! [POS]: 节点能力注册边界。诊断工单引用已登记的适配器。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::{acp::MAX_ADAPTERS, nodes::MetadataSnapshot};
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use uuid::Uuid;

pub const METADATA_KEY: &str = "emissary.acp";
pub const PREFLIGHT_ADAPTERS_KEY: &str = "emissary.acp_preflight_adapters";
pub const HEALTH_KEY: &str = "acp";
pub const MAX_MODEL_ORIGINS: usize = 8;
pub const MAX_OBSERVATION_AGE_MS: i64 = 30_000;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct AdapterInfo {
    pub id: String,
    pub adapter_version: String,
    pub protocol_version: u16,
    pub model_origins: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct AdapterCatalog {
    pub adapters: Vec<AdapterInfo>,
}

impl AdapterCatalog {
    pub fn from_startup(snapshot: &MetadataSnapshot) -> Result<Option<Self>> {
        crate::source_trial::recipes_from_startup(snapshot)?;
        crate::source_trial::artifact_recipes_from_startup(snapshot)?;
        let advertised = snapshot
            .capabilities
            .iter()
            .any(|flag| flag == crate::acp::CAPABILITY);
        let catalog = snapshot.metadata.get(METADATA_KEY);
        let preflight = snapshot
            .capabilities
            .iter()
            .any(|flag| flag == crate::acp::PREFLIGHT_CAPABILITY);
        let preflight_adapters = snapshot.metadata.get(PREFLIGHT_ADAPTERS_KEY);
        ensure!(
            preflight == preflight_adapters.is_some() && (!preflight || advertised),
            "invalid ACP preflight registration"
        );
        ensure!(
            advertised == catalog.is_some(),
            "ACP capability and metadata must agree"
        );
        let Some(catalog) = catalog else {
            return Ok(None);
        };
        let catalog: Self = serde_json::from_value(catalog.clone())?;
        let mut ids = HashSet::new();
        ensure!(
            (1..=MAX_ADAPTERS).contains(&catalog.adapters.len())
                && catalog.adapters.iter().all(|adapter| {
                    valid_adapter_id(&adapter.id)
                        && ids.insert(&adapter.id)
                        && (1..=64).contains(&adapter.adapter_version.len())
                        && adapter
                            .adapter_version
                            .bytes()
                            .all(|byte| byte.is_ascii_alphanumeric() || b".+-_".contains(&byte))
                        && adapter.protocol_version == 1
                        && valid_model_origins(&adapter.model_origins)
                }),
            "invalid ACP adapter catalog"
        );
        if let Some(adapters) = preflight_adapters {
            let adapters: Vec<String> = serde_json::from_value(adapters.clone())?;
            let mut unique = HashSet::new();
            ensure!(
                (1..=catalog.adapters.len()).contains(&adapters.len())
                    && adapters
                        .iter()
                        .all(|id| ids.contains(id) && unique.insert(id)),
                "invalid ACP preflight adapter IDs"
            );
        }
        Ok(Some(catalog))
    }
}

pub fn valid_adapter_id(id: &str) -> bool {
    (1..=32).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || b"-_".contains(&byte))
}

pub fn valid_model_origins(origins: &[String]) -> bool {
    let mut unique = HashSet::new();
    (1..=MAX_MODEL_ORIGINS).contains(&origins.len())
        && origins
            .iter()
            .all(|origin| valid_model_origin(origin) && unique.insert(origin))
}

pub fn valid_model_origin(origin: &str) -> bool {
    origin.len() <= 270
        && url::Url::parse(origin).is_ok_and(|url| {
            url.scheme() == "https" && url.origin().ascii_serialization() == origin
        })
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AdapterState {
    Ready,
    Unavailable,
    AuthenticationRequired,
    Checking,
    Busy,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct AdapterHealth {
    pub id: String,
    pub state: AdapterState,
    pub free_slots: u8,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct AcpHealth {
    pub adapters: Vec<AdapterHealth>,
}

impl AcpHealth {
    pub fn validate(&self, catalog: &AdapterCatalog) -> Result<()> {
        let mut ids = HashSet::new();
        ensure!(
            self.adapters.len() <= MAX_ADAPTERS
                && self.adapters.iter().all(|health| {
                    ids.insert(&health.id)
                        && catalog
                            .adapters
                            .iter()
                            .any(|adapter| adapter.id == health.id)
                        && health.free_slots <= u8::from(health.state == AdapterState::Ready)
                }),
            "invalid ACP adapter health"
        );
        Ok(())
    }
}

// 控制平面赋予观测时间和会话身份。节点心跳只提供 adapters。
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct AcpObservation {
    pub adapters: Vec<AdapterHealth>,
    pub observed_at_ms: i64,
    pub startup_id: Uuid,
    pub control_session: Uuid,
}

impl AcpObservation {
    pub fn is_current(&self, now_ms: i64, startup_id: Uuid, control_session: Uuid) -> bool {
        self.startup_id == startup_id
            && self.control_session == control_session
            && now_ms
                .checked_sub(self.observed_at_ms)
                .is_some_and(|age| (0..=MAX_OBSERVATION_AGE_MS).contains(&age))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn catalog_requires_normalized_https_model_origins() {
        for (origins, accepted) in [
            (json!(["https://model.example:8443"]), true),
            (json!(["https://[::1]"]), true),
            (json!([]), false),
            (
                json!(["https://model.example", "https://model.example"]),
                false,
            ),
            (json!(["http://model.example"]), false),
            (json!(["https://MODEL.example:443"]), false),
            (json!(["https://model.example/v1"]), false),
            (json!(["https://model.example?token=fixture"]), false),
            (json!(["https://user@model.example"]), false),
        ] {
            let snapshot = MetadataSnapshot::new(
                Uuid::new_v4(),
                [(
                    METADATA_KEY.into(),
                    json!({"adapters":[{
                        "id":"codex","adapter_version":"2.13.0","protocol_version":1,
                        "model_origins":origins,
                    }]}),
                )]
                .into(),
                vec![crate::acp::CAPABILITY.into()],
            )
            .unwrap();
            assert_eq!(
                AdapterCatalog::from_startup(&snapshot).is_ok(),
                accepted,
                "{origins}"
            );
        }
    }
}
