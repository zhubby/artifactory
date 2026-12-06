//! [INPUT]: 依赖规划租约、失败尝试证据、节点授权与当前设备连接。
//! [OUTPUT]: 提交、派发、查询并接收有界 ACP 工单及实测回执。
//! [POS]: 控制平面的原生节点 ACP 委派服务。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::{
    crypto,
    protocol::Command,
    state::AppState,
    store::acp::{Admission, Candidate, Task, TaskKind, unavailable},
};
use anyhow::{Context, Result, ensure};
use artifactory_emissary_protocol::acp::{
    DiagnosticInput, DiagnosticKind, DiagnosticState, Evidence, FINALIZE_RESERVE_MS, INPUT_BYTES,
    MAX_TASK_MS, PREFLIGHT_EVIDENCE_ID, PreflightInput, StartDiagnostic, StartReply, StartTask,
    TaskUpdate,
};
use artifactory_emissary_protocol::{
    maintenance,
    source_trial::{SOURCE_TRIAL_EVIDENCE_ID, SourceTrialInput},
};
use artifactory_planning_protocol::PlanningGrant;
use futures::{StreamExt, stream};
use serde_json::{Value, json};
use std::time::Duration;
use uuid::Uuid;

const NODE_LEASE_MS: i64 = 15_000;
const COORDINATOR_TIMEOUT: Duration = Duration::from_secs(2);
const EVIDENCE_TIMEOUT: Duration = Duration::from_secs(4);

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

async fn current_grant(grant: &PlanningGrant) -> Result<Option<i64>> {
    let control = crate::planning_bridge::coordinator()?;
    let current: Value = tokio::time::timeout(
        COORDINATOR_TIMEOUT,
        control.post("/v1/get", &json!({"run_id":grant.run_id})),
    )
    .await??;
    let life = &current["lifecycle"];
    if current["status"] != "running"
        || current["execution"]["uid"] != grant.execution_uid
        || life["owner"] != grant.execution_uid
        || life["generation"] != grant.generation
        || life["deadline_ms"] != grant.deadline_ms
        || life["pending"] != false
        || life["canceled"] != false
    {
        return Ok(None);
    }
    Ok(life["lease_until_ms"]
        .as_i64()
        .filter(|expires| (*expires).min(grant.deadline_ms) > now_ms()))
}

fn validate_excerpts(request: &StartDiagnostic, excerpts: &[Evidence]) -> Result<()> {
    ensure!(
        request.source_ranges.len() <= 4 && request.source_ranges.len() == excerpts.len(),
        "invalid diagnostic source ranges"
    );
    for (index, (range, excerpt)) in request.source_ranges.iter().zip(excerpts).enumerate() {
        let header = format!("{}:{}-{}\n", range.path, range.first_line, range.last_line);
        let lines = range.last_line.checked_sub(range.first_line);
        ensure!(
            !range.path.contains(['\\', '\0', '\n', '\r'])
                && !range
                    .path
                    .split('/')
                    .any(|part| matches!(part, "" | "." | ".." | ".git"))
                && range.first_line > 0
                && lines.is_some_and(|len| len < 40)
                && excerpt.id == format!("source-{}", index + 1)
                && excerpt.text.strip_prefix(&header).is_some_and(|body| {
                    lines.is_some_and(|len| body.lines().count() == len as usize + 1)
                }),
            "invalid diagnostic source excerpt"
        );
    }
    ensure!(
        serde_json::to_vec(excerpts)?.len() <= INPUT_BYTES,
        "diagnostic source excerpts exceed limit"
    );
    Ok(())
}

// 原生执行已屏蔽已知凭据。出站时额外省略常见秘密声明和认证行。
fn redact(value: &str) -> String {
    const SENSITIVE: &[&str] = &[
        "password",
        "passwd",
        "secret",
        "api_key",
        "api-key",
        "apikey",
        "access_token",
        "auth_token",
        "private_key",
        "private key",
        "authorization:",
        "bearer ",
        "cookie:",
        "://",
        "token=",
        "token:",
        "token\":",
    ];
    value
        .lines()
        .map(|line| {
            let folded = line.to_ascii_lowercase();
            if SENSITIVE.iter().any(|pattern| folded.contains(pattern)) {
                "[redacted]".to_owned()
            } else {
                line.chars()
                    .filter(|c| !c.is_control() || *c == '\t')
                    .collect()
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn truncate(value: &str, bytes: usize) -> &str {
    &value[..value.floor_char_boundary(value.len().min(bytes))]
}

async fn evidence(
    state: &AppState,
    candidate: &Candidate,
    request: &StartDiagnostic,
    excerpts: &[Evidence],
) -> Result<DiagnosticInput> {
    let mut input = DiagnosticInput {
        kind: request.kind,
        evidence: vec![Evidence {
            id: "node-tools".into(),
            text: format!(
                "Node startup {}\n{}",
                candidate.startup_id,
                redact(truncate(&candidate.tools.to_string(), 3 * 1024))
            ),
        }],
    };
    let logs = state.store.acp_logs(candidate).await?;
    for (index, key) in logs.iter().enumerate() {
        let bytes = state.storage.get_log(key).await?;
        let text = String::from_utf8_lossy(&bytes);
        let text = redact(&text);
        let start = text.ceil_char_boundary(text.len().saturating_sub(1800));
        input.evidence.push(Evidence {
            id: format!("log-{}", index + 1),
            text: text[start..].into(),
        });
    }
    input
        .evidence
        .extend(excerpts.iter().map(|excerpt| Evidence {
            id: excerpt.id.clone(),
            text: truncate(&redact(&excerpt.text), 3 * 1024).into(),
        }));
    while serde_json::to_vec(&input)?.len() > INPUT_BYTES {
        input.evidence.pop();
    }
    Ok(input)
}

pub(crate) async fn start_diagnostic(
    state: &AppState,
    grant: &PlanningGrant,
    request_id: Uuid,
    request: &StartDiagnostic,
    source_digest: &str,
    excerpts: &[Evidence],
) -> Result<StartReply> {
    validate_excerpts(request, excerpts)?;
    let request_digest = crypto::hash(serde_json::to_vec(&(request, source_digest, excerpts))?);
    let deadline =
        (now_ms() + MAX_TASK_MS).min(grant.deadline_ms.saturating_sub(FINALIZE_RESERVE_MS));
    if deadline <= now_ms() {
        return Ok(unavailable("insufficient_budget"));
    }
    if !active_grant(grant).await? {
        return Ok(unavailable("planning_grant_expired"));
    }
    if let Some(reply) = state
        .store
        .acp_replay(grant, request_id, &request_digest, false)
        .await?
    {
        return Ok(reply);
    }
    let Some(candidate) = state
        .store
        .acp_candidates(grant.run_id, Some(request.attempt_id))
        .await?
        .pop()
        .filter(|candidate| candidate.source_digest == source_digest)
    else {
        return Ok(unavailable("attempt_not_eligible"));
    };
    let Some(adapter) = candidate.ready_adapter(now_ms()) else {
        return Ok(unavailable("adapter_unavailable"));
    };
    let Ok(Ok(input)) = tokio::time::timeout(
        EVIDENCE_TIMEOUT,
        evidence(state, &candidate, request, excerpts),
    )
    .await
    else {
        return Ok(unavailable("evidence_unavailable"));
    };
    if !active_grant(grant).await? {
        return Ok(unavailable("planning_grant_expired"));
    }
    let ciphertext = crypto::seal(&state.settings.master_key, &serde_json::to_vec(&input)?)?;
    state
        .store
        .admit_acp(Admission {
            kind: TaskKind::Diagnostic,
            candidate: &candidate,
            grant,
            adapter,
            request_id,
            request_digest: &request_digest,
            input_digest: &input.digest()?,
            ciphertext: &ciphertext,
            deadline,
        })
        .await
}

pub(crate) async fn start_preflight(
    state: &AppState,
    grant: &PlanningGrant,
    request_id: Uuid,
    node: Uuid,
    target: &str,
    source_digest: &str,
    preflight: PreflightInput,
) -> Result<StartReply> {
    ensure!(
        !node.is_nil() && crate::build::safe_key(target) && preflight.valid(),
        "invalid native preflight"
    );
    let deadline =
        (now_ms() + MAX_TASK_MS).min(grant.deadline_ms.saturating_sub(FINALIZE_RESERVE_MS));
    if deadline <= now_ms() {
        return Ok(unavailable("insufficient_budget"));
    }
    if !active_grant(grant).await? {
        return Ok(unavailable("planning_grant_expired"));
    }
    let request_digest = crypto::hash(serde_json::to_vec(&(
        node,
        target,
        source_digest,
        &preflight,
    ))?);
    if let Some(reply) = state
        .store
        .acp_replay(grant, request_id, &request_digest, true)
        .await?
    {
        return Ok(reply);
    }
    let Some(candidate) = state
        .store
        .acp_preflight_candidates(grant.run_id, Some(node), Some(target))
        .await?
        .pop()
        .filter(|candidate| candidate.source_digest == source_digest)
    else {
        return Ok(unavailable("preflight_not_eligible"));
    };
    let Some(adapter) = candidate.ready_adapter(now_ms()) else {
        return Ok(unavailable("adapter_unavailable"));
    };
    let input = DiagnosticInput {
        kind: DiagnosticKind::Dependencies,
        evidence: vec![Evidence {
            id: "preflight-target".into(),
            text: format!("Native target: {target}\nPinned source digest: {source_digest}"),
        }],
    };
    let input_digest = preflight.digest(&input)?;
    let ciphertext = crypto::seal(
        &state.settings.master_key,
        &serde_json::to_vec(&(&input, &preflight))?,
    )?;
    state
        .store
        .admit_acp(Admission {
            kind: TaskKind::Preflight,
            candidate: &candidate,
            grant,
            adapter,
            request_id,
            request_digest: &request_digest,
            input_digest: &input_digest,
            ciphertext: &ciphertext,
            deadline,
        })
        .await
}

pub(crate) async fn start_source_trial(
    state: &AppState,
    grant: &PlanningGrant,
    request: Uuid,
    node: Uuid,
    target: &str,
    source_digest: &str,
    trial: SourceTrialInput,
) -> Result<StartReply> {
    ensure!(trial.valid(), "invalid source trial specification");
    start_delegated(
        state,
        grant,
        request,
        node,
        target,
        Some(source_digest),
        TaskKind::Trial(&trial),
    )
    .await
}

pub(crate) async fn start_maintenance(
    state: &AppState,
    grant: &PlanningGrant,
    request: Uuid,
    node: Uuid,
    target: &str,
    action: maintenance::Action,
) -> Result<StartReply> {
    start_delegated(
        state,
        grant,
        request,
        node,
        target,
        None,
        TaskKind::Maintenance(&action),
    )
    .await
}

async fn start_delegated(
    state: &AppState,
    grant: &PlanningGrant,
    request_id: Uuid,
    node: Uuid,
    target: &str,
    source_digest: Option<&str>,
    kind: TaskKind<'_>,
) -> Result<StartReply> {
    ensure!(
        !node.is_nil() && crate::build::safe_key(target),
        "invalid delegation target"
    );
    let binding = match kind {
        TaskKind::Trial(trial) => json!({"source_trial":trial}),
        TaskKind::Maintenance(action) => json!({"maintenance":action}),
        _ => unreachable!("only typed delegated actions use this entry"),
    };
    if !active_grant(grant).await? {
        return Ok(unavailable("planning_grant_expired"));
    }
    let request_digest = crypto::hash(serde_json::to_vec(&(
        node,
        target,
        source_digest,
        &binding,
    ))?);
    if let Some(reply) = state
        .store
        .acp_replay(grant, request_id, &request_digest, true)
        .await?
    {
        return Ok(reply);
    }
    let now = now_ms();
    let planning_deadline = grant.deadline_ms.saturating_sub(FINALIZE_RESERVE_MS);
    if planning_deadline <= now {
        return Ok(unavailable("insufficient_budget"));
    }
    let Some(candidate) = state
        .store
        .delegated_candidate(grant.run_id, node, target, kind)
        .await?
        .filter(|candidate| source_digest.is_none_or(|digest| candidate.source_digest == digest))
    else {
        return Ok(unavailable("delegation_not_eligible"));
    };
    let adapter = candidate.ready_adapter(now_ms());
    if adapter.is_none() && !matches!(kind, TaskKind::Maintenance(_)) {
        return Ok(unavailable("adapter_unavailable"));
    }
    let input = DiagnosticInput {
        kind: DiagnosticKind::Dependencies,
        evidence: vec![Evidence {
            id: "native-target".into(),
            text: format!("Authorized native target: {target}"),
        }],
    };
    let bytes = serde_json::to_vec(&input)?;
    let input_digest = delegated_digest(&input, kind)?;
    let ciphertext = crypto::seal(&state.settings.master_key, &bytes)?;
    let deadline = if matches!(kind, TaskKind::Maintenance(_)) {
        now + MAX_TASK_MS
    } else {
        (now + MAX_TASK_MS).min(planning_deadline)
    };
    state
        .store
        .admit_acp(Admission {
            kind,
            candidate: &candidate,
            grant,
            request_id,
            request_digest: &request_digest,
            input_digest: &input_digest,
            ciphertext: &ciphertext,
            deadline,
            adapter: adapter.unwrap_or_default(),
        })
        .await
}

fn delegated_digest(input: &DiagnosticInput, kind: TaskKind<'_>) -> Result<String> {
    Ok(match kind {
        TaskKind::Trial(trial) => crypto::hash(serde_json::to_vec(&(input, trial))?),
        TaskKind::Maintenance(action) => crypto::hash(serde_json::to_vec(&(input, action))?),
        _ => input.digest()?,
    })
}

async fn active_grant(grant: &PlanningGrant) -> Result<bool> {
    Ok(current_grant(grant).await?.is_some() && grant.lease_until_ms > now_ms())
}

pub(crate) async fn get_diagnostic(
    state: &AppState,
    grant: &PlanningGrant,
    task_id: Uuid,
) -> Result<StartReply> {
    if !active_grant(grant).await? {
        return Ok(unavailable("planning_grant_expired"));
    }
    if let Some(reply) = state.store.acp_maintenance_status(grant, task_id).await? {
        return Ok(reply);
    }
    let Some(task) = state
        .store
        .acp_task(task_id)
        .await?
        .filter(|task| task.belongs_to(grant))
    else {
        return Ok(unavailable("diagnostic_task_unavailable"));
    };
    if task.maintenance.is_some() && !state.store.acp_maintenance_origin_eligible(&task).await? {
        return Ok(unavailable("diagnostic_task_unavailable"));
    }
    Ok(StartReply::Task(Box::new(task.status())))
}

fn task_input(state: &AppState, task: &Task) -> Result<(DiagnosticInput, Option<PreflightInput>)> {
    let encrypted = task
        .input_ciphertext
        .as_deref()
        .context("diagnostic evidence unavailable")?;
    let bytes = crypto::open(&state.settings.master_key, encrypted)?;
    if matches!(task.kind(), TaskKind::Preflight) {
        let (input, preflight): (DiagnosticInput, PreflightInput) = serde_json::from_slice(&bytes)?;
        ensure!(
            preflight.valid() && preflight.digest(&input)? == task.input_digest,
            "preflight input changed"
        );
        return Ok((input, Some(preflight)));
    }
    let input: DiagnosticInput = serde_json::from_slice(&bytes)?;
    ensure!(
        delegated_digest(&input, task.kind())? == task.input_digest,
        "diagnostic evidence digest changed"
    );
    Ok((input, None))
}

pub(crate) async fn authorize_task(state: &AppState, task: &Task) -> Result<Option<i64>> {
    // 维护工单由 Control 持有。Pi 结束选机后，继续复核冻结目标和设备授权。
    if task.maintenance.is_some() {
        return Ok(
            (task.deadline_ms > now_ms() && state.store.acp_task_eligible(task).await?)
                .then_some(task.deadline_ms),
        );
    }
    let current: Value = tokio::time::timeout(
        COORDINATOR_TIMEOUT,
        crate::planning_bridge::coordinator()?.post("/v1/get", &json!({"run_id":task.run_id})),
    )
    .await??;
    let life = &current["lifecycle"];
    if current["status"] != "running"
        || current["execution"]["uid"] != task.execution_uid
        || life["owner"] != task.execution_uid
        || life["generation"] != task.generation
        || life["pending"] != false
        || life["canceled"] != false
    {
        return Ok(None);
    }
    let Some(lease_until) = life["lease_until_ms"]
        .as_i64()
        .map(|until| until.min(task.deadline_ms))
        .filter(|until| *until > now_ms())
    else {
        return Ok(None);
    };
    Ok(state
        .store
        .acp_task_eligible(task)
        .await?
        .then_some(lease_until))
}

fn command(task: &Task, kind: &str, payload_json: String) -> Command {
    Command {
        command_id: task.id.to_string(),
        kind: kind.into(),
        signing_session_id: task.control_session.to_string(),
        payload_json,
        ..Default::default()
    }
}

async fn deliver_task(state: &AppState, task: Task) -> Result<()> {
    let connection = state.connections.read().await.get(&task.node_id).cloned();
    let Some(connection) =
        connection.filter(|connection| connection.session == task.control_session)
    else {
        return Ok(());
    };
    let authorized = if task.terminal() {
        None
    } else {
        authorize_task(state, &task).await?
    };
    let Some(until) = authorized else {
        if !task.terminal()
            && !state
                .store
                .expire_acp(&task, "authorization_revoked")
                .await?
        {
            return Ok(());
        }
        if task.expires_at_ms != 0 {
            let grant = task.grant(task.expires_at_ms);
            let _ = connection.sender.try_send(Ok(command(
                &task,
                "acp_cancel",
                serde_json::to_string(&grant)?,
            )));
        }
        return Ok(());
    };
    let expires = until.min(now_ms() + NODE_LEASE_MS);
    if state.coordination.is_draining()
        || expires <= now_ms()
        || !state
            .store
            .extend_acp(&task, state.coordination.id(), expires)
            .await?
    {
        return Ok(());
    }
    let grant = task.grant(expires);
    let message = if task.state == DiagnosticState::Queued {
        let (input, preflight) = task_input(state, &task)?;
        let payload = StartTask {
            grant,
            adapter_id: task.adapter_id.clone(),
            source_digest: task.source_digest.clone(),
            input_digest: task.input_digest.clone(),
            input,
            preflight,
            source_trial: task.source_trial.clone(),
            maintenance: task.maintenance.clone(),
        };
        command(&task, "acp_start", serde_json::to_string(&payload)?)
    } else {
        command(&task, "acp_renew", serde_json::to_string(&grant)?)
    };
    let _ = connection.sender.try_send(Ok(message));
    Ok(())
}

pub(crate) async fn deliver(state: &AppState) -> Result<()> {
    state.store.reap_acp(now_ms()).await?;
    let tasks = state
        .store
        .pending_acp(
            state.coordination.id(),
            state.settings.control.scheduler_batch.clamp(1, 100),
        )
        .await?;
    stream::iter(tasks)
        .for_each_concurrent(8, |task| async move {
            let id = task.id;
            if let Err(error) = deliver_task(state, task).await {
                tracing::debug!(task=%id,%error,"ACP diagnostic delivery deferred");
            }
        })
        .await;
    Ok(())
}

pub(crate) async fn accept_update(
    state: &AppState,
    node: Uuid,
    session: Uuid,
    event: &crate::protocol::EmissaryEvent,
) -> Result<()> {
    ensure!(
        event.protocol_major == 1 && event.payload_json.len() <= 16 * 1024,
        "invalid diagnostic update"
    );
    let mut update: TaskUpdate = serde_json::from_str(&event.payload_json)?;
    ensure!(
        event.command_id == update.grant.task_id.to_string()
            && event.sequence == update.sequence
            && update.grant.node_id == node
            && update.grant.control_session == session
            && matches!(
                (update.sequence, update.state, update.cleaned_up),
                (1, DiagnosticState::Running, false)
                    | (
                        1,
                        DiagnosticState::Canceled | DiagnosticState::Unavailable,
                        true
                    )
                    | (2, DiagnosticState::Succeeded, true)
                    | (
                        2,
                        DiagnosticState::TimedOut
                            | DiagnosticState::Unavailable
                            | DiagnosticState::Canceled,
                        _
                    )
            ),
        "diagnostic update binding changed"
    );
    let Some(task) = state.store.acp_task(update.grant.task_id).await? else {
        return Ok(());
    };
    if task.grant(update.grant.expires_at_ms) != update.grant {
        return Ok(());
    }
    let authorized_until = if !task.terminal() && task.expires_at_ms > now_ms() {
        authorize_task(state, &task).await?
    } else {
        None
    };
    if authorized_until.is_some() && update.state == DiagnosticState::Succeeded {
        let (mut input, preflight) = task_input(state, &task)?;
        let evidence_id = match (&task.source_trial, &task.maintenance) {
            (Some(trial), None) => {
                ensure!(
                    update
                        .source_trial_observation
                        .as_ref()
                        .is_some_and(|receipt| trial.verifies(&task.source_digest, receipt))
                        && update.maintenance_observation.is_none(),
                    "invalid source trial observation"
                );
                Some(SOURCE_TRIAL_EVIDENCE_ID)
            }
            (None, Some(action)) => {
                ensure!(
                    update
                        .maintenance_observation
                        .as_ref()
                        .is_some_and(|receipt| receipt.verifies(action))
                        && update.source_trial_observation.is_none(),
                    "invalid maintenance observation"
                );
                Some(maintenance::EVIDENCE_ID)
            }
            _ => {
                ensure!(
                    update.source_trial_observation.is_none()
                        && update.maintenance_observation.is_none(),
                    "unexpected native observation"
                );
                None
            }
        };
        if let Some(id) = evidence_id {
            ensure!(
                update.result.as_ref().is_some_and(|result| result
                    .evidence_ids
                    .iter()
                    .any(|reference| reference == id)),
                "missing native observation reference"
            );
            input.evidence.push(Evidence {
                id: id.into(),
                text: String::new(),
            });
        }
        if let Some(preflight) = preflight {
            ensure!(
                update
                    .preflight_observation
                    .as_ref()
                    .is_some_and(|reports| preflight.valid_observation(reports)),
                "invalid native preflight observation"
            );
            ensure!(
                update.result.as_ref().is_some_and(|result| {
                    result
                        .evidence_ids
                        .iter()
                        .any(|id| id == PREFLIGHT_EVIDENCE_ID)
                }),
                "missing native preflight evidence reference"
            );
            input.evidence.push(Evidence {
                id: PREFLIGHT_EVIDENCE_ID.into(),
                text: String::new(),
            });
        } else {
            ensure!(
                update.preflight_observation.is_none(),
                "unexpected preflight observation"
            );
        }
        ensure!(
            update
                .result
                .as_ref()
                .is_some_and(|result| result.valid_for(&input.evidence)),
            "diagnostic result evidence is invalid"
        );
    }
    if let Some(result) = &mut update.result {
        result.summary = redact(&result.summary);
        for recommendation in &mut result.recommendations {
            *recommendation = redact(recommendation);
        }
    }
    if update.state != DiagnosticState::Succeeded {
        update.result = None;
        update.preflight_observation = None;
        update.source_trial_observation = None;
        update.maintenance_observation = None;
    }
    if update.reason.as_ref().is_some_and(|reason| {
        reason.len() > 64
            || !reason
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte == b'_')
    }) {
        update.reason = Some("invalid_result".into());
    }
    state
        .store
        .commit_acp_update(&update, authorized_until)
        .await
}
