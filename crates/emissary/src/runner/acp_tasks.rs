//! [INPUT]: 依赖已协商设备会话、短期授权与本机适配器目录。
//! [OUTPUT]: 执行单槽 ACP 诊断、预检、试跑与受管维护，按单调期限取消并重放回执。
//! [POS]: Runner 的 ACP 工单租约和进程回收边界。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{acp_health::Health, command_gate::Gate};
use crate::{
    acp::{self, AcpFailure},
    config::Config,
    operations::ServerClock,
    protocol as pb,
};
use artifactory_emissary_protocol::{
    acp::{
        DiagnosticResult, DiagnosticState, INPUT_BYTES, MAX_TASK_MS, PREFLIGHT_EVIDENCE_ID,
        StartTask, TaskGrant, TaskUpdate,
    },
    commands::AcpCommand,
    maintenance,
    operations::ProbeReport,
    source_trial::{SOURCE_TRIAL_EVIDENCE_ID, SourceTrialObservation},
};
use std::{
    collections::{BTreeMap, HashMap},
    time::{Duration, Instant},
};
use tokio::{
    sync::{mpsc, watch},
    task::JoinHandle,
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

const MAX_LEASE_MS: i64 = 15_000;
const MAX_SESSION_TASKS: usize = 1024;
const REPLAY: Duration = Duration::from_secs(2);
const KEEP_RECEIPT: Duration = Duration::from_secs(120);

type Outcome = Result<(DiagnosticResult, Observation), AcpFailure>;

enum Observation {
    Diagnostic,
    Preflight(BTreeMap<String, ProbeReport>),
    SourceTrial(SourceTrialObservation),
    Maintenance(maintenance::Receipt),
}

#[derive(Default)]
pub(super) struct Tasks {
    session: Option<Uuid>,
    active: Option<Active>,
    records: HashMap<Uuid, Receipt>,
}

struct Active {
    grant: TaskGrant,
    deadline: Instant,
    leased_until: watch::Sender<Instant>,
    model_grant: watch::Sender<TaskGrant>,
    limit: Instant,
    cancel: CancellationToken,
    cancellation: Option<&'static str>,
    job: JoinHandle<Outcome>,
}

impl Drop for Active {
    fn drop(&mut self) {
        self.cancel.cancel();
    }
}

struct Receipt {
    binding: Option<Binding>,
    update: TaskUpdate,
    unsent_running: Option<TaskUpdate>,
    next_send: Option<Instant>,
    keep_until: Option<Instant>,
}

#[derive(PartialEq, Eq)]
struct Binding {
    adapter_id: String,
    source_digest: String,
    input_digest: String,
}

impl Tasks {
    pub(super) fn set_session(&mut self, session: Option<Uuid>) {
        if self.session != session {
            self.cancel("disconnect");
            self.records.clear();
            self.session = session;
        }
    }

    pub(super) fn command(
        &mut self,
        command: AcpCommand,
        gate: &Gate,
        identity: (Uuid, Uuid),
        cfg: &Config,
        health: &mut Health,
        draining: bool,
    ) {
        let (node, startup) = identity;
        let grant = command.grant();
        if !gate.acp_diagnostics
            || self.session != Some(grant.control_session)
            || grant.node_id != node
            || grant.startup_id != startup
        {
            return;
        }
        let now = Instant::now();
        let task_id = grant.task_id;
        let deadline = gate
            .server_time_ms
            .zip(gate.started)
            .zip(gate.received)
            .and_then(|((server_ms, started), received)| {
                ServerClock::new(server_ms, started, received).ok()
            })
            .and_then(|clock| clock.upper_bound_ms())
            .and_then(|server_now| lease_deadline(grant.expires_at_ms, server_now, now));

        match command {
            AcpCommand::Start(start) => {
                let Some(binding) = validate_start(&start) else {
                    return;
                };
                if let Some(record) = self.records.get_mut(&task_id) {
                    if same_grant(&record.update.grant, &start.grant)
                        && record
                            .binding
                            .as_ref()
                            .is_none_or(|previous| *previous == binding)
                    {
                        record.next_send = Some(now);
                        if !draining {
                            self.renew(start.grant, deadline, now);
                        }
                    }
                    return;
                }
                if self.records.len() >= MAX_SESSION_TASKS {
                    return;
                }
                let Some(deadline) = deadline else {
                    return;
                };
                let adapter = cfg.acp.adapters.get(&binding.adapter_id);
                let reason = if draining {
                    Some("node_draining")
                } else if self.active.is_some() || health.is_busy() {
                    Some("node_busy")
                } else if adapter.is_none()
                    || !health.can_start_task(
                        &binding.adapter_id,
                        now,
                        start.preflight.is_some()
                            || start.source_trial.is_some()
                            || start.maintenance.is_some(),
                    )
                {
                    Some("adapter_unavailable")
                } else {
                    None
                };
                let update = TaskUpdate {
                    grant: start.grant.clone(),
                    sequence: 1,
                    state: if reason.is_some() {
                        DiagnosticState::Unavailable
                    } else {
                        DiagnosticState::Running
                    },
                    reason: reason.map(str::to_owned),
                    result: None,
                    cleaned_up: reason.is_some(),
                    preflight_observation: None,
                    source_trial_observation: None,
                    maintenance_observation: None,
                };
                self.records.insert(
                    task_id,
                    Receipt {
                        binding: Some(binding),
                        unsent_running: (update.state == DiagnosticState::Running)
                            .then(|| update.clone()),
                        update,
                        next_send: Some(now),
                        keep_until: reason.map(|_| now + KEEP_RECEIPT),
                    },
                );
                if let (None, Some(adapter)) = (reason, adapter) {
                    let mut adapter = adapter.clone();
                    let task_config = cfg.clone();
                    let cancel = CancellationToken::new();
                    let process_cancel = cancel.clone();
                    let (leased_until, lease) = watch::channel(deadline);
                    let grant = start.grant.clone();
                    let (model_grant, model_lease) = watch::channel(grant.clone());
                    if adapter.bundled_pi.is_some() {
                        adapter.model_scope = Some(acp::pi_model::Scope {
                            cfg: task_config.clone(),
                            startup,
                            session: grant.control_session,
                            grant: Some(model_lease),
                        });
                    }
                    let job = tokio::spawn(async move {
                        let diagnostic = async {
                            if let Some(preflight) = &start.preflight {
                                return acp::preflight(
                                    &task_config,
                                    &adapter,
                                    &start.input,
                                    preflight,
                                    process_cancel.clone(),
                                )
                                .await
                                .map(|(result, reports)| {
                                    (result, Observation::Preflight(reports))
                                });
                            }
                            if let Some(trial) = &start.source_trial {
                                if trial.artifact.is_some() {
                                    return acp::verify_candidate(
                                        &task_config,
                                        &adapter,
                                        start.as_ref().clone(),
                                        process_cancel.clone(),
                                    )
                                    .await
                                    .map(
                                        |(result, receipt)| {
                                            (result, Observation::SourceTrial(receipt))
                                        },
                                    );
                                }
                                let material = crate::source::acquire_trial_material(
                                    &task_config,
                                    &start,
                                    &process_cancel,
                                )
                                .await
                                .map_err(|_| AcpFailure::InvalidResult)?;
                                let material = serde_json::from_str(&material.material_json)
                                    .map_err(|_| AcpFailure::InvalidResult)?;
                                return acp::source_trial(
                                    &task_config,
                                    &adapter,
                                    &start.input,
                                    trial,
                                    material,
                                    &start.source_digest,
                                    process_cancel.clone(),
                                )
                                .await
                                .map(|(result, receipt)| {
                                    (result, Observation::SourceTrial(receipt))
                                });
                            }
                            if let Some(action) = &start.maintenance {
                                return acp::recover_node(
                                    &task_config,
                                    &adapter,
                                    &start.input,
                                    task_id,
                                    action,
                                    process_cancel.clone(),
                                )
                                .await
                                .map(|(result, receipt)| {
                                    (result, Observation::Maintenance(receipt))
                                });
                            }
                            acp::diagnose(
                                &task_config.root,
                                &adapter,
                                &start.input,
                                process_cancel.clone(),
                            )
                            .await
                            .map(|result| (result, Observation::Diagnostic))
                        };
                        tokio::pin!(diagnostic);
                        tokio::select! {
                            biased;
                            _ = wait_for_expiry(lease) => {
                                process_cancel.cancel();
                                match diagnostic.await {
                                    Err(AcpFailure::Cleanup) => Err(AcpFailure::Cleanup),
                                    _ => Err(AcpFailure::TimedOut),
                                }
                            }
                            result = &mut diagnostic => result,
                        }
                    });
                    self.active = Some(Active {
                        grant,
                        deadline,
                        leased_until,
                        model_grant,
                        limit: now + Duration::from_millis(MAX_TASK_MS as u64),
                        cancel,
                        cancellation: None,
                        job,
                    });
                    health.set_busy(true);
                }
            }
            AcpCommand::Renew(grant) => {
                if let Some(receipt) = self.records.get_mut(&task_id)
                    && same_grant(&receipt.update.grant, &grant)
                    && receipt.update.state != DiagnosticState::Running
                {
                    receipt.next_send = Some(now);
                }
                if !draining {
                    self.renew(grant, deadline, now);
                }
            }
            AcpCommand::Cancel(grant) => {
                if self
                    .active
                    .as_ref()
                    .is_some_and(|active| same_grant(&active.grant, &grant))
                {
                    self.cancel("canceled");
                } else if let Some(receipt) = self.records.get_mut(&task_id) {
                    if same_grant(&receipt.update.grant, &grant) {
                        receipt.next_send = Some(now);
                    }
                } else if self.records.len() < MAX_SESSION_TASKS {
                    // 过期的开始授权仍可在当前会话确认未启动。
                    self.records.insert(
                        task_id,
                        Receipt {
                            binding: None,
                            update: TaskUpdate {
                                grant,
                                sequence: 1,
                                state: DiagnosticState::Canceled,
                                reason: Some("canceled".into()),
                                result: None,
                                cleaned_up: true,
                                preflight_observation: None,
                                source_trial_observation: None,
                                maintenance_observation: None,
                            },
                            unsent_running: None,
                            next_send: Some(now),
                            keep_until: Some(now + KEEP_RECEIPT),
                        },
                    );
                }
            }
        }
    }

    fn renew(&mut self, grant: TaskGrant, deadline: Option<Instant>, now: Instant) {
        if let Some(active) = &mut self.active
            && same_grant(&active.grant, &grant)
            && active.cancellation.is_none()
            && now < active.deadline
            && grant.expires_at_ms > active.grant.expires_at_ms
            && let Some(deadline) = deadline
        {
            active.model_grant.send_replace(grant.clone());
            active.grant = grant;
            active.deadline = deadline.min(active.limit);
            active.leased_until.send_replace(active.deadline);
        }
    }

    pub(super) fn cancel(&mut self, reason: &'static str) {
        if let Some(active) = &mut self.active {
            active.cancellation.get_or_insert(reason);
            active.cancel.cancel();
        }
    }

    pub(super) async fn tick(&mut self, now: Instant, health: &mut Health) {
        self.records
            .retain(|_, record| record.keep_until.is_none_or(|until| now < until));
        if self
            .active
            .as_ref()
            .is_some_and(|active| now >= active.deadline)
        {
            self.cancel("timed_out");
        }
        if self
            .active
            .as_ref()
            .is_some_and(|active| active.job.is_finished())
        {
            self.finish(health, now).await;
        }
    }

    pub(super) async fn finish(&mut self, health: &mut Health, now: Instant) {
        let Some(mut active) = self.active.take() else {
            return;
        };
        let outcome = (&mut active.job).await.unwrap_or(Err(AcpFailure::Cleanup));
        let cleaned_up = !matches!(outcome, Err(AcpFailure::Cleanup));
        if !cleaned_up {
            health.block_cleanup();
        }
        health.set_busy(false);
        let Some(record) = self
            .records
            .get_mut(&active.grant.task_id)
            .filter(|record| same_grant(&record.update.grant, &active.grant))
        else {
            return;
        };
        let (state, reason, outcome) = match (cleaned_up, active.cancellation, outcome) {
            (false, _, _) => (
                DiagnosticState::Unavailable,
                Some(AcpFailure::Cleanup.reason()),
                None,
            ),
            (true, Some("timed_out"), _) | (true, None, Err(AcpFailure::TimedOut)) => {
                (DiagnosticState::TimedOut, Some("timed_out"), None)
            }
            (true, Some(reason), _) => (DiagnosticState::Canceled, Some(reason), None),
            (true, None, Ok(result)) => (DiagnosticState::Succeeded, None, Some(result)),
            (true, None, Err(error)) => (DiagnosticState::Unavailable, Some(error.reason()), None),
        };
        record.update = TaskUpdate {
            grant: active.grant.clone(),
            sequence: 2,
            state,
            reason: reason.map(str::to_owned),
            result: None,
            cleaned_up,
            preflight_observation: None,
            source_trial_observation: None,
            maintenance_observation: None,
        };
        if let Some((result, observation)) = outcome {
            record.update.result = Some(result);
            match observation {
                Observation::Diagnostic => (),
                Observation::Preflight(receipt) => {
                    record.update.preflight_observation = Some(receipt)
                }
                Observation::SourceTrial(receipt) => {
                    record.update.source_trial_observation = Some(receipt)
                }
                Observation::Maintenance(receipt) => {
                    record.update.maintenance_observation = Some(receipt)
                }
            }
        }
        record.next_send = Some(now);
        record.keep_until = Some(now + KEEP_RECEIPT);
    }

    pub(super) fn flush(&mut self, tx: &mpsc::Sender<pb::EmissaryEvent>, node: &str, now: Instant) {
        for record in self.records.values_mut() {
            if record.next_send.is_none_or(|due| now < due) {
                continue;
            }
            let update = record.unsent_running.as_ref().unwrap_or(&record.update);
            let event = pb::EmissaryEvent {
                emissary_id: node.into(),
                kind: "acp_update".into(),
                command_id: update.grant.task_id.to_string(),
                protocol_major: 1,
                sequence: update.sequence,
                payload_json: serde_json::to_string(update).expect("typed ACP receipt"),
                ..Default::default()
            };
            if tx.try_send(event).is_err() {
                break;
            }
            record.next_send = match (update.sequence, record.update.sequence) {
                (1, 2) => Some(now),
                _ if update.state == DiagnosticState::Running => Some(now + REPLAY),
                _ => None,
            };
            record.unsent_running = None;
        }
    }
}

async fn wait_for_expiry(mut lease: watch::Receiver<Instant>) {
    loop {
        let deadline = *lease.borrow_and_update();
        tokio::select! {
            _ = tokio::time::sleep_until(deadline.into()) => return,
            next = lease.changed() => if next.is_err() { return; },
        }
    }
}

fn lease_deadline(expires_ms: i64, server_now_ms: i64, now: Instant) -> Option<Instant> {
    let remaining = expires_ms.checked_sub(server_now_ms)?;
    (1..=MAX_LEASE_MS)
        .contains(&remaining)
        .then(|| now + Duration::from_millis(remaining as u64))
}

fn same_grant(a: &TaskGrant, b: &TaskGrant) -> bool {
    a.task_id == b.task_id
        && a.node_id == b.node_id
        && a.startup_id == b.startup_id
        && a.control_session == b.control_session
        && a.grant_id == b.grant_id
}

fn validate_start(start: &StartTask) -> Option<Binding> {
    let encoded = serde_json::to_vec(&(
        &start.input,
        &start.preflight,
        &start.source_trial,
        &start.maintenance,
    ))
    .ok()?;
    if start.input.evidence.is_empty()
        || encoded.len() > INPUT_BYTES
        || start.source_digest.len() != 64
        || !start
            .source_digest
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit())
        || start.preflight.as_ref().is_some_and(|preflight| {
            !preflight.valid()
                || start
                    .input
                    .evidence
                    .iter()
                    .any(|item| item.id == PREFLIGHT_EVIDENCE_ID)
        })
        || [
            start.preflight.is_some(),
            start.source_trial.is_some(),
            start.maintenance.is_some(),
        ]
        .into_iter()
        .filter(|present| *present)
        .count()
            > 1
        || start.source_trial.as_ref().is_some_and(|trial| {
            !trial.valid()
                || start
                    .input
                    .evidence
                    .iter()
                    .any(|item| item.id == SOURCE_TRIAL_EVIDENCE_ID)
        })
        || start.maintenance.as_ref().is_some_and(|action| {
            let project = match action {
                maintenance::Action::ReclaimCache { .. } => Uuid::nil(),
                maintenance::Action::PrepareDependency { project_id, .. } => *project_id,
            };
            !action.valid_for(project)
                || start
                    .input
                    .evidence
                    .iter()
                    .any(|item| item.id == maintenance::EVIDENCE_ID)
        })
        || start.computed_input_digest().ok()? != start.input_digest
    {
        return None;
    }
    Some(Binding {
        adapter_id: start.adapter_id.clone(),
        source_digest: start.source_digest.clone(),
        input_digest: start.input_digest.clone(),
    })
}

#[cfg(test)]
#[path = "acp_task_tests.rs"]
mod tests;
