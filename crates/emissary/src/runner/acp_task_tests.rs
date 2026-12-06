//! [INPUT]: 依赖设备命令门、ACP 工单与单调租约夹具。
//! [OUTPUT]: 验证能力协商、输入绑定、续租、断线和清理。
//! [POS]: Runner 的 ACP 设备工单回归。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;
use artifactory_emissary_protocol::acp::{
    CAPABILITY, DiagnosticInput, DiagnosticKind, Evidence, PREFLIGHT_CAPABILITY, PreflightInput,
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
        preflight: None,
        source_trial: None,
        maintenance: None,
    }
}

fn gate(grant: &TaskGrant) -> Gate {
    gate_with_capabilities(grant, &[CAPABILITY])
}

fn gate_with_capabilities(grant: &TaskGrant, capabilities: &[&str]) -> Gate {
    let mut gate = Gate::default();
    gate.reset(Instant::now());
    gate.admit(
        &pb::Command {
            kind: "capabilities_ack".into(),
            signing_session_id: grant.control_session.to_string(),
            payload_json:
                json!({"schema_version":1,"server_time_ms":1_000,"responses":capabilities})
                    .to_string(),
            ..Default::default()
        },
        &grant.node_id.to_string(),
    );
    gate
}

#[test]
fn preflight_requires_current_negotiation_and_binds_its_probe_arguments() {
    let mut start = task();
    start.preflight = Some(PreflightInput {
        objective: "Check Git on this node".into(),
        probes: vec!["git".into()],
    });
    assert!(validate_start(&start).is_none());
    start.input_digest = start.computed_input_digest().unwrap();
    assert!(validate_start(&start).is_some());
    let command = pb::Command {
        kind: "acp_start".into(),
        command_id: start.grant.task_id.to_string(),
        signing_session_id: start.grant.control_session.to_string(),
        payload_json: serde_json::to_string(&start).unwrap(),
        ..Default::default()
    };
    let node = start.grant.node_id.to_string();
    let mut diagnostic_only = gate(&start.grant);
    assert!(matches!(
        diagnostic_only.admit(&command, &node),
        super::super::command_gate::Admission::Rejected(None)
    ));
    let mut preflight = gate_with_capabilities(&start.grant, &[CAPABILITY, PREFLIGHT_CAPABILITY]);
    assert!(matches!(
        preflight.admit(&command, &node),
        super::super::command_gate::Admission::Acp(AcpCommand::Start(_))
    ));
    preflight.reset(Instant::now());
    assert!(matches!(
        preflight.admit(&command, &node),
        super::super::command_gate::Admission::Rejected(None)
    ));
    start.preflight.as_mut().unwrap().probes = vec!["cargo".into()];
    assert!(validate_start(&start).is_none());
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
        AcpCommand::Start(Box::new(start)),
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
        model_grant: watch::channel(grant.clone()).0,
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
                preflight_observation: None,
                source_trial_observation: None,
                maintenance_observation: None,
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
        AcpCommand::Start(Box::new(mismatch)),
        &gate,
        (grant.node_id, grant.startup_id),
        &cfg,
        &mut health,
        false,
    );
    assert_eq!(*lease.borrow(), deadline);

    start.grant.expires_at_ms = 13_000;
    tasks.command(
        AcpCommand::Start(Box::new(start)),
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
        model_grant: watch::channel(grant.clone()).0,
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
