//! [INPUT]: 依赖节点资源契约、项目授权和遥测查询接口。
//! [OUTPUT]: 提供规划节点筛选、ACP 可用性和资源查询。
//! [POS]: 控制平面将项目权限转换为只读节点查询的边界。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
//! Project-scoped node discovery and bounded bulk resource reads for planning and admission.
use crate::state::AppState;
use anyhow::{Result, ensure};
use artifactory_emissary_protocol::{
    acp_capabilities::{AcpObservation, AdapterCatalog, AdapterState},
    nodes::{MAX_QUERY_BYTES, ResourceIdentity, Resources},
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

pub(crate) fn project_acp(node: &mut Value) {
    if let Some(metadata) = node.get_mut("metadata").and_then(Value::as_object_mut) {
        metadata.remove(artifactory_emissary_protocol::acp_capabilities::METADATA_KEY);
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
            json!({
                "id": adapter.id,
                "adapter_version": adapter.adapter_version,
                "protocol_version": adapter.protocol_version,
                "state": health.map_or(AdapterState::Unavailable, |health| health.state),
                "available": node_available && health.is_some_and(|health| {
                    health.state == AdapterState::Ready && health.free_slots > 0
                }),
            })
        })
        .collect();
    node["acp"] = json!({"adapters": adapters, "observed_at": observed_at});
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

pub(crate) async fn tool(state: &AppState, build: Uuid, name: &str, args: &Value) -> Result<Value> {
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
    let nodes = state.store.query_nodes(build, &query, name).await?;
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
