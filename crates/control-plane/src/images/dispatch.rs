//! [INPUT]: 依赖镜像持久化认领、OCI 平台、固定源码、加密材料与 Kubernetes API。
//! [OUTPUT]: 派发双模式 ImageBuild，兼容 CRD 默认字段并复核唯一 Pod UID 与完整停机状态后通过租约验证候选 Index。
//! [POS]: 多副本可重放的控制平面到 Operator 交付边界。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{Config, tasks};
use crate::{
    crypto,
    state::AppState,
    store::images::{ImageExecution, ImageStop},
};
use anyhow::{Result, ensure};
use artifactory_image_protocol::{BuildMode, BuildTask, PublishTask};
use k8s_openapi::api::core::v1::{Pod, Secret};
use kube::{
    Api, Client, ResourceExt,
    api::{ApiResource, DeleteParams, DynamicObject, ListParams, Patch, PatchParams, PostParams},
};
use serde_json::json;
use uuid::Uuid;

pub(super) fn serialize_materials(build: &BuildTask, publish: &PublishTask) -> Result<Vec<u8>> {
    let bytes = serde_json::to_vec(&json!({
        "build.json": serde_json::to_string(build)?,
        "publish.json": serde_json::to_string(publish)?,
    }))?;
    ensure!(
        bytes.len() <= 900 * 1024,
        "task Secret exceeds Kubernetes limit"
    );
    Ok(bytes)
}

pub(super) fn image_build_api(client: &Client, namespace: &str) -> Api<DynamicObject> {
    let resource = ApiResource {
        group: "images.artifactory.dev".into(),
        version: "v1alpha1".into(),
        api_version: "images.artifactory.dev/v1alpha1".into(),
        kind: "ImageBuild".into(),
        plural: "imagebuilds".into(),
    };
    Api::namespaced_with(client.clone(), namespace, &resource)
}

pub(super) fn image_build_name(execution_id: Uuid) -> String {
    format!("image-{}", execution_id.simple())
}

pub(super) fn current_observation(build: &DynamicObject) -> bool {
    build.metadata.generation.is_some_and(|generation| {
        generation > 0 && build.data["status"]["observedGeneration"].as_i64() == Some(generation)
    })
}
pub(crate) fn expected_image_spec(e: &ImageExecution, digest: &str) -> serde_json::Value {
    let mut spec = json!({"executionId":e.id,"workspaceId":e.workspace_id,"projectId":e.project_id,"pool":e.spec.pool,"sourceManifestId":e.source_manifest_id,"sourceDigest":digest,"taskSecret":format!("image-{}-task",e.id.simple()),"platforms":e.spec.platforms,"allowEmulation":e.spec.allow_emulation,"publishOnly":e.operation=="publish","timeoutSeconds":e.task_timeout_seconds,"cancelRequested":false});
    if e.control_aggregation {
        spec["controlAggregation"] = json!(true);
    }
    if e.operation == "build" && e.spec.build_mode == BuildMode::SingleNode {
        spec["buildMode"] = json!("single_node");
    }
    spec
}

pub(crate) fn image_spec_matches(actual: &serde_json::Value, expected: &serde_json::Value) -> bool {
    let (Some(actual), Some(expected)) = (actual.as_object(), expected.as_object()) else {
        return false;
    };
    let normalize = |mut spec: serde_json::Map<String, serde_json::Value>| {
        if spec.get("buildMode") == Some(&json!("distributed")) {
            spec.remove("buildMode");
        }
        if spec.get("controlAggregation") == Some(&json!(false)) {
            spec.remove("controlAggregation");
        }
        spec
    };
    normalize(actual.clone()) == normalize(expected.clone())
}

fn verify_stopped_build(build: &DynamicObject, e: &ImageExecution, pods: &[Pod]) -> Result<()> {
    let uid = build
        .uid()
        .ok_or_else(|| anyhow::anyhow!("ImageBuild UID missing"))?;
    let ledger = &build.data["status"]["podOwnership"];
    ensure!(
        ledger["imageBuildUid"] == uid,
        "image stop ledger identity changed"
    );
    ensure!(
        ledger["creating"].is_null(),
        "image Pod creation still pending"
    );
    let records = ledger["pods"]
        .as_array()
        .ok_or_else(|| anyhow::anyhow!("image Pod stop ledger missing"))?;
    let expected: Vec<String> = if e.spec.build_mode == BuildMode::SingleNode {
        vec!["multi".into()]
    } else {
        e.spec.platforms.clone()
    };
    ensure!(
        records.len() == expected.len(),
        "image Pod stop ledger incomplete"
    );
    let mut seen = std::collections::BTreeSet::new();
    let mut seen_uids = std::collections::BTreeSet::new();
    for record in records {
        let platform = record["platform"]
            .as_str()
            .ok_or_else(|| anyhow::anyhow!("image Pod platform missing"))?;
        ensure!(
            expected.iter().any(|p| p == platform) && seen.insert(platform),
            "unexpected image Pod platform"
        );
        let suffix = if platform == "multi" {
            "multi".to_owned()
        } else {
            artifactory_image_protocol::ImagePlatform::parse(platform)?.suffix()
        };
        ensure!(
            record["name"] == format!("{}-{suffix}", image_build_name(e.id))
                && record["uid"]
                    .as_str()
                    .is_some_and(|v| !v.is_empty() && seen_uids.insert(v))
                && record["stopped"] == true,
            "image Pod stop evidence incomplete"
        );
        if let Some(pod) = pods
            .iter()
            .find(|p| Some(p.name_any().as_str()) == record["name"].as_str())
        {
            ensure!(
                pod.uid().as_deref() == record["uid"].as_str(),
                "image Pod UID changed during aggregation"
            );
            ensure!(
                pod.owner_references()
                    .iter()
                    .any(|r| r.controller == Some(true)
                        && r.uid == uid
                        && r.name == build.name_any()
                        && r.kind == "ImageBuild"
                        && r.api_version == "images.artifactory.dev/v1alpha1"),
                "image Pod ownership changed during aggregation"
            );
            let spec = pod
                .spec
                .as_ref()
                .ok_or_else(|| anyhow::anyhow!("image Pod spec missing"))?;
            let status = pod
                .status
                .as_ref()
                .ok_or_else(|| anyhow::anyhow!("image Pod status missing"))?;
            ensure!(
                !spec.containers.is_empty() && status.phase.as_deref() == Some("Succeeded"),
                "image Pod is not successful"
            );
            for (containers, statuses) in [
                (spec.containers.as_slice(), &status.container_statuses),
                (
                    spec.init_containers.as_deref().unwrap_or_default(),
                    &status.init_container_statuses,
                ),
            ] {
                for container in containers {
                    ensure!(
                        statuses.iter().flatten().any(|c| c.name == container.name
                            && c.state
                                .as_ref()
                                .and_then(|v| v.terminated.as_ref())
                                .is_some_and(|v| v.exit_code == 0
                                    && v.reason.as_deref() != Some("OOMKilled"))),
                        "image container stop is unconfirmed"
                    );
                }
            }
        }
    }
    for pod in pods.iter().filter(|p| {
        p.owner_references()
            .iter()
            .any(|r| r.controller == Some(true) && r.uid == uid && r.kind == "ImageBuild")
    }) {
        ensure!(
            records
                .iter()
                .any(|r| r["uid"].as_str() == pod.uid().as_deref()),
            "unrecorded image Pod exists"
        );
    }
    Ok(())
}

async fn aggregate_candidate(
    state: &AppState,
    config: &Config,
    client: &Client,
    e: &ImageExecution,
    build: &DynamicObject,
    materials: &std::collections::BTreeMap<String, String>,
) -> Result<()> {
    let uid = build
        .uid()
        .ok_or_else(|| anyhow::anyhow!("ImageBuild UID missing"))?;
    let pods = Api::<Pod>::namespaced(client.clone(), &config.namespace)
        .list(&ListParams::default())
        .await?
        .items;
    verify_stopped_build(build, e, &pods)?;
    let owner = Uuid::new_v4().to_string();
    let Some(generation) = state
        .store
        .claim_image_aggregation(e.id, &uid, &owner)
        .await?
    else {
        anyhow::bail!("image aggregation is owned by another Control replica");
    };
    let operation = async {
        let current = state.store.image_execution(e.id).await?;
        let task: PublishTask = serde_json::from_str(
            materials
                .get("publish.json")
                .ok_or_else(|| anyhow::anyhow!("publication credentials missing"))?,
        )?;
        ensure!(
            task.execution_id == e.id.to_string()
                && task.source_repository == current.candidate_repository
                && task.destination_repository == current.candidate_repository
                && task.destination.is_none()
                && current.operation == "build",
            "candidate aggregation context changed"
        );
        let registry = artifactory_oci_registry_client::Registry::new(
            task.registry,
            state.settings.insecure_dev,
        )?;
        let digest = if current.spec.build_mode == BuildMode::SingleNode {
            current
                .published_digest
                .clone()
                .ok_or_else(|| anyhow::anyhow!("BuildKit index report missing"))?
        } else {
            let bytes =
                artifactory_image_protocol::index(&current.spec.platforms, &current.results)?;
            let digest = artifactory_image_protocol::sha256(&bytes);
            registry
                .ensure_tag_available(&current.candidate_repository, "candidate", &digest)
                .await?;
            registry
                .put_manifest(&current.candidate_repository, &digest, &bytes)
                .await?;
            registry
                .put_manifest(&current.candidate_repository, "candidate", &bytes)
                .await?;
            digest
        };
        let results = registry
            .verify_index(
                &current.candidate_repository,
                &digest,
                &current.spec.platforms,
            )
            .await?;
        ensure!(
            results.len() == current.results.len()
                && results
                    .iter()
                    .all(|result| current.results.iter().any(|saved| saved == result)),
            "candidate index platform results differ"
        );
        let context = state.store.assignment_context(current.job_id).await?;
        for platform in &current.spec.platforms {
            registry
                .verify_release_metadata(
                    &current.candidate_repository,
                    &digest,
                    platform,
                    &context.release_version,
                    &context.commit_sha,
                )
                .await?;
        }
        ensure!(
            artifactory_image_protocol::sha256(
                &registry
                    .manifest(&current.candidate_repository, "candidate")
                    .await?
            ) == digest,
            "candidate tag differs from verified index"
        );
        let observed = image_build_api(client, &config.namespace)
            .get(&build.name_any())
            .await?;
        verify_terminal(&observed, build, &uid, "Succeeded")?;
        let pods = Api::<Pod>::namespaced(client.clone(), &config.namespace)
            .list(&ListParams::default())
            .await?
            .items;
        verify_stopped_build(&observed, &current, &pods)?;
        state
            .store
            .finish_image_aggregation(e.id, &uid, &owner, generation, &digest)
            .await
    };
    let result = match tokio::time::timeout(std::time::Duration::from_secs(50), operation).await {
        Ok(result) => result,
        Err(_) => Err(anyhow::anyhow!("image aggregation timed out")),
    };
    if result.is_err() {
        state
            .store
            .release_image_aggregation(e.id, &owner, generation)
            .await?;
    }
    result
}

async fn deliver(
    state: &AppState,
    config: &Config,
    client: &Client,
    e: &ImageExecution,
) -> Result<()> {
    let api = image_build_api(client, &config.namespace);
    let name = image_build_name(e.id);
    let secret_name = format!("{name}-task");
    if let Some(stop) = state.store.image_stop_status(e.id).await? {
        if let ImageStop::Terminate(status) = stop {
            if let Some(existing) = api.get_opt(&name).await? {
                ensure!(
                    existing.labels().get("artifactory.dev/execution") == Some(&e.id.to_string()),
                    "ImageBuild identity conflict"
                );
                api.patch(
                    &name,
                    &PatchParams::default(),
                    &Patch::Merge(json!({"spec":{"cancelRequested":true}})),
                )
                .await?;
            }
            state.store.finish_image(e.id, status).await?;
        }
        let secrets: Api<Secret> = Api::namespaced(client.clone(), &config.namespace);
        if let Some(secret) = secrets.get_opt(&secret_name).await? {
            ensure!(
                secret.labels().get("artifactory.dev/execution") == Some(&e.id.to_string()),
                "task Secret identity conflict"
            );
            secrets
                .delete(
                    &secret_name,
                    &DeleteParams {
                        preconditions: Some(kube::api::Preconditions {
                            uid: secret.uid(),
                            resource_version: None,
                        }),
                        ..Default::default()
                    },
                )
                .await?;
        }
        state.store.clear_image_task(e.id).await?;
        return Ok(());
    }
    let Some(envelope) = &e.task_envelope else {
        state.store.finish_image(e.id, "failed").await?;
        return Ok(());
    };
    let bytes = crypto::open_context(&state.settings.master_key, envelope, e.id.as_bytes())?;
    let materials: std::collections::BTreeMap<String, String> = serde_json::from_slice(&bytes)?;
    let digest = state
        .store
        .source_manifest_digest(e.source_manifest_id)
        .await?;
    let desired_build: DynamicObject = serde_json::from_value(
        json!({"apiVersion":"images.artifactory.dev/v1alpha1","kind":"ImageBuild","metadata":{"name":name,"namespace":config.namespace,"labels":{"artifactory.dev/execution":e.id.to_string()}},"spec":expected_image_spec(e,&digest)}),
    )?;
    let build = match api.get_opt(&name).await? {
        Some(v) => v,
        None => {
            ensure!(e.image_build_uid.is_none(), "bound ImageBuild disappeared");
            match api.create(&PostParams::default(), &desired_build).await {
                Ok(v) => v,
                Err(kube::Error::Api(e)) if e.code == 409 => api.get(&name).await?,
                Err(e) => return Err(e.into()),
            }
        }
    };
    verify_build(&build, &desired_build)?;
    let uid = build
        .uid()
        .ok_or_else(|| anyhow::anyhow!("ImageBuild UID required"))?;
    state.store.bind_image_build(e.id, &uid).await?;
    let secrets: Api<Secret> = Api::namespaced(client.clone(), &config.namespace);
    let desired: Secret = serde_json::from_value(
        json!({"apiVersion":"v1","kind":"Secret","metadata":{"name":secret_name,"namespace":config.namespace,"labels":{"artifactory.dev/execution":e.id.to_string()},"ownerReferences":[{"apiVersion":"images.artifactory.dev/v1alpha1","kind":"ImageBuild","name":name,"uid":build.uid(),"controller":true,"blockOwnerDeletion":false}]},"immutable":true,"stringData":materials}),
    )?;
    match secrets.create(&PostParams::default(), &desired).await {
        Ok(_) => (),
        Err(kube::Error::Api(error)) if error.code == 409 => {
            let existing = secrets.get(&secret_name).await?;
            ensure!(
                existing
                    .owner_references()
                    .iter()
                    .any(|r| Some(&r.uid) == build.metadata.uid.as_ref()),
                "task Secret owner conflict"
            );
            for (key, value) in &materials {
                ensure!(
                    existing
                        .data
                        .as_ref()
                        .and_then(|d| d.get(key))
                        .is_some_and(|v| v.0 == value.as_bytes()),
                    "task Secret content changed"
                );
            }
        }
        Err(e) => return Err(e.into()),
    }
    if build.data["status"]["phase"] == "Failed" {
        let current = api.get(&name).await?;
        verify_terminal(&current, &desired_build, &uid, "Failed")?;
        let message = failure_summary(&current);
        state.store.fail_image_build(e.id, &uid, &message).await?;
    } else if build.data["status"]["phase"] == "Succeeded" {
        let current = api.get(&name).await?;
        verify_terminal(&current, &desired_build, &uid, "Succeeded")?;
        if e.operation == "build" && e.control_aggregation {
            aggregate_candidate(state, config, client, e, &current, &materials).await?;
        }
        state.store.complete_image(e.id, &uid).await?;
    }
    Ok(())
}
fn verify_terminal(
    build: &DynamicObject,
    desired: &DynamicObject,
    uid: &str,
    phase: &str,
) -> Result<()> {
    verify_build(build, desired)?;
    ensure!(
        build.uid().as_deref() == Some(uid),
        "ImageBuild UID changed"
    );
    ensure!(
        build.data["status"]["phase"] == phase && current_observation(build),
        "ImageBuild terminal observation is stale"
    );
    Ok(())
}
fn failure_summary(build: &DynamicObject) -> String {
    build.data["status"]["message"]
        .as_str()
        .and_then(|message| {
            message
                .lines()
                .find(|line| line.starts_with("Image failure: "))
        })
        .filter(|line| valid_failure_summary(line))
        .unwrap_or("image Pod failed; inspect build logs")
        .to_owned()
}
fn valid_failure_summary(line: &str) -> bool {
    if line == "Image failure: reason=Unknown"
        || line == artifactory_image_protocol::BUILDER_POOL_NOT_FOUND
    {
        return true;
    }
    let Some((platform, detail)) = line
        .strip_prefix("Image failure: platform=")
        .and_then(|line| line.split_once(' '))
    else {
        return false;
    };
    if !artifactory_image_protocol::SUPPORTED_PLATFORMS.contains(&platform)
        && !matches!(platform, "publish" | "unknown" | "multi")
    {
        return false;
    }
    let known = |reason: &str| {
        [
            "Evicted",
            "OOMKilled",
            "DeadlineExceeded",
            "NodeLost",
            "Shutdown",
            "Error",
            "ContainerCannotRun",
            "StartError",
            "Missing",
            "IdentityChanged",
            "Deleting",
            "Failed",
        ]
        .contains(&reason)
    };
    if let Some(reason) = detail.strip_prefix("pod=") {
        return known(reason);
    }
    let Some((container, detail)) = detail
        .strip_prefix("container=")
        .and_then(|line| line.split_once(" reason="))
    else {
        return false;
    };
    let Some((reason, code)) = detail.split_once(" exit=") else {
        return false;
    };
    ["source", "worker", "buildkit", "unknown"].contains(&container)
        && known(reason)
        && code.parse::<i32>().is_ok()
}
fn verify_build(build: &DynamicObject, desired: &DynamicObject) -> Result<()> {
    ensure!(
        build.labels().get("artifactory.dev/execution")
            == desired.labels().get("artifactory.dev/execution")
            && image_spec_matches(&build.data["spec"], &desired.data["spec"]),
        "ImageBuild execution context conflict"
    );
    Ok(())
}
pub async fn tick(state: &AppState, config: &Config, client: &Client) -> Result<()> {
    for id in state.store.image_pending().await? {
        let e = state.store.image_execution(id).await?;
        if let Err(error) = deliver(state, config, client, &e).await {
            tracing::warn!(%id,%error,"image delivery deferred");
        }
    }
    for job in state.store.image_candidates().await? {
        let id = Uuid::new_v4();
        let build_token = crypto::token();
        let publish_token = crypto::token();
        if !state
            .store
            .claim_image(
                job,
                id,
                &crypto::hash(&build_token),
                &crypto::hash(&publish_token),
            )
            .await?
        {
            continue;
        }
        let result = async {
            let e = state.store.image_execution(id).await?;
            let build = tasks::build(state, config, &e, &build_token).await?;
            let publish = tasks::publication(state, config, &e, &publish_token).await?;
            let bytes = serialize_materials(&build, &publish)?;
            let envelope = crypto::seal_context(&state.settings.master_key, &bytes, id.as_bytes())?;
            state.store.save_image_task(id, &envelope).await?;
            let execution = state.store.image_execution(id).await?;
            if let Err(error) = deliver(state, config, client, &execution).await {
                tracing::warn!(%id,%error,"image delivery deferred");
            }
            Ok::<_, anyhow::Error>(())
        }
        .await;
        if let Err(error) = result {
            tracing::warn!(%id,%error,"image preparation failed");
            state.store.finish_image(id, "failed").await?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn failure_summary_accepts_only_structured_operator_fields() {
        let mut build: DynamicObject = serde_json::from_value(json!({"apiVersion":"images.artifactory.dev/v1alpha1","kind":"ImageBuild","metadata":{"name":"build"}})).unwrap();
        for message in [
            "Image failure: reason=BuilderPoolNotFound",
            "Image failure: platform=linux/amd64 pod=Evicted",
            "Image failure: platform=linux/arm64 container=buildkit reason=OOMKilled exit=137",
            "Image failure: platform=publish pod=DeadlineExceeded",
        ] {
            build.data["status"] = json!({"message":format!("CleanupPending: waiting\n{message}")});
            assert_eq!(failure_summary(&build), message);
        }
        for message in [
            "Image failure: private-token",
            "Image failure: platform=linux/amd64 pod=Evicted secret=private-token",
            "Image failure: platform=linux/amd64 container=secret reason=Error exit=1",
            "Image failure: platform=linux/amd64 pod=https://private.invalid?token=secret",
        ] {
            build.data["status"] = json!({"message":message});
            assert_eq!(
                failure_summary(&build),
                "image Pod failed; inspect build logs"
            );
        }
    }
    #[test]
    fn reused_crd_must_keep_the_complete_execution_context() {
        let desired: DynamicObject = serde_json::from_value(json!({"apiVersion":"images.artifactory.dev/v1alpha1","kind":"ImageBuild","metadata":{"name":"test","labels":{"artifactory.dev/execution":"execution"}},"spec":{"executionId":"execution","taskSecret":"task","platforms":["linux/amd64"],"timeoutSeconds":1200,"cancelRequested":false}})).unwrap();
        assert!(verify_build(&desired, &desired).is_ok());
        for (field, value) in [
            ("taskSecret", json!("other")),
            ("platforms", json!(["linux/arm64"])),
            ("timeoutSeconds", json!(1)),
            ("cancelRequested", json!(true)),
        ] {
            let mut changed = desired.clone();
            changed.data["spec"][field] = value;
            assert!(verify_build(&changed, &desired).is_err(), "{field}");
        }
    }
    fn execution(single: bool, control: bool) -> ImageExecution {
        serde_json::from_value(json!({"id":Uuid::from_u128(1),"workspace_id":Uuid::from_u128(2),"project_id":Uuid::from_u128(3),"job_id":Uuid::from_u128(4),"source_manifest_id":Uuid::from_u128(5),"plan_revision_id":null,"parent_id":null,"operation":"build","status":"running","spec":{"name":"app","platforms":["linux/amd64","linux/arm64"],"build_mode":if single {"single_node"}else{"distributed"}},"candidate_repository":"candidate/app","destination_repository":"candidate/app","destination_credential":null,"destination_registry":null,"tags":["candidate"],"root_digest":null,"published_digest":null,"image_build_uid":"build-uid","task_envelope":"sealed","results":[],"cancel_requested":false,"control_aggregation":control,"timeout_seconds":600,"task_timeout_seconds":600})).unwrap()
    }
    #[test]
    fn image_spec_freezes_new_modes_without_changing_legacy_execution() {
        let old = expected_image_spec(&execution(false, false), "digest");
        assert!(old.get("controlAggregation").is_none() && old.get("buildMode").is_none());
        let distributed = expected_image_spec(&execution(false, true), "digest");
        assert_eq!(distributed["controlAggregation"], true);
        assert!(distributed.get("buildMode").is_none());
        let single = expected_image_spec(&execution(true, true), "digest");
        assert_eq!(single["buildMode"], "single_node");
        let mut publish = execution(true, false);
        publish.operation = "publish".into();
        let publish = expected_image_spec(&publish, "digest");
        assert_eq!(publish["publishOnly"], true);
        assert!(publish.get("buildMode").is_none());
    }
    #[test]
    fn image_spec_only_tolerates_the_two_known_crd_defaults() {
        let old = expected_image_spec(&execution(false, false), "digest");
        let mut defaulted = old.clone();
        defaulted["buildMode"] = json!("distributed");
        defaulted["controlAggregation"] = json!(false);
        assert!(image_spec_matches(&defaulted, &old));
        assert!(image_spec_matches(&old, &defaulted));
        let mut desired: DynamicObject = serde_json::from_value(json!({
            "apiVersion":"images.artifactory.dev/v1alpha1","kind":"ImageBuild",
            "metadata":{"name":"test","labels":{"artifactory.dev/execution":"execution"}},
            "spec":old
        }))
        .unwrap();
        let mut observed = desired.clone();
        observed.data["spec"] = defaulted.clone();
        verify_build(&observed, &desired).unwrap();
        for (key, value) in [
            ("buildMode", json!("single_node")),
            ("buildMode", serde_json::Value::Null),
            ("controlAggregation", json!(true)),
            ("controlAggregation", serde_json::Value::Null),
            ("futureField", json!(false)),
            ("timeoutSeconds", json!(601)),
        ] {
            let mut changed = defaulted.clone();
            changed[key] = value;
            assert!(!image_spec_matches(&changed, &old), "accepted {key}");
        }
        desired.data["spec"] = expected_image_spec(&execution(false, true), "digest");
        assert!(verify_build(&observed, &desired).is_err());
        let single = expected_image_spec(&execution(true, true), "digest");
        assert!(!image_spec_matches(&defaulted, &single));
        assert!(!image_spec_matches(
            &serde_json::Value::Null,
            &serde_json::Value::Null
        ));
    }
    #[test]
    fn aggregation_requires_every_assigned_pod_to_have_stop_evidence() {
        for single in [false, true] {
            let e = execution(single, true);
            let platforms = if single {
                vec!["multi".to_owned()]
            } else {
                e.spec.platforms.clone()
            };
            let records=platforms.iter().map(|platform|json!({"name":format!("{}-{}",image_build_name(e.id),if platform=="multi" {"multi".to_owned()}else{artifactory_image_protocol::ImagePlatform::parse(platform).unwrap().suffix()}),"uid":format!("pod-{platform}"),"platform":platform,"stopped":true})).collect::<Vec<_>>();
            let build:DynamicObject=serde_json::from_value(json!({"apiVersion":"images.artifactory.dev/v1alpha1","kind":"ImageBuild","metadata":{"name":image_build_name(e.id),"uid":"build-uid","generation":1},"spec":expected_image_spec(&e,"digest"),"status":{"phase":"Succeeded","observedGeneration":1,"podOwnership":{"imageBuildUid":"build-uid","creating":null,"pods":records}}})).unwrap();
            verify_stopped_build(&build, &e, &[]).unwrap();
            for (path, value) in [
                ("/status/podOwnership/imageBuildUid", json!("other")),
                ("/status/podOwnership/creating", json!("pending")),
                ("/status/podOwnership/pods/0/stopped", json!(false)),
                ("/status/podOwnership/pods/0/platform", json!("publish")),
                ("/status/podOwnership/pods/0/name", json!("other")),
                ("/status/podOwnership/pods/0/uid", json!("")),
            ] {
                let mut changed = serde_json::to_value(&build).unwrap();
                *changed.pointer_mut(path).unwrap() = value;
                assert!(
                    verify_stopped_build(&serde_json::from_value(changed).unwrap(), &e, &[])
                        .is_err(),
                    "accepted {path}"
                );
            }
        }
    }

    #[test]
    fn aggregation_rechecks_live_pod_uid_owner_and_every_container() {
        let e = execution(true, true);
        let name = format!("{}-multi", image_build_name(e.id));
        let build: DynamicObject = serde_json::from_value(json!({
            "apiVersion":"images.artifactory.dev/v1alpha1","kind":"ImageBuild",
            "metadata":{"name":image_build_name(e.id),"uid":"build-uid","generation":1},
            "status":{"podOwnership":{"imageBuildUid":"build-uid","creating":null,
                "pods":[{"name":name,"uid":"pod-uid","platform":"multi","stopped":true}]}}
        }))
        .unwrap();
        let pod = json!({
            "apiVersion":"v1","kind":"Pod",
            "metadata":{"name":name,"uid":"pod-uid","ownerReferences":[{
                "apiVersion":"images.artifactory.dev/v1alpha1","kind":"ImageBuild",
                "name":image_build_name(e.id),"uid":"build-uid","controller":true
            }]},
            "spec":{"containers":[{"name":"worker"},{"name":"buildkit"}],
                "initContainers":[{"name":"source"}]},
            "status":{"phase":"Succeeded",
                "containerStatuses":[
                    {"name":"worker","image":"worker","imageID":"worker","ready":false,"restartCount":0,"state":{"terminated":{"exitCode":0}}},
                    {"name":"buildkit","image":"buildkit","imageID":"buildkit","ready":false,"restartCount":0,"state":{"terminated":{"exitCode":0}}}
                ],
                "initContainerStatuses":[
                    {"name":"source","image":"source","imageID":"source","ready":false,"restartCount":0,"state":{"terminated":{"exitCode":0}}}
                ]}
        });
        verify_stopped_build(&build, &e, &[serde_json::from_value(pod.clone()).unwrap()]).unwrap();
        for (path, value) in [
            ("/metadata/uid", json!("replacement")),
            ("/metadata/ownerReferences/0/uid", json!("replacement")),
            ("/metadata/ownerReferences/0/name", json!("replacement")),
            ("/status/phase", json!("Running")),
            ("/status/containerStatuses/1/state", json!({"running":{}})),
            (
                "/status/containerStatuses/1/state/terminated/exitCode",
                json!(1),
            ),
            (
                "/status/initContainerStatuses/0/state",
                json!({"running":{}}),
            ),
            (
                "/status/initContainerStatuses/0/state/terminated/exitCode",
                json!(1),
            ),
        ] {
            let mut changed = pod.clone();
            *changed.pointer_mut(path).unwrap() = value;
            assert!(
                verify_stopped_build(&build, &e, &[serde_json::from_value(changed).unwrap()])
                    .is_err(),
                "accepted {path}"
            );
        }
        let mut unrecorded = pod.clone();
        unrecorded["metadata"]["name"] = json!("unexpected");
        unrecorded["metadata"]["uid"] = json!("unexpected");
        assert!(
            verify_stopped_build(&build, &e, &[serde_json::from_value(unrecorded).unwrap()])
                .is_err()
        );
    }
}
