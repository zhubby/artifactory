//! [INPUT]: 依赖构建输入合同、Serde 和项目入口身份。
//! [OUTPUT]: 提供入口配置、规则、归一化事件和预览结果。
//! [POS]: 连接网关接收、项目配置和消费流程的纯数据合同。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, fmt};
use uuid::Uuid;

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Envelope {
    pub version: u32,
    pub endpoint_id: Uuid,
    pub headers: BTreeMap<String, String>,
    pub body_base64: String,
}

impl fmt::Debug for Envelope {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("Envelope")
            .field("version", &self.version)
            .field("endpoint_id", &self.endpoint_id)
            .field("header_names", &self.headers.keys().collect::<Vec<_>>())
            .field("body_base64_bytes", &self.body_base64.len())
            .finish()
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct EndpointInput {
    pub provider: String,
    pub repository_url: String,
    pub repository_id: Option<String>,
    pub enabled: bool,
    pub secret: Option<String>,
}

impl fmt::Debug for EndpointInput {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("EndpointInput")
            .field("provider", &self.provider)
            .field("repository_url", &self.repository_url)
            .field("repository_id", &self.repository_id)
            .field("enabled", &self.enabled)
            .field("secret", &self.secret.as_ref().map(|_| "[REDACTED]"))
            .finish()
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SettingsInput {
    pub revision: i64,
    pub endpoint: EndpointInput,
    pub rules: Vec<TriggerRule>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct TriggerRule {
    pub id: Uuid,
    pub name: String,
    pub enabled: bool,
    pub event: String,
    #[serde(default)]
    pub actions: Vec<String>,
    #[serde(default)]
    pub conditions: Conditions,
    pub version: VersionStrategy,
    pub build: crate::store::ReleaseBuildInput,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct Conditions {
    pub branches: Vec<String>,
    pub exclude_branches: Vec<String>,
    pub source_branches: Vec<String>,
    pub target_branches: Vec<String>,
    pub tags: Vec<String>,
    pub exclude_tags: Vec<String>,
    pub paths: Vec<String>,
    pub exclude_paths: Vec<String>,
    pub labels_any: Vec<String>,
    pub labels_all: Vec<String>,
    pub exclude_labels: Vec<String>,
    pub source_repositories: Vec<String>,
    pub draft: Option<bool>,
    pub merged: Option<bool>,
    pub prerelease: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct VersionStrategy {
    pub mode: String,
    pub value: String,
    pub prefix: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct Event {
    pub provider: String,
    pub repository_url: String,
    pub repository_id: Option<String>,
    pub event: String,
    pub action: String,
    pub reference: String,
    pub before: Option<String>,
    pub after: Option<String>,
    pub commit_sha: Option<String>,
    pub source_repository_url: Option<String>,
    pub pr_number: Option<u64>,
    pub tag: Option<String>,
    pub release_id: Option<String>,
    pub labels: Vec<String>,
    pub labels_complete: bool,
    pub paths: Vec<String>,
    pub paths_complete: bool,
    pub draft: Option<bool>,
    pub prerelease: Option<bool>,
    pub merged: Option<bool>,
    pub source_branch: Option<String>,
    pub target_branch: Option<String>,
    pub subject_id: Option<String>,
    pub revision: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Outcome {
    pub matched: bool,
    pub reason: String,
    pub version: Option<String>,
    pub reference: Option<String>,
}
