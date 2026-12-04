//! [INPUT]: 依赖已协商设备会话、短期授权与本机适配器目录。
//! [OUTPUT]: 执行单槽诊断，按单调期限取消并重放当前会话回执。
//! [POS]: Runner 的诊断工单租约和进程回收边界。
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
        DiagnosticResult, DiagnosticState, INPUT_BYTES, MAX_TASK_MS, StartTask, TaskGrant,
        TaskUpdate,
    },
    commands::AcpCommand,
};
use std::{
    collections::HashMap,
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

type Outcome = Result<DiagnosticResult, AcpFailure>;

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
                } else if adapter.is_none() || !health.can_start(&binding.adapter_id, now) {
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
                    let adapter = adapter.clone();
                    let root = cfg.root.clone();
                    let cancel = CancellationToken::new();
                    let process_cancel = cancel.clone();
                    let (leased_until, lease) = watch::channel(deadline);
                    let job = tokio::spawn(async move {
                        let diagnostic =
                            acp::diagnose(&root, &adapter, &start.input, process_cancel.clone());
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
                        grant: start.grant,
                        deadline,
                        leased_until,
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
        let (state, reason, result) = match (cleaned_up, active.cancellation, outcome) {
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
            result,
            cleaned_up,
        };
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
    let encoded = serde_json::to_vec(&start.input).ok()?;
    if start.input.evidence.is_empty()
        || encoded.len() > INPUT_BYTES
        || start.source_digest.len() != 64
        || !start
            .source_digest
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit())
        || start.input.digest().ok()? != start.input_digest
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
mod tests {
    use super::*;
    use artifactory_emissary_protocol::acp::{
        CAPABILITY, DiagnosticInput, DiagnosticKind, Evidence,
    };
    use serde_json::json;

    fn task() -> StartTask {
        let input = DiagnosticInput {
            kind: DiagnosticKind::Sdk,
            evidence: vec![Evidence {
                id: "log-1".into(),
                text: "SDK version mismatch".into(),
            }],
        };
        StartTask {
            grant: TaskGrant {
                task_id: Uuid::new_v4(),
                node_id: Uuid::new_v4(),
                startup_id: Uuid::new_v4(),
                control_session: Uuid::new_v4(),
                grant_id: Uuid::new_v4(),
                expires_at_ms: 11_000,
            },
            adapter_id: "fixture".into(),
            source_digest: "a".repeat(64),
            input_digest: input.digest().unwrap(),
            input,
        }
    }

    fn gate(grant: &TaskGrant) -> Gate {
        let mut gate = Gate::default();
        gate.reset(Instant::now());
        gate.admit(
            &pb::Command {
                kind: "capabilities_ack".into(),
                signing_session_id: grant.control_session.to_string(),
                payload_json:
                    json!({"schema_version":1,"server_time_ms":1_000,"responses":[CAPABILITY]})
                        .to_string(),
                ..Default::default()
            },
            &grant.node_id.to_string(),
        );
        gate
    }

    #[test]
    fn rejects_expired_or_oversized_lease() {
        let now = Instant::now();
        assert_eq!(
            lease_deadline(20_000, 5_000, now),
            Some(now + Duration::from_secs(15))
        );
        assert!(lease_deadline(20_001, 5_000, now).is_none());
        assert!(lease_deadline(5_000, 5_000, now).is_none());
        assert!(lease_deadline(i64::MIN, 5_000, now).is_none());
    }

    #[test]
    fn cancel_before_start_preserves_the_terminal_receipt() {
        let mut tasks = Tasks::default();
        let mut health = Health::default();
        let mut start = task();
        start.grant.expires_at_ms = 999;
        let grant = start.grant.clone();
        let gate = gate(&grant);
        let (sender, mut receive) = mpsc::channel(1);
        let cfg = Config::default();
        tasks.set_session(Some(grant.control_session));
        tasks.command(
            AcpCommand::Cancel(grant.clone()),
            &gate,
            (grant.node_id, grant.startup_id),
            &cfg,
            &mut health,
            false,
        );
        tasks.flush(&sender, &grant.node_id.to_string(), Instant::now());
        let receipt = receive.try_recv().unwrap();
        assert_eq!(receipt.sequence, 1);
        let update: TaskUpdate = serde_json::from_str(&receipt.payload_json).unwrap();
        assert_eq!(update.state, DiagnosticState::Canceled);
        assert!(update.cleaned_up);
        tasks.command(
            AcpCommand::Start(start),
            &gate,
            (grant.node_id, grant.startup_id),
            &cfg,
            &mut health,
            false,
        );
        tasks.flush(&sender, &grant.node_id.to_string(), Instant::now());
        assert_eq!(receive.try_recv().unwrap(), receipt);
        assert!(tasks.active.is_none());
    }

    #[tokio::test]
    async fn repeated_start_extends_existing_lease_only_with_matching_input() {
        let mut tasks = Tasks::default();
        let mut health = Health::default();
        let mut start = task();
        let grant = start.grant.clone();
        let gate = gate(&grant);
        let now = Instant::now();
        let deadline = now + Duration::from_secs(10);
        let (leased_until, lease) = watch::channel(deadline);
        let cancel = CancellationToken::new();
        let worker_cancel = cancel.clone();
        let job = tokio::spawn(async move {
            worker_cancel.cancelled().await;
            Err(AcpFailure::Canceled)
        });
        tasks.set_session(Some(grant.control_session));
        tasks.active = Some(Active {
            grant: grant.clone(),
            deadline,
            leased_until,
            limit: now + Duration::from_secs(90),
            cancel,
            cancellation: None,
            job,
        });
        tasks.records.insert(
            grant.task_id,
            Receipt {
                binding: validate_start(&start),
                update: TaskUpdate {
                    grant: grant.clone(),
                    sequence: 1,
                    state: DiagnosticState::Running,
                    reason: None,
                    result: None,
                    cleaned_up: false,
                },
                unsent_running: None,
                next_send: None,
                keep_until: None,
            },
        );
        let cfg = Config::default();
        let mut mismatch = start.clone();
        mismatch.input.evidence[0].text = "Different evidence".into();
        mismatch.input_digest = mismatch.input.digest().unwrap();
        mismatch.grant.expires_at_ms = 14_000;
        tasks.command(
            AcpCommand::Start(mismatch),
            &gate,
            (grant.node_id, grant.startup_id),
            &cfg,
            &mut health,
            false,
        );
        assert_eq!(*lease.borrow(), deadline);

        start.grant.expires_at_ms = 13_000;
        tasks.command(
            AcpCommand::Start(start),
            &gate,
            (grant.node_id, grant.startup_id),
            &cfg,
            &mut health,
            false,
        );
        assert!(*lease.borrow() > deadline);
        assert_eq!(tasks.active.as_ref().unwrap().grant.expires_at_ms, 13_000);
        assert_eq!(tasks.records[&grant.task_id].update.grant, grant);
    }

    #[tokio::test]
    async fn disconnect_cancels_without_releasing_slot_before_cleanup() {
        let mut tasks = Tasks::default();
        let mut health = Health::default();
        let grant = task().grant;
        let now = Instant::now();
        let deadline = now + Duration::from_secs(5);
        let (leased_until, _) = watch::channel(deadline);
        let cancel = CancellationToken::new();
        let worker_cancel = cancel.clone();
        let (release, wait) = tokio::sync::oneshot::channel();
        let job = tokio::spawn(async move {
            worker_cancel.cancelled().await;
            wait.await.unwrap();
            Err(AcpFailure::Canceled)
        });
        tasks.set_session(Some(grant.control_session));
        tasks.active = Some(Active {
            grant: grant.clone(),
            deadline,
            leased_until,
            limit: deadline,
            cancel: cancel.clone(),
            cancellation: None,
            job,
        });
        health.set_busy(true);
        tasks.set_session(None);
        assert!(cancel.is_cancelled());
        assert!(health.is_busy());
        assert!(tasks.active.is_some());
        release.send(()).unwrap();
        tasks.finish(&mut health, now).await;
        assert!(!health.is_busy());
        assert!(tasks.records.is_empty());
    }
}
