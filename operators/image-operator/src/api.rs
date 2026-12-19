//! [INPUT]: 依赖 kube CRD、共享 OCI 平台、出口代理和固定执行身份。
//! [OUTPUT]: 提供双构建模式、Control 汇总交接、池预算、Pod UID 台账与诊断归档。
//! [POS]: Image Operator 的 Kubernetes 公开契约。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use artifactory_image_protocol::{BuildMode, MAX_IMAGE_PODS, SUPPORTED_PLATFORMS};
use artifactory_service_transport::proxy::ProxyConfig;
use k8s_openapi::apimachinery::pkg::apis::meta::v1::Time;
use kube::{CustomResource, CustomResourceExt};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Debug, Default, Deserialize, Serialize, JsonSchema, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub phase: String,
    pub message: Option<String>,
    pub observed_generation: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pod_ownership: Option<PodOwnership>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pod_diagnostics: Option<PodDiagnostics>,
}

#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PodOwnership {
    pub image_build_uid: String,
    pub creating: Option<String>,
    #[schemars(length(max = MAX_IMAGE_PODS))]
    pub pods: Vec<OwnedPod>,
}

#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OwnedPod {
    pub name: String,
    pub uid: String,
    pub platform: String,
    pub stopped: bool,
}

pub(crate) const MAX_POD_DIAGNOSTIC_EVENTS: usize = 20;

#[derive(Clone, Debug, Default, Deserialize, Serialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PodDiagnostics {
    #[schemars(length(max = MAX_IMAGE_PODS))]
    pub pods: Vec<PodDiagnostic>,
    pub complete: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PodDiagnostic {
    pub uid: String,
    pub name: String,
    pub platform: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub node_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub phase: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[schemars(length(max = 3))]
    pub containers: Vec<PodContainerDiagnostic>,
    #[schemars(length(max = MAX_POD_DIAGNOSTIC_EVENTS))]
    pub events: Vec<PodEventDiagnostic>,
    pub complete: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PodContainerDiagnostic {
    pub name: String,
    pub init: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub state: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub waiting_reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i32>,
}

#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PodEventDiagnostic {
    pub reason: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub count: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub observed_at: Option<Time>,
}

#[derive(CustomResource, Clone, Debug, Deserialize, Serialize, JsonSchema)]
#[kube(
    group = "images.artifactory.dev",
    version = "v1alpha1",
    kind = "BuilderPool",
    namespaced,
    status = "Status"
)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BuilderPoolSpec {
    pub worker_image: String,
    pub buildkit_image: String,
    pub source_preparer_image: String,
    pub control_url: String,
    #[serde(default = "pull_policy")]
    pub image_pull_policy: String,
    #[schemars(range(min = 1, max = 1000))]
    pub max_active: u32,
    #[schemars(range(min = 1, max = 1000))]
    pub max_per_project: u32,
    #[serde(default)]
    pub node_selector: BTreeMap<String, String>,
    #[serde(default)]
    pub emulation_node_selector: BTreeMap<String, String>,
    #[serde(default)]
    pub emulation_platforms: Vec<String>,
    #[serde(default)]
    pub resources: WorkloadResources,
    #[serde(default)]
    pub ca_secret: String,
    #[serde(default)]
    pub buildkit_config_map: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proxy: Option<ProxyConfig>,
}
fn pull_policy() -> String {
    "IfNotPresent".into()
}

/// 每种任务角色独立申请资源，避免将编译预算重复分配给辅助容器。
#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkloadResources {
    #[serde(default = "source_resources")]
    pub source: ContainerResources,
    #[serde(default = "runner_resources")]
    pub runner: ContainerResources,
    #[serde(default = "buildkit_resources")]
    pub buildkit: ContainerResources,
    #[serde(default = "publisher_resources")]
    pub publisher: ContainerResources,
}

impl Default for WorkloadResources {
    fn default() -> Self {
        Self {
            source: source_resources(),
            runner: runner_resources(),
            buildkit: buildkit_resources(),
            publisher: publisher_resources(),
        }
    }
}

/// 容器 CPU/内存与工作卷预算；Runner 另承担保留源码的存储请求。
#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ContainerResources {
    pub cpu: String,
    pub memory: String,
    #[schemars(regex(pattern = r"^[1-9][0-9]*(Ki|Mi|Gi|Ti|Pi|Ei|k|M|G|T|P|E)?$"))]
    pub ephemeral_storage: String,
}

fn budget(cpu: &str, memory: &str, disk: &str) -> ContainerResources {
    ContainerResources {
        cpu: cpu.into(),
        memory: memory.into(),
        ephemeral_storage: disk.into(),
    }
}
fn source_resources() -> ContainerResources {
    budget("250m", "512Mi", "10Gi")
}
fn runner_resources() -> ContainerResources {
    budget("250m", "256Mi", "1Gi")
}
fn buildkit_resources() -> ContainerResources {
    budget("1", "2Gi", "20Gi")
}
fn publisher_resources() -> ContainerResources {
    budget("500m", "512Mi", "20Gi")
}

#[derive(CustomResource, Clone, Debug, Deserialize, Serialize, JsonSchema)]
#[kube(
    group = "images.artifactory.dev",
    version = "v1alpha1",
    kind = "ImageBuild",
    namespaced,
    status = "Status"
)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ImageBuildSpec {
    pub execution_id: String,
    pub workspace_id: String,
    pub project_id: String,
    pub pool: String,
    pub source_manifest_id: String,
    pub source_digest: String,
    pub task_secret: String,
    pub platforms: Vec<String>,
    pub allow_emulation: bool,
    #[serde(default, skip_serializing_if = "BuildMode::is_distributed")]
    #[schemars(with = "String")]
    pub build_mode: BuildMode,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub control_aggregation: bool,
    #[serde(default)]
    pub publish_only: bool,
    #[schemars(range(min = 1, max = 87000))]
    pub timeout_seconds: u32,
    #[serde(default)]
    pub cancel_requested: bool,
}

pub fn crds()
-> Vec<k8s_openapi::apiextensions_apiserver::pkg::apis::apiextensions::v1::CustomResourceDefinition>
{
    let pool = BuilderPool::crd();
    let mut image = serde_json::to_value(ImageBuild::crd()).unwrap();
    let spec = &mut image["spec"]["versions"][0]["schema"]["openAPIV3Schema"]["properties"]["spec"];
    for name in [
        "executionId",
        "workspaceId",
        "projectId",
        "sourceManifestId",
    ] {
        spec["properties"][name]["format"] = serde_json::json!("uuid");
    }
    spec["properties"]["platforms"]["minItems"] = serde_json::json!(1);
    spec["properties"]["platforms"]["maxItems"] = serde_json::json!(SUPPORTED_PLATFORMS.len());
    spec["properties"]["platforms"]["x-kubernetes-list-type"] = serde_json::json!("set");
    spec["properties"]["platforms"]["items"]["enum"] = serde_json::json!(SUPPORTED_PLATFORMS);
    spec["properties"]["buildMode"]["enum"] = serde_json::json!(["distributed", "single_node"]);
    spec["properties"]["buildMode"]["default"] = serde_json::json!("distributed");
    spec["properties"]["controlAggregation"]["default"] = serde_json::json!(false);
    let mut validations: Vec<_> = ["executionId", "workspaceId", "projectId", "pool", "sourceManifestId", "sourceDigest", "taskSecret", "platforms", "allowEmulation", "publishOnly", "timeoutSeconds"].iter().map(|f| serde_json::json!({"rule":format!("self.{f} == oldSelf.{f}"),"message":"execution context is immutable"})).collect();
    validations.push(serde_json::json!({"rule":"!oldSelf.cancelRequested || self.cancelRequested","message":"cancellation is irreversible"}));
    for (name, default) in [
        ("buildMode", "'distributed'"),
        ("controlAggregation", "false"),
    ] {
        validations.push(serde_json::json!({"rule":format!("(has(self.{name}) ? self.{name} : {default}) == (has(oldSelf.{name}) ? oldSelf.{name} : {default})"),"message":"execution mode is immutable"}));
    }
    validations.push(serde_json::json!({"rule":"!has(self.buildMode) || self.buildMode != 'single_node' || (has(self.controlAggregation) && self.controlAggregation && !self.publishOnly)","message":"single_node requires Control aggregation and a build execution"}));
    spec["x-kubernetes-validations"] = serde_json::Value::Array(validations);
    vec![pool, serde_json::from_value(image).unwrap()]
}
