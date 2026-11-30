//! [INPUT]: 依赖授权后的镜像执行与部署命名空间内的 ImageBuild。
//! [OUTPUT]: 提供白名单实例状态，区分缺失、未绑定与查询故障。
//! [POS]: 租户镜像构建器的只读 Kubernetes 观察边界。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::dispatch::{current_observation, image_build_api, image_build_name};
use crate::store::images::ImageBuilderExecution;
use futures::{StreamExt, stream};
use kube::{Api, Client, api::DynamicObject};
use serde::Serialize;
use std::time::Duration;
use tokio::time::{Instant, timeout_at};

#[derive(Serialize)]
pub(crate) struct ImageBuilder {
    #[serde(flatten)]
    execution: ImageBuilderExecution,
    instance: Instance,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
enum Instance {
    Disabled,
    Pending,
    Unavailable,
    Missing,
    Unverified,
    Present {
        name: String,
        namespace: String,
        phase: Option<Phase>,
    },
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Phase {
    Building,
    Publishing,
    CleanupPending,
    Succeeded,
    Failed,
    Canceled,
}

pub(crate) async fn observe(executions: Vec<ImageBuilderExecution>) -> (bool, Vec<ImageBuilder>) {
    let namespace = super::configured_namespace();
    let deadline = Instant::now() + Duration::from_secs(5);
    let api = if let Some(namespace) = &namespace
        && executions.iter().any(|row| row.image_build_uid.is_some())
    {
        timeout_at(deadline, Client::try_default())
            .await
            .ok()
            .and_then(|result| result.ok())
            .map(|client| image_build_api(&client, namespace))
    } else {
        None
    };
    let namespace_ref = namespace.as_deref();
    let api_ref = api.as_ref();
    let items = stream::iter(executions)
        .map(|execution| async move {
            let instance = match (namespace_ref, execution.image_build_uid.as_deref(), api_ref) {
                (None, _, _) => Instance::Disabled,
                (_, None, _) => Instance::Pending,
                (Some(namespace), Some(uid), Some(api)) => {
                    observe_one(api, deadline, namespace, uid, &execution).await
                }
                _ => Instance::Unavailable,
            };
            ImageBuilder {
                execution,
                instance,
            }
        })
        .buffered(5)
        .collect()
        .await;
    (namespace.is_some(), items)
}

async fn observe_one(
    api: &Api<DynamicObject>,
    deadline: Instant,
    namespace: &str,
    uid: &str,
    execution: &ImageBuilderExecution,
) -> Instance {
    let name = image_build_name(execution.id);
    let request_deadline = deadline.min(Instant::now() + Duration::from_secs(2));
    match timeout_at(request_deadline, api.get(&name)).await {
        Ok(Ok(build)) => verified_instance(build, name, namespace, uid, execution),
        // 只有对象级 404 证明实例缺失。CRD 缺失也会返回 404。
        Ok(Err(kube::Error::Api(status)))
            if status.code == 404
                && status
                    .details
                    .as_ref()
                    .is_some_and(|details| details.name == name) =>
        {
            Instance::Missing
        }
        _ => Instance::Unavailable,
    }
}

fn verified_instance(
    build: DynamicObject,
    name: String,
    namespace: &str,
    uid: &str,
    execution: &ImageBuilderExecution,
) -> Instance {
    let spec = &build.data["spec"];
    if build.metadata.uid.as_deref() != Some(uid)
        || build.metadata.name.as_deref() != Some(name.as_str())
        || build.metadata.namespace.as_deref() != Some(namespace)
        || spec["executionId"] != execution.id.to_string()
        || spec["tenantId"] != execution.tenant_id.to_string()
        || spec["projectId"] != execution.project_id.to_string()
    {
        return Instance::Unverified;
    }
    let status = &build.data["status"];
    let cleanup_pending = status["message"]
        .as_str()
        .is_some_and(|message| message.starts_with("CleanupPending:"));
    let phase = if current_observation(&build) {
        match status["phase"].as_str() {
            Some("Building") => Some(Phase::Building),
            Some("Publishing") => Some(Phase::Publishing),
            Some("Succeeded" | "Failed" | "Canceled") if cleanup_pending => {
                Some(Phase::CleanupPending)
            }
            Some("Succeeded") => Some(Phase::Succeeded),
            Some("Failed") => Some(Phase::Failed),
            Some("Canceled") => Some(Phase::Canceled),
            _ => None,
        }
    } else {
        None
    };
    Instance::Present {
        name,
        namespace: namespace.into(),
        phase,
    }
}

#[cfg(test)]
mod tests {
    use super::{Instance, Phase, image_build_name, verified_instance};
    use crate::store::images::ImageBuilderExecution;
    use kube::api::DynamicObject;
    use serde_json::{Value, json};
    use uuid::Uuid;

    #[test]
    fn image_builder_phase_requires_a_bound_identity_and_current_generation() {
        let execution: ImageBuilderExecution = serde_json::from_value(json!({
            "id": Uuid::new_v4(), "tenant_id": Uuid::new_v4(), "project_id": Uuid::new_v4(),
            "image_build_uid": "bound-uid", "image_name": "api", "project_name": "api", "project_slug": "api",
            "release_id": Uuid::new_v4(), "build_number": 7, "operation": "build",
            "pool": "default", "platforms": ["linux/amd64"], "status": "running",
            "created_at": "2026-11-30T00:00:00Z"
        }))
        .unwrap();
        let name = image_build_name(execution.id);
        let object = json!({
            "apiVersion": "images.artifactory.dev/v1alpha1", "kind": "ImageBuild",
            "metadata": {"name": name, "namespace": "images", "uid": "bound-uid", "generation": 2},
            "spec": {"executionId": execution.id, "tenantId": execution.tenant_id,
                     "projectId": execution.project_id, "taskSecret": "private-task"},
            "status": {"phase": "Failed", "observedGeneration": 2,
                       "message": "CleanupPending: waiting for Pod deletion\nprivate-message"}
        });
        let observe = |value| {
            let build: DynamicObject = serde_json::from_value(value).unwrap();
            verified_instance(build, name.clone(), "images", "bound-uid", &execution)
        };
        let instance = observe(object.clone());
        assert_eq!(
            instance,
            Instance::Present {
                name: name.clone(),
                namespace: "images".into(),
                phase: Some(Phase::CleanupPending),
            }
        );
        assert_eq!(
            serde_json::to_value(instance).unwrap(),
            json!({"state":"present", "name":name, "namespace":"images", "phase":"cleanup_pending"})
        );
        for field in [
            "/metadata/uid",
            "/metadata/namespace",
            "/spec/executionId",
            "/spec/tenantId",
            "/spec/projectId",
        ] {
            let mut changed = object.clone();
            *changed.pointer_mut(field).unwrap() = json!(Uuid::new_v4());
            assert_eq!(observe(changed), Instance::Unverified, "{field}");
        }
        for (field, value) in [
            ("/status/observedGeneration", json!(1)),
            ("/status/phase", json!("unknown")),
            ("/status", Value::Null),
        ] {
            let mut missing = object.clone();
            *missing.pointer_mut(field).unwrap() = value;
            assert_eq!(
                observe(missing),
                Instance::Present {
                    name: name.clone(),
                    namespace: "images".into(),
                    phase: None,
                },
                "{field}"
            );
        }
    }
}
