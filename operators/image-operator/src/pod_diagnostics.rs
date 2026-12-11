//! [INPUT]: 依赖 ImageBuild 的 Pod UID 台账、已观测的 Pod 和同命名空间的事件。
//! [OUTPUT]: 投影有界容器状态与事件原因，合并到持久诊断记录。
//! [POS]: 隔离诊断读取与停机判断。观察故障保留已归档证据。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::{
    api::{
        ImageBuild, MAX_POD_DIAGNOSTIC_EVENTS, OwnedPod, PodContainerDiagnostic, PodDiagnostic,
        PodDiagnostics, PodEventDiagnostic, PodOwnership,
    },
    resources,
};
use futures::future::join_all;
use k8s_openapi::{
    api::core::v1::{ContainerStatus, Event, Pod},
    apimachinery::pkg::apis::meta::v1::Time,
};
use kube::{Api, Client, ResourceExt, api::ListParams};
use std::time::Duration;

const EVENT_READ_TIMEOUT: Duration = Duration::from_secs(1);
const EVENT_READ_LIMIT: u32 = 100;

const POD_REASONS: &[&str] = &[
    "Completed",
    "DeadlineExceeded",
    "Evicted",
    "FailedScheduling",
    "NodeLost",
    "Preempted",
    "Shutdown",
    "UnexpectedAdmissionError",
];
const WAITING_REASONS: &[&str] = &[
    "CrashLoopBackOff",
    "CreateContainerConfigError",
    "CreateContainerError",
    "ErrImageNeverPull",
    "ErrImagePull",
    "ImageInspectError",
    "ImagePullBackOff",
    "InvalidImageName",
    "RunContainerError",
];
const CONTAINER_REASONS: &[&str] = &[
    "Completed",
    "ContainerCannotRun",
    "ContainerCreating",
    "ContainerStatusUnknown",
    "Error",
    "OOMKilled",
    "PodInitializing",
    "StartError",
];
const EVENT_REASONS: &[&str] = &[
    "BackOff",
    "Failed",
    "FailedAttachVolume",
    "FailedCreatePodContainer",
    "FailedMount",
    "FailedScheduling",
    "FailedToRetrieveImagePullSecret",
    "FailedCreatePodSandBox",
    "Killing",
    "Preempted",
    "Pulled",
    "Pulling",
    "Scheduled",
];

pub async fn observe(
    client: &Client,
    namespace: &str,
    build: &ImageBuild,
    ledger: &PodOwnership,
    pods: &[Pod],
    terminal: bool,
) -> PodDiagnostics {
    let previous = build
        .status
        .as_ref()
        .and_then(|status| status.pod_diagnostics.as_ref());
    let api = Api::namespaced(client.clone(), namespace);
    let records = join_all(
        ledger
            .pods
            .iter()
            .map(|record| capture(&api, namespace, build, record, pods, previous)),
    )
    .await;
    PodDiagnostics {
        complete: terminal && ledger.creating.is_none() && records.iter().all(|pod| pod.complete),
        pods: records,
    }
}

async fn capture(
    api: &Api<Event>,
    namespace: &str,
    build: &ImageBuild,
    record: &OwnedPod,
    pods: &[Pod],
    previous: Option<&PodDiagnostics>,
) -> PodDiagnostic {
    let mut archived = previous
        .and_then(|archive| {
            archive.pods.iter().find(|p| {
                p.uid == record.uid && p.name == record.name && p.platform == record.platform
            })
        })
        .cloned()
        .unwrap_or_else(|| PodDiagnostic {
            uid: record.uid.clone(),
            name: record.name.clone(),
            platform: record.platform.clone(),
            node_name: None,
            phase: None,
            reason: None,
            containers: vec![],
            events: vec![],
            complete: false,
        });
    let Some(pod) = pods.iter().find(|pod| {
        pod.uid().as_deref() == Some(&record.uid)
            && pod.namespace().as_deref() == Some(namespace)
            && pod.name_any() == record.name
            && resources::owned(build, pod)
    }) else {
        return archived;
    };
    if archived.complete {
        return archived;
    }

    archived.node_name = pod.spec.as_ref().and_then(|spec| spec.node_name.clone());
    if let Some(status) = &pod.status {
        archived.phase = allowed(
            status.phase.as_deref(),
            &["Pending", "Running", "Succeeded", "Failed", "Unknown"],
        );
        archived.reason = allowed(status.reason.as_deref(), POD_REASONS).or(archived.reason);
        for container in status.init_container_statuses.iter().flatten() {
            update_container(&mut archived.containers, container, true);
        }
        for container in status.container_statuses.iter().flatten() {
            update_container(&mut archived.containers, container, false);
        }
    }
    let events_available = collect_events(api, namespace, &mut archived).await;
    archived.complete = record.stopped && events_available;
    archived
}

fn allowed(value: Option<&str>, reasons: &[&str]) -> Option<String> {
    value
        .filter(|reason| reasons.contains(reason))
        .map(str::to_owned)
}

fn update_container(
    archived: &mut Vec<PodContainerDiagnostic>,
    container: &ContainerStatus,
    init: bool,
) {
    if !matches!(
        (init, container.name.as_str()),
        (true, "source") | (false, "worker" | "buildkit")
    ) {
        return;
    }
    let Some(state) = &container.state else {
        return;
    };
    let (state, raw_reason, exit_code) = if let Some(terminated) = &state.terminated {
        (
            "terminated",
            terminated.reason.as_deref(),
            Some(terminated.exit_code),
        )
    } else if let Some(waiting) = &state.waiting {
        ("waiting", waiting.reason.as_deref(), None)
    } else if state.running.is_some() {
        ("running", None, None)
    } else {
        return;
    };
    let waiting_reason = allowed(raw_reason, WAITING_REASONS);
    let reason = waiting_reason
        .clone()
        .or_else(|| allowed(raw_reason, CONTAINER_REASONS));
    let mut current = PodContainerDiagnostic {
        name: container.name.clone(),
        init,
        state: Some(state.into()),
        reason,
        waiting_reason,
        exit_code,
    };
    if let Some(previous) = archived
        .iter_mut()
        .find(|value| value.name == current.name && value.init == init)
    {
        current.waiting_reason = current
            .waiting_reason
            .or_else(|| previous.waiting_reason.clone());
        *previous = current;
    } else {
        archived.push(current);
    }
}

async fn collect_events(api: &Api<Event>, namespace: &str, archived: &mut PodDiagnostic) -> bool {
    let params = ListParams::default()
        .fields(&format!(
            "involvedObject.kind=Pod,involvedObject.uid={}",
            archived.uid
        ))
        .limit(EVENT_READ_LIMIT);
    let Ok(Ok(page)) = tokio::time::timeout(EVENT_READ_TIMEOUT, api.list(&params)).await else {
        return false;
    };
    for event in page.items {
        let object = &event.involved_object;
        if object.uid.as_deref() != Some(&archived.uid)
            || object.name.as_deref() != Some(&archived.name)
            || object.namespace.as_deref() != Some(namespace)
            || object.kind.as_deref() != Some("Pod")
        {
            continue;
        }
        let Some(reason) = allowed(event.reason.as_deref(), EVENT_REASONS) else {
            continue;
        };
        let count = event
            .series
            .as_ref()
            .and_then(|series| series.count)
            .or(event.count);
        let observed_at = event
            .series
            .and_then(|series| series.last_observed_time)
            .or(event.event_time)
            .map(|time| Time(time.0));
        let event = PodEventDiagnostic {
            reason,
            count: count.filter(|count| *count > 0),
            observed_at: event
                .last_timestamp
                .or(observed_at)
                .or(event.first_timestamp)
                .or(event.metadata.creation_timestamp),
        };
        if let Some(previous) = archived
            .events
            .iter_mut()
            .find(|previous| previous.reason == event.reason)
        {
            previous.count = previous.count.max(event.count);
            previous.observed_at = previous.observed_at.take().max(event.observed_at);
        } else if archived.events.len() < MAX_POD_DIAGNOSTIC_EVENTS {
            archived.events.push(event);
        }
    }
    page.metadata.continue_.is_none_or(|token| token.is_empty())
}
