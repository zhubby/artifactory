//! [INPUT]: 依赖构建池 CRD、部署命名空间与 Kubernetes 资源版本。
//! [OUTPUT]: 提供池配置投影、资源预算校验和并发安全的局部更新。
//! [POS]: 镜像构建池的配置边界。调用方复核全局管理员权限。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::pools::builder_pool_api;
use crate::error::{ApiError, Result};
use artifactory_image_protocol::dns_label;
use kube::{
    Client,
    api::{DynamicObject, ListParams, Patch, PatchParams},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::BTreeMap, future::Future, time::Duration};
use tokio::time::{Instant, timeout_at};

const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);
const PAGE_SIZE: u32 = 100;

#[derive(Deserialize, Serialize)]
#[serde(rename_all(deserialize = "camelCase"))]
pub(super) struct BuilderPoolSpec {
    max_active: u32,
    max_per_project: u32,
    #[serde(default)]
    node_selector: BTreeMap<String, String>,
    #[serde(default)]
    emulation_platforms: Vec<String>,
    #[serde(default)]
    emulation_node_selector: BTreeMap<String, String>,
    #[serde(default)]
    resources: ObservedPoolResources,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BuilderPoolResources {
    source: BuilderPoolBudget,
    runner: BuilderPoolBudget,
    buildkit: BuilderPoolBudget,
    publisher: BuilderPoolBudget,
}

// 旧池的只读摘要允许缺少资源预算。
#[derive(Default, Deserialize, Serialize)]
struct ObservedPoolResources {
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<ObservedPoolBudget>,
    #[serde(skip_serializing_if = "Option::is_none")]
    runner: Option<ObservedPoolBudget>,
    #[serde(skip_serializing_if = "Option::is_none")]
    buildkit: Option<ObservedPoolBudget>,
    #[serde(skip_serializing_if = "Option::is_none")]
    publisher: Option<ObservedPoolBudget>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all(deserialize = "camelCase"))]
struct ObservedPoolBudget {
    cpu: String,
    memory: String,
    ephemeral_storage: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BuilderPoolBudget {
    cpu: String,
    memory: String,
    ephemeral_storage: String,
}

#[derive(Serialize)]
pub(crate) struct PoolSettings {
    name: String,
    resource_version: String,
    #[serde(flatten)]
    spec: BuilderPoolSpec,
}

#[derive(Serialize)]
pub(crate) struct PoolSettingsPage {
    pub(crate) can_edit: bool,
    pub(crate) items: Vec<PoolSettings>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PoolUpdate {
    resource_version: String,
    max_active: u32,
    max_per_project: u32,
    resources: BuilderPoolResources,
}

pub(crate) async fn list() -> Result<PoolSettingsPage> {
    let Some(namespace) = super::configured_namespace() else {
        return Ok(PoolSettingsPage {
            can_edit: false,
            items: Vec::new(),
        });
    };
    let deadline = Instant::now() + REQUEST_TIMEOUT;
    let client = request(deadline, Client::try_default()).await?;
    let api = builder_pool_api(&client, &namespace);
    let mut params = ListParams::default().limit(PAGE_SIZE);
    let mut items = Vec::new();
    loop {
        let page = request(deadline, api.list(&params)).await?;
        for pool in page.items {
            items.push(project(pool, &namespace)?);
        }
        match page.metadata.continue_.filter(|token| !token.is_empty()) {
            Some(token) => params = params.continue_token(&token),
            None => break,
        }
    }
    items.sort_unstable_by(|left, right| left.name.cmp(&right.name));
    Ok(PoolSettingsPage {
        can_edit: true,
        items,
    })
}

pub(crate) async fn update(name: &str, input: PoolUpdate) -> Result<PoolSettings> {
    if !dns_label(name) {
        return Err(ApiError::BadRequest(
            "invalid image builder pool name".into(),
        ));
    }
    let namespace = super::configured_namespace().ok_or(ApiError::NotFound)?;
    let patch = input.patch()?;
    let deadline = Instant::now() + REQUEST_TIMEOUT;
    let client = request(deadline, Client::try_default()).await?;
    let api = builder_pool_api(&client, &namespace);
    let pool = request(
        deadline,
        api.patch(name, &PatchParams::default(), &Patch::Merge(patch)),
    )
    .await?;
    tracing::debug!(%namespace, %name, "updated image builder pool");
    project(pool, &namespace)
}

fn project(pool: DynamicObject, namespace: &str) -> Result<PoolSettings> {
    let invalid =
        || ApiError::BadGateway("Kubernetes returned invalid image builder pool settings".into());
    let spec = BuilderPoolSpec::deserialize(&pool.data["spec"]).map_err(|_| invalid())?;
    if pool.metadata.namespace.as_deref() != Some(namespace) {
        return Err(invalid());
    }
    Ok(PoolSettings {
        name: pool
            .metadata
            .name
            .filter(|name| dns_label(name))
            .ok_or_else(invalid)?,
        resource_version: pool
            .metadata
            .resource_version
            .filter(|value| !value.is_empty())
            .ok_or_else(invalid)?,
        spec,
    })
}

async fn request<T>(
    deadline: Instant,
    operation: impl Future<Output = kube::Result<T>>,
) -> Result<T> {
    timeout_at(deadline, operation)
        .await
        .map_err(|_| ApiError::GatewayTimeout("image builder pool request timed out".into()))?
        .map_err(|error| match error {
            kube::Error::Api(error) if error.code == 404 => ApiError::NotFound,
            kube::Error::Api(error) if error.code == 409 => ApiError::Conflict(
                "image builder pool settings changed; reload before saving".into(),
            ),
            _ => ApiError::BadGateway("Kubernetes image builder pool request failed".into()),
        })
}

impl PoolUpdate {
    fn patch(&self) -> Result<Value> {
        if self.resource_version.trim().is_empty() || self.resource_version.len() > 128 {
            return Err(ApiError::BadRequest(
                "invalid image builder pool resource version".into(),
            ));
        }
        if !(1..=1000).contains(&self.max_active) || !(1..=1000).contains(&self.max_per_project) {
            return Err(ApiError::BadRequest(
                "pool concurrency limits must be between 1 and 1000".into(),
            ));
        }
        let mut resources = serde_json::Map::new();
        let mut storage = 0_u64;
        for (role, budget) in [
            ("source", &self.resources.source),
            ("runner", &self.resources.runner),
            ("buildkit", &self.resources.buildkit),
            ("publisher", &self.resources.publisher),
        ] {
            let invalid = |field| ApiError::BadRequest(format!("invalid {role} {field} quantity"));
            cpu_millis(&budget.cpu).ok_or_else(|| invalid("CPU"))?;
            memory_bytes(&budget.memory).ok_or_else(|| invalid("memory"))?;
            let bytes = storage_bytes(&budget.ephemeral_storage)
                .ok_or_else(|| invalid("ephemeral storage"))?;
            if matches!(role, "source" | "runner") {
                storage = storage
                    .checked_add(bytes)
                    .filter(|total| *total <= i64::MAX as u64)
                    .ok_or_else(|| {
                        ApiError::BadRequest(
                            "combined source and runner storage exceeds the limit".into(),
                        )
                    })?;
            }
            resources.insert(
                role.into(),
                json!({
                    "cpu": budget.cpu, "memory": budget.memory,
                    "ephemeralStorage": budget.ephemeral_storage,
                }),
            );
        }
        Ok(json!({
            "metadata": {"resourceVersion": self.resource_version},
            "spec": {
                "maxActive": self.max_active,
                "maxPerProject": self.max_per_project,
                "resources": resources,
            },
        }))
    }
}

fn number_and_unit(value: &str) -> (&str, &str) {
    value.split_at(
        value
            .find(|c: char| !c.is_ascii_digit() && c != '.')
            .unwrap_or(value.len()),
    )
}

fn scaled_decimal(number: &str, factor: u64) -> Option<u64> {
    let (whole, fraction) = number.split_once('.').unwrap_or((number, ""));
    let whole = if whole.is_empty() {
        0
    } else {
        whole.parse::<u64>().ok()?
    };
    let fraction = fraction.trim_end_matches('0');
    let scaled_fraction = if fraction.is_empty() {
        0
    } else {
        let divisor = 10_u128.checked_pow(fraction.len().try_into().ok()?)?;
        let numerator = fraction.parse::<u128>().ok()?.checked_mul(factor.into())?;
        if numerator % divisor != 0 {
            return None;
        }
        (numerator / divisor).try_into().ok()?
    };
    whole
        .checked_mul(factor)?
        .checked_add(scaled_fraction)
        .filter(|value| *value > 0 && *value <= i64::MAX as u64)
}

fn cpu_millis(value: &str) -> Option<u64> {
    let (number, unit) = number_and_unit(value);
    let factor = match unit {
        "" => 1000,
        "m" => 1,
        _ => return None,
    };
    scaled_decimal(number, factor)
}

fn byte_factor(unit: &str) -> Option<u64> {
    Some(match unit {
        "" => 1,
        "Ki" => 1 << 10,
        "Mi" => 1 << 20,
        "Gi" => 1 << 30,
        "Ti" => 1 << 40,
        "Pi" => 1 << 50,
        "Ei" => 1 << 60,
        "k" => 1000,
        "M" => 1000_u64.pow(2),
        "G" => 1000_u64.pow(3),
        "T" => 1000_u64.pow(4),
        "P" => 1000_u64.pow(5),
        "E" => 1000_u64.pow(6),
        _ => return None,
    })
}

fn memory_bytes(value: &str) -> Option<u64> {
    let (number, unit) = number_and_unit(value);
    scaled_decimal(number, byte_factor(unit)?)
}

fn storage_bytes(value: &str) -> Option<u64> {
    let (number, unit) = number_and_unit(value);
    if number.contains('.') || number.starts_with('0') {
        return None;
    }
    scaled_decimal(number, byte_factor(unit)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn payload() -> Value {
        let budget = json!({"cpu": "0.25", "memory": "1.5Gi", "ephemeral_storage": "2Gi"});
        json!({
            "resource_version": "739",
            "max_active": 2,
            "max_per_project": 1,
            "resources": {
                "source": budget, "runner": budget, "buildkit": budget, "publisher": budget,
            },
        })
    }

    #[test]
    fn patch_includes_resource_version_and_only_editable_fields() {
        let update: PoolUpdate = serde_json::from_value(payload()).unwrap();
        let budget = json!({"cpu": "0.25", "memory": "1.5Gi", "ephemeralStorage": "2Gi"});
        assert_eq!(
            update.patch().unwrap(),
            json!({
                "metadata": {"resourceVersion": "739"},
                "spec": {
                    "maxActive": 2,
                    "maxPerProject": 1,
                    "resources": {
                        "source": budget, "runner": budget, "buildkit": budget, "publisher": budget,
                    },
                },
            })
        );
        let mut value = payload();
        value["resources"]["source"]["environment"] = json!({});
        assert!(serde_json::from_value::<PoolUpdate>(value).is_err());
    }

    #[test]
    fn rejects_resource_budgets_the_operator_cannot_schedule() {
        for (field, quantity) in [
            ("cpu", "0.0001"),
            ("cpu", "250Mi"),
            ("memory", "0"),
            ("memory", "512MiB"),
            ("ephemeral_storage", "1.5Gi"),
            ("ephemeral_storage", "01Gi"),
            ("ephemeral_storage", "9223372036854775807"),
        ] {
            let mut value = payload();
            value["resources"]["source"][field] = json!(quantity);
            let update: PoolUpdate = serde_json::from_value(value).unwrap();
            assert!(
                matches!(update.patch(), Err(ApiError::BadRequest(_))),
                "{field}: {quantity}"
            );
        }
    }
}
