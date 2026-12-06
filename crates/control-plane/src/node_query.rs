//! [INPUT]: 依赖节点资源契约、项目授权和遥测查询接口。
//! [OUTPUT]: 提供设备筛选、ACP 能力、核验配方和目标资源判断。
//! [POS]: 控制平面将项目权限转换为只读节点查询的边界。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
//! Project-scoped node discovery and bounded bulk resource reads for planning and admission.
use crate::state::AppState;
use anyhow::{Result, ensure};
use artifactory_emissary_protocol::{
    acp_capabilities::{AcpObservation, AdapterCatalog, AdapterState},
    nodes::{MAX_QUERY_BYTES, ResourceIdentity, ResourceRequirements, Resources},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use uuid::Uuid;

#[derive(Debug, Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(crate) struct Query {
    pub os: Option<String>,
    pub arch: Option<String>,
    pub metadata: std::collections::BTreeMap<String, Value>,
    pub capabilities: Vec<String>,
    pub tools: Vec<String>,
    pub limit: Option<u32>,
    pub cursor: Option<Uuid>,
    pub node_id: Option<Uuid>,
    pub placement_target: Option<String>,
}
impl Query {
    pub(crate) fn validate(&self) -> Result<()> {
        ensure!(
            self.limit.is_none_or(|n| (1..=100).contains(&n)),
            "node page limit must be 1 to 100"
        );
        ensure!(
            self.os
                .as_ref()
                .is_none_or(|s| ["linux", "darwin", "windows"].contains(&s.as_str()))
                && self
                    .arch
                    .as_ref()
                    .is_none_or(|s| ["amd64", "arm64"].contains(&s.as_str())),
            "invalid platform"
        );
        ensure!(
            self.metadata.len() <= 32
                && self.capabilities.len() <= 32
                && self.tools.len() <= 32
                && serde_json::to_vec(&self.metadata)?.len() <= 8192,
            "oversized node filter"
        );
        Ok(())
    }
}

pub(crate) fn adapter_in_priority(priority: &Value, id: &str) -> bool {
    priority.is_null()
        || priority
            .as_array()
            .is_some_and(|ids| ids.is_empty() || ids.iter().any(|item| item.as_str() == Some(id)))
}

pub(crate) fn project_acp(node: &mut Value) {
    if let Some(metadata) = node.get_mut("metadata").and_then(Value::as_object_mut) {
        metadata.remove(artifactory_emissary_protocol::acp_capabilities::METADATA_KEY);
        metadata.remove(artifactory_emissary_protocol::acp_capabilities::PREFLIGHT_ADAPTERS_KEY);
        metadata.remove(artifactory_emissary_protocol::source_trial::METADATA_KEY);
        metadata.remove(artifactory_emissary_protocol::source_trial::ARTIFACT_RECIPES_KEY);
        metadata.remove(artifactory_emissary_protocol::source_trial::LEGACY_ARTIFACT_RECIPES_KEY);
        metadata.remove(artifactory_emissary_protocol::maintenance::METADATA_KEY);
    }
    let Some(raw) = node.as_object_mut().and_then(|fields| fields.remove("acp")) else {
        return;
    };
    let Ok(catalog) = serde_json::from_value::<AdapterCatalog>(raw["catalog"].clone()) else {
        return;
    };
    let startup = serde_json::from_value::<Uuid>(node["startup_id"].clone()).ok();
    let observation = serde_json::from_value::<AcpObservation>(raw["observation"].clone())
        .ok()
        .filter(|observation| Some(observation.startup_id) == startup);
    let observed_at = observation.as_ref().and_then(|observation| {
        chrono::DateTime::from_timestamp_millis(observation.observed_at_ms)
    });
    let now = raw["now_ms"].as_i64();
    let session = serde_json::from_value::<Uuid>(raw["control_session"].clone()).ok();
    let observation = observation.filter(|observation| {
        matches!((now, startup, session), (Some(now), Some(startup), Some(session))
            if observation.is_current(now, startup, session))
    });
    let node_available = node["online"] == true && node["draining"] == false;
    let policy_enabled = raw["policy_enabled"] == true;
    let preflight_adapters = raw["preflight_adapters"].as_array();
    let preflight_verified = |id: &str| {
        preflight_adapters.is_some_and(|adapters| adapters.iter().any(|adapter| adapter == id))
    };
    let preflight_ready = node_available
        && policy_enabled
        && raw["preflight_supported"] == true
        && catalog.adapters.iter().any(|adapter| {
            let allowed = adapter_in_priority(&raw["allowed_adapters"], &adapter.id);
            let allowed_origins = raw["allowed_origins"].as_array().is_some_and(|origins| {
                !adapter.model_origins.is_empty()
                    && adapter
                        .model_origins
                        .iter()
                        .all(|origin| origins.iter().any(|value| value.as_str() == Some(origin)))
            });
            preflight_verified(&adapter.id)
                && allowed
                && allowed_origins
                && observation.as_ref().is_some_and(|observation| {
                    observation.adapters.iter().any(|health| {
                        health.id == adapter.id
                            && health.state == AdapterState::Ready
                            && health.free_slots == 1
                    })
                })
        });
    let adapters: Vec<_> = catalog
        .adapters
        .into_iter()
        .map(|adapter| {
            let health = observation.as_ref().and_then(|observation| {
                observation
                    .adapters
                    .iter()
                    .find(|health| health.id == adapter.id)
            });
            let verified = preflight_verified(&adapter.id);
            let mut projected = json!({
                "id": adapter.id,
                "adapter_version": adapter.adapter_version,
                "protocol_version": adapter.protocol_version,
                "state": health.map_or(AdapterState::Unavailable, |health| health.state),
                "available": node_available && health.is_some_and(|health| {
                    health.state == AdapterState::Ready && health.free_slots > 0
                }),
            });
            if preflight_adapters.is_some() {
                projected["preflight_verified"] = json!(verified);
            }
            projected
        })
        .collect();
    node["acp"] = json!({"adapters": adapters, "observed_at": observed_at});
    if let Some(supported) = raw["preflight_supported"].as_bool() {
        node["execution_path"] = json!(if policy_enabled { "acp" } else { "mcp" });
        node["acp"]["preflight_supported"] = json!(supported);
        node["acp"]["preflight_ready"] = json!(preflight_ready);
        if policy_enabled && let Some(recipes) = raw["source_trial_recipes"].as_object() {
            node["acp"]["source_trial_recipes"] = json!(recipes);
            node["acp"]["source_trial_ready"] = json!(preflight_ready && !recipes.is_empty());
        }
        if policy_enabled && let Some(actions) = raw["maintenance_actions"].as_array() {
            node["acp"]["maintenance_actions"] = json!(actions);
            node["acp"]["maintenance_ready"] =
                json!(preflight_ready && node["active_tasks"] == 0 && !actions.is_empty());
        }
        if policy_enabled && let Some(recipes) = raw["artifact_smoke_recipes"].as_object() {
            node["acp"]["artifact_smoke_recipes"] = json!(recipes);
            node["acp"]["artifact_smoke_ready"] = json!(preflight_ready && !recipes.is_empty());
        }
    }
}

pub(crate) async fn resources(
    state: &AppState,
    identities: &[ResourceIdentity],
) -> Result<HashMap<Uuid, Resources>> {
    ensure!(identities.len() <= 512, "resource batch exceeds 512 nodes");
    if identities.is_empty() {
        return Ok(HashMap::new());
    }
    let Some(cfg) = &state.settings.telemetry else {
        return Ok(HashMap::new());
    };
    let client = state
        .coordination
        .telemetry_client
        .get_or_try_init(|| async {
            let ca = tokio::fs::read(state.settings.pki_dir.join("ca.pem")).await?;
            Ok::<_, anyhow::Error>(
                reqwest::Client::builder()
                    .add_root_certificate(reqwest::Certificate::from_pem(&ca)?)
                    .redirect(reqwest::redirect::Policy::none())
                    .connect_timeout(std::time::Duration::from_millis(400))
                    .build()?,
            )
        })
        .await?;
    let response = client
        .post(format!(
            "{}/v1/resources",
            cfg.query_url.trim_end_matches('/')
        ))
        .bearer_auth(&cfg.token)
        .json(identities)
        .timeout(std::time::Duration::from_millis(750))
        .send()
        .await?
        .error_for_status()?;
    let rows: Vec<Value> =
        artifactory_service_transport::service::decode(response, 512 * 1024).await?;
    let mut result = HashMap::new();
    for mut row in rows {
        let id: Uuid = serde_json::from_value(row["node_id"].take())?;
        row.as_object_mut()
            .ok_or_else(|| anyhow::anyhow!("invalid resource object"))?
            .remove("node_id");
        let resources: Resources = serde_json::from_value(row)?;
        if identities
            .iter()
            .any(|identity| identity.node_id == id && identity.startup_id == resources.startup_id)
        {
            result.insert(id, resources);
        }
    }
    Ok(result)
}

fn placement_resources(
    required: &ResourceRequirements,
    sample: Option<&Resources>,
    now: chrono::DateTime<chrono::Utc>,
) -> Value {
    let fresh_sample = sample.filter(|resource| resource.fresh(resource.startup_id, now));
    let state = |meets: Option<bool>| match meets {
        Some(true) => "satisfied",
        Some(false) => "insufficient",
        None => "unknown",
    };
    let mut checks = serde_json::Map::new();
    if let Some(minimum) = required.min_available_memory_bytes {
        checks.insert(
            "available_memory_bytes".into(),
            json!(state(
                fresh_sample
                    .and_then(|r| r.available_memory_bytes)
                    .map(|value| value >= minimum)
            )),
        );
    }
    if let Some(minimum) = required.min_build_disk_available_bytes {
        checks.insert(
            "build_disk_available_bytes".into(),
            json!(state(
                fresh_sample
                    .and_then(|r| r.build_disk_available_bytes)
                    .map(|value| value >= minimum)
            )),
        );
    }
    if let Some(maximum) = required.max_cpu_percent {
        checks.insert(
            "cpu_percent".into(),
            json!(state(
                fresh_sample
                    .and_then(|r| r.cpu_percent)
                    .filter(|value| value.is_finite() && *value >= 0.0)
                    .map(|value| value <= maximum)
            )),
        );
    }
    json!({
        "sample_status": match (sample, fresh_sample) {
            (_, Some(_)) => "fresh",
            (Some(_), None) => "stale",
            (None, None) => "unknown",
        },
        "meets_requirements": fresh_sample.is_some_and(|r| r.satisfies(r.startup_id, required, now)),
        "checks": checks,
    })
}

pub(crate) async fn tool(
    state: &AppState,
    run: Uuid,
    build: Uuid,
    name: &str,
    args: &Value,
) -> Result<Value> {
    if name == "summarize_nodes" || name == "node_capabilities" {
        return Ok(
            json!({"nodes":state.store.planning_nodes(build).await?,"queried_at":chrono::Utc::now()}),
        );
    }
    let mut query: Query = serde_json::from_value(args.clone())?;
    query.validate()?;
    if name == "get_node" {
        ensure!(query.node_id.is_some(), "node_id is required");
        query.limit = Some(1);
    }
    let requirements = if let Some(target) = &query.placement_target {
        ensure!(crate::build::safe_key(target), "invalid placement_target");
        let Some(requirements) = state.store.placement_requirements(run, target).await? else {
            return Ok(json!({"error":"placement target is unavailable in this run"}));
        };
        Some(requirements)
    } else {
        None
    };
    let nodes = state.store.query_nodes(run, build, &query, name).await?;
    let identities: Vec<_> = nodes
        .iter()
        .filter_map(|n| {
            Some(ResourceIdentity {
                node_id: serde_json::from_value(n["node_id"].clone()).ok()?,
                startup_id: serde_json::from_value(n["startup_id"].clone()).ok()?,
            })
        })
        .collect();
    let resources = resources(state, &identities).await.unwrap_or_default();
    let now = chrono::Utc::now();
    let mut page = json!({"nodes":[],"queried_at":now,"next_cursor":null,"truncated":false});
    if let Some(required) = &requirements {
        page["placement_target"] = json!(query.placement_target);
        page["resource_requirements"] = json!(required);
    }
    let mut size = serde_json::to_vec(&page)?.len() + 128;
    let mut last = None;
    for mut node in nodes
        .iter()
        .take(query.limit.unwrap_or(50) as usize)
        .cloned()
    {
        let id: Uuid = serde_json::from_value(node["node_id"].clone())?;
        let resource = resources.get(&id);
        node["resources"] = json!(resource);
        node["resources_fresh"] = json!(resource.is_some_and(|r| r.fresh(r.startup_id, now)));
        if let Some(required) = &requirements {
            node["placement_resources"] = placement_resources(required, resource, now);
        }
        let bytes = serde_json::to_vec(&node)?.len() + 1;
        if size + bytes > MAX_QUERY_BYTES {
            page["truncated"] = json!(true);
            break;
        }
        size += bytes;
        page["nodes"]
            .as_array_mut()
            .expect("page nodes is an array")
            .push(node);
        last = Some(id);
    }
    if nodes.len()
        > page["nodes"]
            .as_array()
            .expect("page nodes is an array")
            .len()
    {
        page["next_cursor"] = json!(last);
        page["truncated"] = json!(true);
    }
    ensure!(
        serde_json::to_vec(&page)?.len() <= MAX_QUERY_BYTES,
        "node response budget exceeded"
    );
    Ok(page)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn planning_route_distinguishes_policy_and_verified_preflight_readiness() {
        let startup = Uuid::new_v4();
        let session = Uuid::new_v4();
        for (policy, supported, verified, state, path, ready) in [
            (false, true, true, AdapterState::Ready, "mcp", false),
            (true, false, false, AdapterState::Ready, "acp", false),
            (true, true, false, AdapterState::Ready, "acp", false),
            (true, true, true, AdapterState::Busy, "acp", false),
            (true, true, true, AdapterState::Ready, "acp", true),
        ] {
            let verified_adapters = if verified {
                json!(["codex"])
            } else {
                json!([])
            };
            let mut node = json!({
                "online": true, "draining": false, "startup_id": startup,
                "acp": {
                    "catalog": {"adapters": [{
                        "id": "codex", "adapter_version": "1", "protocol_version": 1,
                        "model_origins": ["https://model.example"]
                    }]},
                    "observation": {
                        "adapters": [{"id": "codex", "state": state,
                            "free_slots": u8::from(state == AdapterState::Ready)}],
                        "startup_id": startup, "control_session": session, "observed_at_ms": 1_000
                    },
                    "control_session": session, "now_ms": 2_000,
                    "policy_enabled": policy, "preflight_supported": supported,
                    "preflight_adapters": verified_adapters,
                    "allowed_adapters": ["codex"], "allowed_origins": ["https://model.example"]
                }
            });

            project_acp(&mut node);

            assert_eq!(node["execution_path"], path);
            assert_eq!(node["acp"]["preflight_supported"], supported);
            assert_eq!(node["acp"]["preflight_ready"], ready);
            assert_eq!(node["acp"]["adapters"][0]["state"], json!(state));
        }
    }
}
