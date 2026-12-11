//! [INPUT]: 依赖项目读权限、执行状态、ImageBuild 停机台账和部署命名空间内的 Pod。
//! [OUTPUT]: 提供实时构建列表、当前池配置、UID 绑定的日志入口和 Pod 诊断。
//! [POS]: 镜像构建器的只读 Kubernetes API 边界。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{
    dispatch::{current_observation, image_build_api},
    pools::builder_pool_api,
};
use crate::{
    auth::Auth,
    error::{ApiError, Result},
    store::{
        ControlStore,
        images::{ImageBuilderIdentity, ImageBuilderKey},
    },
};
use artifactory_image_protocol::MAX_IMAGE_PODS;
use k8s_openapi::{
    api::core::v1::{Container, ContainerStatus, Pod},
    apimachinery::pkg::{api::resource::Quantity, apis::meta::v1::Time},
};
use kube::{
    Api, Client,
    api::{DynamicObject, ListParams},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::{BTreeMap, BTreeSet},
    future::Future,
    time::Duration,
};
use tokio::time::{Instant, timeout_at};
use uuid::Uuid;

const READ_TIMEOUT: Duration = Duration::from_secs(5);
const READ_BATCH: u32 = 100;
const MAX_ARCHIVED_CONTAINERS: usize = 3;
const MAX_ARCHIVED_EVENTS: usize = 20;

#[derive(Serialize)]
pub(crate) struct BuilderPage {
    enabled: bool,
    namespace: Option<String>,
    items: Vec<ImageBuilder>,
}

#[derive(Serialize)]
pub(crate) struct BuilderDetail {
    resource: ImageBuilder,
    pool: BuilderPoolObservation,
    pods: Vec<BuilderPod>,
    pods_available: bool,
    log_execution: Option<LogExecution>,
    pod_diagnostics: Option<PodDiagnostics>,
}

#[derive(Serialize)]
struct LogExecution {
    id: Uuid,
    status: String,
}

#[derive(Deserialize, Serialize)]
struct PodDiagnostics {
    pods: Vec<ArchivedPod>,
    complete: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all(deserialize = "camelCase"))]
struct ArchivedPod {
    uid: Uuid,
    name: String,
    platform: String,
    node_name: Option<String>,
    phase: Option<String>,
    reason: Option<String>,
    containers: Vec<ArchivedContainer>,
    events: Vec<ArchivedEvent>,
    complete: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all(deserialize = "camelCase"))]
struct ArchivedContainer {
    name: String,
    init: bool,
    state: Option<String>,
    reason: Option<String>,
    waiting_reason: Option<String>,
    exit_code: Option<i32>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all(deserialize = "camelCase"))]
struct ArchivedEvent {
    reason: String,
    count: Option<i32>,
    observed_at: Option<Time>,
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
enum BuilderPoolObservation {
    Available(Box<BuilderPoolSpec>),
    Missing,
    Unavailable,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all(deserialize = "camelCase"))]
struct BuilderPoolSpec {
    max_active: u32,
    max_per_project: u32,
    #[serde(default)]
    node_selector: BTreeMap<String, String>,
    #[serde(default)]
    emulation_platforms: Vec<String>,
    #[serde(default)]
    emulation_node_selector: BTreeMap<String, String>,
    #[serde(default)]
    resources: BuilderPoolResources,
}

#[derive(Default, Deserialize, Serialize)]
struct BuilderPoolResources {
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<BuilderPoolBudget>,
    #[serde(skip_serializing_if = "Option::is_none")]
    runner: Option<BuilderPoolBudget>,
    #[serde(skip_serializing_if = "Option::is_none")]
    buildkit: Option<BuilderPoolBudget>,
    #[serde(skip_serializing_if = "Option::is_none")]
    publisher: Option<BuilderPoolBudget>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all(deserialize = "camelCase"))]
struct BuilderPoolBudget {
    cpu: String,
    memory: String,
    ephemeral_storage: String,
}

#[derive(Serialize)]
struct ImageBuilder {
    name: String,
    namespace: String,
    uid: Uuid,
    #[serde(flatten)]
    identity: ImageBuilderIdentity,
    created_at: Option<Time>,
    deletion_timestamp: Option<Time>,
    generation: Option<i64>,
    observed_generation: Option<i64>,
    phase: Option<String>,
    #[serde(flatten)]
    spec: BuilderSpec,
}

#[derive(Deserialize, Serialize)]
struct BuilderSpec {
    pool: String,
    platforms: Vec<String>,
    #[serde(default, rename(deserialize = "publishOnly"))]
    publish_only: bool,
    #[serde(rename(deserialize = "allowEmulation"))]
    allow_emulation: bool,
    #[serde(default, rename(deserialize = "cancelRequested"))]
    cancel_requested: bool,
    #[serde(rename(deserialize = "timeoutSeconds"))]
    timeout_seconds: u32,
}

#[derive(Serialize)]
struct BuilderPod {
    name: String,
    uid: String,
    platform: Option<String>,
    phase: Option<String>,
    reason: Option<String>,
    node_name: Option<String>,
    created_at: Option<Time>,
    start_time: Option<Time>,
    deletion_timestamp: Option<Time>,
    conditions: Vec<PodCondition>,
    containers: Vec<BuilderContainer>,
}

#[derive(Serialize)]
struct PodCondition {
    #[serde(rename = "type")]
    kind: String,
    status: String,
    reason: Option<String>,
    last_transition_time: Option<Time>,
}

#[derive(Serialize)]
struct BuilderContainer {
    name: String,
    image: Option<String>,
    init: bool,
    ready: Option<bool>,
    restart_count: Option<i32>,
    state: Option<&'static str>,
    reason: Option<String>,
    exit_code: Option<i32>,
    requests: BTreeMap<String, Quantity>,
    limits: BTreeMap<String, Quantity>,
}

pub(crate) async fn list(store: &ControlStore, auth: &Auth) -> Result<BuilderPage> {
    let namespace = super::configured_namespace();
    let mut items = Vec::new();
    if let Some(namespace) = &namespace
        && auth
            .project_roles
            .keys()
            .any(|id| auth.project(*id, "read").is_ok())
    {
        let deadline = Instant::now() + READ_TIMEOUT;
        let client = read(deadline, Client::try_default()).await?;
        let api = image_build_api(&client, namespace);
        let mut params = ListParams::default().limit(READ_BATCH);
        let mut keys = Vec::new();
        loop {
            let page = read(deadline, api.list(&params)).await?;
            for (item, key) in page
                .items
                .iter()
                .filter_map(|build| project_resource(build, namespace, auth))
            {
                items.push(item);
                keys.push(key);
            }
            match page
                .metadata
                .continue_
                .as_deref()
                .filter(|token| !token.is_empty())
            {
                Some(token) => params = params.continue_token(token),
                None => break,
            }
        }
        let mut identities = store.image_builder_identities(&keys).await?;
        for item in &mut items {
            item.identity = identities.remove(&item.uid).unwrap_or_default();
        }
        items.sort_unstable_by(|a, b| {
            b.created_at
                .cmp(&a.created_at)
                .then_with(|| a.name.cmp(&b.name))
        });
    }
    Ok(BuilderPage {
        enabled: namespace.is_some(),
        namespace,
        items,
    })
}

pub(crate) async fn detail(
    store: &ControlStore,
    auth: &Auth,
    name: &str,
    uid: Uuid,
) -> Result<BuilderDetail> {
    if !valid_name(name) {
        return Err(ApiError::BadRequest("invalid ImageBuild name".into()));
    }
    let namespace = super::configured_namespace().ok_or(ApiError::NotFound)?;
    if !auth
        .project_roles
        .keys()
        .any(|id| auth.project(*id, "read").is_ok())
    {
        return Err(ApiError::NotFound);
    }
    let deadline = Instant::now() + READ_TIMEOUT;
    let client = read(deadline, Client::try_default()).await?;
    let api = image_build_api(&client, &namespace);
    let build = read(deadline, api.get_opt(name))
        .await?
        .ok_or(ApiError::NotFound)?;
    let (mut resource, key) = project_resource(&build, &namespace, auth)
        .filter(|(resource, _)| resource.name == name && resource.uid == uid)
        .ok_or(ApiError::NotFound)?;
    let pod_diagnostics = project_archived_pods(&build, &resource);
    let (pods, pool, identities) = tokio::join!(
        list_pods(client.clone(), &resource, deadline),
        observe_pool(&client, &resource, deadline),
        store.image_builder_identities(std::slice::from_ref(&key)),
    );
    resource.identity = identities?.remove(&uid).unwrap_or_default();
    let log_execution = key
        .execution_id
        .zip(resource.identity.execution_status.take())
        .map(|(id, status)| LogExecution { id, status });
    Ok(BuilderDetail {
        resource,
        pool,
        pods_available: pods.is_ok(),
        pods: pods.unwrap_or_default(),
        log_execution,
        pod_diagnostics,
    })
}

async fn observe_pool(
    client: &Client,
    resource: &ImageBuilder,
    deadline: Instant,
) -> BuilderPoolObservation {
    let name = &resource.spec.pool;
    if !artifactory_image_protocol::dns_label(name) {
        return BuilderPoolObservation::Unavailable;
    }
    let api = builder_pool_api(client, &resource.namespace);
    match read(deadline, api.get_opt(name)).await {
        Ok(Some(pool))
            if pool.metadata.name.as_deref() == Some(name)
                && pool.metadata.namespace.as_deref() == Some(&resource.namespace) =>
        {
            BuilderPoolSpec::deserialize(&pool.data["spec"])
                .map_or(BuilderPoolObservation::Unavailable, |spec| {
                    BuilderPoolObservation::Available(Box::new(spec))
                })
        }
        Ok(None) => BuilderPoolObservation::Missing,
        Ok(Some(_)) | Err(_) => BuilderPoolObservation::Unavailable,
    }
}

async fn list_pods(
    client: Client,
    resource: &ImageBuilder,
    deadline: Instant,
) -> Result<Vec<BuilderPod>> {
    let api: Api<Pod> = Api::namespaced(client, &resource.namespace);
    let mut params = ListParams::default().limit(READ_BATCH);
    // Operator 给 Pod 附上 CR 名称标签。长名称无法用作标签值。
    if resource.name.len() <= 63 {
        params = params.labels(&format!("artifactory.dev/image-build={}", resource.name));
    }
    let mut pods = Vec::new();
    loop {
        let page = read(deadline, api.list(&params)).await?;
        pods.extend(
            page.items
                .into_iter()
                .filter_map(|pod| project_pod(pod, resource)),
        );
        match page
            .metadata
            .continue_
            .as_deref()
            .filter(|token| !token.is_empty())
        {
            Some(token) => params = params.continue_token(token),
            None => break,
        }
    }
    pods.sort_unstable_by(|a, b| a.name.cmp(&b.name));
    Ok(pods)
}

async fn read<T>(deadline: Instant, request: impl Future<Output = kube::Result<T>>) -> Result<T> {
    timeout_at(deadline, request)
        .await
        .map_err(|_| ApiError::GatewayTimeout("Kubernetes API timed out".into()))?
        .map_err(|_| ApiError::BadGateway("Kubernetes API unavailable".into()))
}

fn valid_name(name: &str) -> bool {
    name.len() <= 253 && name.split('.').all(artifactory_image_protocol::dns_label)
}

fn uuid_field(spec: &Value, field: &str) -> Option<Uuid> {
    Uuid::parse_str(spec.get(field)?.as_str()?).ok()
}

fn project_resource(
    build: &DynamicObject,
    namespace: &str,
    auth: &Auth,
) -> Option<(ImageBuilder, ImageBuilderKey)> {
    let spec = build.data.get("spec")?;
    let project_id = uuid_field(spec, "projectId")?;
    if build.metadata.namespace.as_deref() != Some(namespace)
        || uuid_field(spec, "workspaceId")? != auth.workspace_id
        || auth.project(project_id, "read").is_err()
    {
        return None;
    }
    let status = &build.data["status"];
    let phase = if current_observation(build) {
        match status["phase"].as_str() {
            Some("Succeeded" | "Failed" | "Canceled")
                if status["message"]
                    .as_str()
                    .is_some_and(|message| message.starts_with("CleanupPending:")) =>
            {
                Some("CleanupPending".into())
            }
            Some(phase @ ("Building" | "Publishing" | "Succeeded" | "Failed" | "Canceled")) => {
                Some(phase.into())
            }
            _ => None,
        }
    } else {
        None
    };
    let name = build
        .metadata
        .name
        .as_ref()
        .filter(|name| valid_name(name))?;
    let uid = Uuid::parse_str(build.metadata.uid.as_deref()?).ok()?;
    let key = ImageBuilderKey {
        uid,
        project_id,
        execution_id: uuid_field(spec, "executionId"),
    };
    let resource = ImageBuilder {
        name: name.clone(),
        namespace: namespace.into(),
        uid,
        identity: ImageBuilderIdentity::default(),
        created_at: build.metadata.creation_timestamp.clone(),
        deletion_timestamp: build.metadata.deletion_timestamp.clone(),
        generation: build.metadata.generation,
        observed_generation: status["observedGeneration"].as_i64(),
        phase,
        spec: BuilderSpec::deserialize(spec).ok()?,
    };
    Some((resource, key))
}

fn project_archived_pods(build: &DynamicObject, resource: &ImageBuilder) -> Option<PodDiagnostics> {
    let status = build.data.get("status")?;
    let ownership = status.get("podOwnership")?;
    if uuid_field(ownership, "imageBuildUid") != Some(resource.uid) {
        return None;
    }
    let owned = ownership.get("pods")?.as_array()?;
    let mut diagnostics = PodDiagnostics::deserialize(status.get("podDiagnostics")?).ok()?;
    if diagnostics.pods.len() > MAX_IMAGE_PODS || owned.len() > MAX_IMAGE_PODS {
        return None;
    }
    let mut seen = BTreeSet::new();
    let reported = diagnostics.pods.len();
    diagnostics.pods.retain(|pod| {
        valid_name(&pod.name)
            && (pod.platform == "publish"
                || artifactory_image_protocol::SUPPORTED_PLATFORMS.contains(&pod.platform.as_str()))
            && owned.iter().any(|entry| {
                uuid_field(entry, "uid") == Some(pod.uid)
                    && entry["name"].as_str() == Some(&pod.name)
                    && entry["platform"].as_str() == Some(&pod.platform)
            })
            && seen.insert(pod.uid)
    });
    diagnostics.complete &=
        diagnostics.pods.len() == reported && diagnostics.pods.len() == owned.len();
    for pod in &mut diagnostics.pods {
        pod.node_name = pod.node_name.take().filter(|name| valid_name(name));
        pod.phase = status_code(pod.phase.take());
        pod.reason = status_code(pod.reason.take());
        let container_count = pod.containers.len();
        let event_count = pod.events.len();
        pod.containers.truncate(MAX_ARCHIVED_CONTAINERS);
        pod.events.truncate(MAX_ARCHIVED_EVENTS);
        pod.containers.retain_mut(|container| {
            container.state = status_code(container.state.take());
            container.reason = status_code(container.reason.take());
            container.waiting_reason = status_code(container.waiting_reason.take());
            artifactory_image_protocol::dns_label(&container.name)
        });
        pod.events.retain(|event| is_status_code(&event.reason));
        pod.complete &= pod.containers.len() == container_count && pod.events.len() == event_count;
        diagnostics.complete &= pod.complete;
    }
    Some(diagnostics)
}

fn project_pod(pod: Pod, resource: &ImageBuilder) -> Option<BuilderPod> {
    let metadata = pod.metadata;
    if metadata.namespace.as_deref() != Some(&resource.namespace)
        || !metadata.owner_references.as_ref().is_some_and(|owners| {
            owners.iter().any(|owner| {
                owner.controller == Some(true)
                    && owner.api_version == "images.artifactory.dev/v1alpha1"
                    && owner.kind == "ImageBuild"
                    && owner.name == resource.name
                    && Uuid::parse_str(&owner.uid).ok() == Some(resource.uid)
            })
        })
    {
        return None;
    }
    let spec = pod.spec?;
    let status = pod.status.unwrap_or_default();
    let containers = spec
        .init_containers
        .unwrap_or_default()
        .into_iter()
        .map(|container| {
            project_container(
                container,
                status
                    .init_container_statuses
                    .as_deref()
                    .unwrap_or_default(),
                true,
            )
        })
        .chain(spec.containers.into_iter().map(|container| {
            project_container(
                container,
                status.container_statuses.as_deref().unwrap_or_default(),
                false,
            )
        }))
        .collect();
    let conditions = status
        .conditions
        .unwrap_or_default()
        .into_iter()
        .filter_map(|condition| {
            Some(PodCondition {
                kind: status_code(Some(condition.type_))?,
                status: status_code(Some(condition.status))?,
                reason: status_code(condition.reason),
                last_transition_time: condition.last_transition_time,
            })
        })
        .collect();
    Some(BuilderPod {
        name: metadata.name?,
        uid: metadata.uid?,
        platform: metadata.labels.as_ref().and_then(|labels| {
            let suffix = labels.get("artifactory.dev/platform")?;
            if suffix == "publish" {
                return Some("publish".into());
            }
            artifactory_image_protocol::SUPPORTED_PLATFORMS
                .into_iter()
                .find(|platform| {
                    artifactory_image_protocol::ImagePlatform::parse(platform)
                        .is_ok_and(|p| p.suffix() == *suffix)
                })
                .map(str::to_owned)
        }),
        phase: status_code(status.phase),
        reason: status_code(status.reason),
        node_name: spec.node_name,
        created_at: metadata.creation_timestamp,
        start_time: status.start_time,
        deletion_timestamp: metadata.deletion_timestamp,
        conditions,
        containers,
    })
}

fn status_code(value: Option<String>) -> Option<String> {
    value.filter(|code| is_status_code(code))
}

fn is_status_code(code: &str) -> bool {
    !code.is_empty()
        && code.len() <= 80
        && code
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

fn project_container(
    container: Container,
    statuses: &[ContainerStatus],
    init: bool,
) -> BuilderContainer {
    let status = statuses.iter().find(|status| status.name == container.name);
    let (state, reason, exit_code) = match status.and_then(|status| status.state.as_ref()) {
        Some(state) if state.waiting.is_some() => (
            Some("Waiting"),
            state.waiting.as_ref().and_then(|wait| wait.reason.clone()),
            None,
        ),
        Some(state) if state.running.is_some() => (Some("Running"), None, None),
        Some(state) if state.terminated.is_some() => {
            let ended = state.terminated.as_ref().unwrap();
            (
                Some("Terminated"),
                ended.reason.clone(),
                Some(ended.exit_code),
            )
        }
        _ => (None, None, None),
    };
    let resources = container.resources.unwrap_or_default();
    BuilderContainer {
        name: container.name,
        image: container.image,
        init,
        ready: status.map(|status| status.ready),
        restart_count: status.map(|status| status.restart_count),
        state,
        reason: status_code(reason),
        exit_code,
        requests: resources.requests.unwrap_or_default(),
        limits: resources.limits.unwrap_or_default(),
    }
}
