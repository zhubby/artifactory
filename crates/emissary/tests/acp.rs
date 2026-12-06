//! [INPUT]: 依赖本机 ACP 运行时和假适配器进程。
//! [OUTPUT]: 验证 ACP 会话、mTLS 试跑授权、维护回执、许可拒绝和回收。
//! [POS]: 设备 ACP 客户端与本机进程的黑盒契约。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
#[path = "support/acp_fixture.rs"]
mod fixture;
#[cfg(unix)]
mod support;

use artifactory_emissary::{
    acp::{AcpFailure, diagnose, preflight, probe},
    config::Config,
    protocol::{
        acp::{DiagnosticInput, DiagnosticKind, Evidence, PREFLIGHT_EVIDENCE_ID, PreflightInput},
        operations::ProbeStatus,
    },
};
use std::collections::BTreeMap;
use std::{path::Path, time::Duration};
use tokio_util::sync::CancellationToken;

fn input() -> DiagnosticInput {
    DiagnosticInput {
        kind: DiagnosticKind::Sdk,
        evidence: vec![Evidence {
            id: "log-1".into(),
            text: "SDK mismatch".into(),
        }],
    }
}

async fn health_probe_confirms_model_and_registered_version(root: &Path) {
    let adapter = fixture::adapter("success");
    let info = probe(root, &adapter).await.unwrap();
    assert_eq!(info.id, "fixture");
    assert_eq!(info.adapter_version, "1.2.3");
    assert_eq!(info.protocol_version, 1);
}

async fn collects_the_diagnostic_and_denies_agent_permissions(root: &Path) {
    let result = diagnose(
        root,
        &fixture::adapter("success"),
        &input(),
        CancellationToken::new(),
    )
    .await
    .unwrap();
    assert_eq!(result.summary, "SDK version mismatch");
    assert_eq!(result.evidence_ids, ["log-1"]);
    assert_eq!(result.recommendations, ["Select the installed SDK"]);
}

async fn preflight_uses_measured_probe_results(root: &Path) {
    let cfg = Config {
        root: root.into(),
        tools: BTreeMap::from([
            (
                "git".into(),
                std::env::current_exe()
                    .unwrap()
                    .to_string_lossy()
                    .into_owned(),
            ),
            (
                "cargo".into(),
                root.join("absent-tool").to_string_lossy().into_owned(),
            ),
        ]),
        ..Default::default()
    };
    let request = PreflightInput {
        objective: "Check Git and Cargo on this node".into(),
        probes: vec!["git".into(), "cargo".into()],
    };
    let (result, observations) = preflight(
        &cfg,
        &fixture::adapter("preflight"),
        &input(),
        &request,
        CancellationToken::new(),
    )
    .await
    .unwrap();
    assert_eq!(result.evidence_ids, [PREFLIGHT_EVIDENCE_ID]);
    assert_eq!(observations["git"].status, ProbeStatus::Available);
    assert_eq!(observations["git"].version.as_deref(), Some("2.40.1"));
    assert_eq!(observations["cargo"].status, ProbeStatus::Unsupported);

    let mut unsupported = fixture::adapter("success");
    unsupported.preflight_mcp = true;
    assert_eq!(
        preflight(
            &cfg,
            &unsupported,
            &input(),
            &request,
            CancellationToken::new()
        )
        .await
        .unwrap_err(),
        AcpFailure::Protocol
    );

    for mode in [
        "preflight_without_probe_citation",
        "preflight_no_calls",
        "preflight_out_of_scope",
    ] {
        let failure = preflight(
            &cfg,
            &fixture::adapter(mode),
            &input(),
            &request,
            CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert_eq!(failure, AcpFailure::InvalidResult, "{mode}");
    }
}

async fn maintenance_tool_returns_durable_cache_receipt(root: &Path) {
    use artifactory_emissary::{
        acp::recover_node,
        protocol::maintenance::{Action, EVIDENCE_ID},
    };
    let mut cfg = Config {
        root: root.into(),
        ..Default::default()
    };
    cfg.acp.maintenance.caches.insert("fixture-cache".into());
    let directory = root.join("maintenance/cache");
    std::fs::create_dir_all(&directory).unwrap();
    let cache = directory.join("fixture-cache");
    std::fs::write(&cache, b"cache").unwrap();
    let task = uuid::Uuid::new_v4();
    let action = Action::ReclaimCache {
        id: "fixture-cache".into(),
    };
    let (result, receipt) = recover_node(
        &cfg,
        &fixture::adapter("maintenance"),
        &input(),
        task,
        &action,
        CancellationToken::new(),
    )
    .await
    .unwrap();
    assert_eq!(result.evidence_ids, [EVIDENCE_ID]);
    assert!(receipt.verifies(&action));
    assert!(!cache.exists());
    assert!(
        root.join("maintenance/journal")
            .join(format!("{task}.json"))
            .is_file()
    );
}

#[cfg(unix)]
async fn source_trial_measures_exit_and_rejects_source_changes(root: &Path) {
    use artifactory_emissary::{
        acp::source_trial, protocol::source_trial::SOURCE_TRIAL_EVIDENCE_ID,
    };
    use std::{fs, process::Command};

    let repository = tempfile::tempdir().unwrap();
    let git = |args: &[&str]| {
        let result = Command::new("git")
            .current_dir(repository.path())
            .args([
                "-c",
                "user.name=Trial",
                "-c",
                "user.email=trial@example.test",
            ])
            .args(args)
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        String::from_utf8(result.stdout).unwrap().trim().to_owned()
    };
    git(&["init", "--template=", "-b", "source"]);
    // 允许 Git HTTP 夹具按摘要拉取分支历史中的固定提交。
    git(&["config", "uploadpack.allowReachableSHA1InWant", "true"]);
    fs::write(repository.path().join("source.txt"), "fixed source\n").unwrap();
    git(&["add", "source.txt"]);
    git(&["commit", "-m", "fixed source"]);
    let commit = git(&["rev-parse", "HEAD"]);
    fs::write(repository.path().join("source.txt"), "moving source\n").unwrap();
    git(&["commit", "-am", "moving ref"]);
    let server = CancellationToken::new();
    let _shutdown = server.clone().drop_guard();
    let material = support::source_material(repository.path(), &commit, server).await;
    let digest = &material.manifest.as_ref().unwrap().digest;
    let mut cfg = Config {
        root: root.into(),
        ..Default::default()
    };
    let fixed = "test \"$(cat source.txt)\" = 'fixed source' && exit 19; exit 1";
    for (mode, script) in [
        ("source_trial", fixed),
        ("source_trial_no_calls", "exit 1"),
        (
            "source_trial_modified",
            "printf modified > source.txt; exit 19",
        ),
    ] {
        let request = register_trial_recipe(&mut cfg, script);
        let outcome = source_trial(
            &cfg,
            &fixture::adapter(mode),
            &input(),
            &request,
            material.clone(),
            digest,
            CancellationToken::new(),
        )
        .await;
        if mode == "source_trial" {
            let (result, observation) = outcome.unwrap();
            assert_eq!(result.evidence_ids, [SOURCE_TRIAL_EVIDENCE_ID]);
            assert_eq!(observation.exit_code, Some(19));
            assert!(request.verifies(digest, &observation));
            assert!(!request.verifies(&"a".repeat(64), &observation));
        } else {
            assert_eq!(outcome.unwrap_err(), AcpFailure::InvalidResult, "{mode}");
        }
        assert_eq!(fs::read_dir(root.join("acp-sessions")).unwrap().count(), 0);
    }
    source_trial_material_requires_the_runner_grant(material, fixed).await;
}

#[cfg(unix)]
fn register_trial_recipe(
    cfg: &mut Config,
    script: &str,
) -> artifactory_emissary::protocol::source_trial::SourceTrialInput {
    use artifactory_emissary::{
        acp::{IsolationLauncher, SourceTrialRecipe},
        protocol::source_trial::SourceTrialInput,
    };
    use sha2::{Digest, Sha256};
    let recipe = SourceTrialRecipe {
        executable: "/bin/sh".into(),
        args: vec!["-c".into(), script.into()],
        isolation: IsolationLauncher {
            executable: std::env::current_exe().unwrap(),
            args: vec!["trial-launcher".into()],
        },
        timeout_seconds: 5,
        revision_step: false,
        artifact_smoke: None,
    };
    let recipe_sha256 = hex::encode(Sha256::digest(serde_json::to_vec(&recipe).unwrap()));
    cfg.acp.source_trials.insert("fixture".into(), recipe);
    SourceTrialInput {
        recipe: "fixture".into(),
        recipe_sha256,
        revision: None,
        artifact: None,
    }
}

#[cfg(unix)]
async fn source_trial_material_requires_the_runner_grant(
    material: artifactory_source_checkout::PrepareResponse,
    script: &str,
) {
    use artifactory_emissary::{protocol as pb, runner};
    use pb::acp::{
        CAPABILITY, DiagnosticState, PREFLIGHT_CAPABILITY, SOURCE_TRIAL_CAPABILITY, StartTask,
        TaskGrant, TaskUpdate,
    };
    use pb::{
        acp_capabilities::{AcpHealth, AdapterState},
        nodes::MetadataSnapshot,
    };
    use serde_json::{Value, json};
    use uuid::Uuid;

    let directory = tempfile::tempdir().unwrap();
    let mut peer = support::Fixture::start(directory.path(), &[&rustls::version::TLS13]).await;
    let adapter = fixture::adapter("source_trial");
    peer.cfg.acp.adapters.insert(adapter.id.clone(), adapter);
    let specification = register_trial_recipe(&mut peer.cfg, script);
    let cfg = peer.cfg.clone();
    let stop = CancellationToken::new();
    let token = stop.clone();
    let _shutdown = stop.clone().drop_guard();
    let runner = tokio::spawn(async move { runner::run(cfg, token).await });
    let mut connection = peer.connection().await;
    let hello: Value = serde_json::from_str(&connection.hello.payload_json).unwrap();
    let startup: MetadataSnapshot = serde_json::from_value(hello["startup"].clone()).unwrap();
    assert_eq!(
        pb::source_trial::recipes_from_startup(&startup)
            .unwrap()
            .unwrap()["fixture"],
        specification.recipe_sha256
    );
    let session = Uuid::new_v4();
    connection
        .commands
        .send(pb::Command {
            kind: "capabilities_ack".into(),
            signing_session_id: session.to_string(),
            payload_json: json!({
                "schema_version": 1,
                "server_time_ms": chrono::Utc::now().timestamp_millis(),
                "responses": [CAPABILITY, PREFLIGHT_CAPABILITY, SOURCE_TRIAL_CAPABILITY]
            })
            .to_string(),
            ..Default::default()
        })
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            let event = connection.event("heartbeat").await;
            let heartbeat: Value = serde_json::from_str(&event.payload_json).unwrap();
            let health =
                serde_json::from_value::<AcpHealth>(heartbeat["diagnostics"]["acp"].clone());
            if health.is_ok_and(|health| {
                health
                    .adapters
                    .iter()
                    .any(|adapter| adapter.state == AdapterState::Ready)
            }) {
                break;
            }
        }
    })
    .await
    .expect("fixture adapter did not become ready");

    let source_digest = material.manifest.as_ref().unwrap().digest.clone();
    let mut task = StartTask {
        grant: TaskGrant {
            task_id: Uuid::new_v4(),
            node_id: peer.cfg.emissary_id.parse().unwrap(),
            startup_id: startup.startup_id,
            control_session: session,
            grant_id: Uuid::new_v4(),
            expires_at_ms: chrono::Utc::now().timestamp_millis() + 12_000,
        },
        adapter_id: "fixture".into(),
        source_digest: source_digest.clone(),
        input_digest: String::new(),
        input: input(),
        preflight: None,
        source_trial: Some(specification.clone()),
        maintenance: None,
    };
    task.input_digest = task.computed_input_digest().unwrap();
    let command = |task: &StartTask| pb::Command {
        kind: "acp_start".into(),
        command_id: task.grant.task_id.to_string(),
        signing_session_id: session.to_string(),
        payload_json: serde_json::to_string(task).unwrap(),
        ..Default::default()
    };
    peer.authorize_trial_material(&task, &material);
    let mut denied = task.clone();
    denied.grant.task_id = Uuid::new_v4();
    connection.commands.send(command(&denied)).await.unwrap();
    let refused = trial_terminal(&mut connection, denied.grant.task_id).await;
    assert_eq!(refused.state, DiagnosticState::Unavailable);
    assert!(refused.cleaned_up && refused.source_trial_observation.is_none());

    let approved = command(&task);
    connection.commands.send(approved.clone()).await.unwrap();
    let finished = trial_terminal(&mut connection, task.grant.task_id).await;
    assert_eq!(finished.state, DiagnosticState::Succeeded, "{finished:?}");
    assert_eq!(finished.grant, task.grant);
    assert!(finished.cleaned_up);
    let observation = finished.source_trial_observation.as_ref().unwrap();
    assert_eq!(observation.exit_code, Some(19));
    assert!(specification.verifies(&source_digest, observation));
    assert_eq!(
        std::fs::read_dir(peer.cfg.root.join("acp-sessions"))
            .unwrap()
            .count(),
        0
    );

    connection.commands.send(approved).await.unwrap();
    assert_eq!(
        trial_terminal(&mut connection, task.grant.task_id).await,
        finished
    );
    stop.cancel();
    tokio::time::timeout(Duration::from_secs(10), runner)
        .await
        .unwrap()
        .unwrap()
        .unwrap();

    async fn trial_terminal(connection: &mut support::Connection, task_id: Uuid) -> TaskUpdate {
        tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                let event = connection.event("acp_update").await;
                let update: TaskUpdate = serde_json::from_str(&event.payload_json).unwrap();
                if update.grant.task_id == task_id && update.state != DiagnosticState::Running {
                    return update;
                }
            }
        })
        .await
        .expect("source trial did not report a terminal update")
    }
}

async fn classifies_authentication_error_without_exposing_the_message(root: &Path) {
    let failure = probe(root, &fixture::adapter("auth")).await.unwrap_err();
    assert_eq!(failure, AcpFailure::Authentication);
}

async fn rejects_unknown_evidence_and_oversized_output(root: &Path) {
    for mode in ["unknown", "large_output", "large_frame"] {
        let failure = diagnose(
            root,
            &fixture::adapter(mode),
            &input(),
            CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert_eq!(failure, AcpFailure::InvalidResult, "{mode}");
    }
}

async fn rejects_a_result_without_the_expected_terminal_response(root: &Path) {
    for mode in ["wrong_id", "wrong_session", "exit"] {
        let failure = diagnose(
            root,
            &fixture::adapter(mode),
            &input(),
            CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert_eq!(failure, AcpFailure::Protocol, "{mode}");
    }
}

async fn cancellation_sends_a_notification_and_rejects_late_success(root: &Path) {
    let workspace = tempfile::tempdir().unwrap();
    let mut adapter = fixture::adapter("cancel");
    adapter
        .args
        .push(workspace.path().to_string_lossy().into_owned());
    let cancel = CancellationToken::new();
    let task = tokio::spawn({
        let cancel = cancel.clone();
        let root = root.to_owned();
        async move { diagnose(&root, &adapter, &input(), cancel).await }
    });
    fixture::wait_for(&workspace.path().join("prompt")).await;
    assert_eq!(
        std::fs::read_dir(root.join("acp-sessions"))
            .unwrap()
            .count(),
        1
    );
    cancel.cancel();
    let failure = tokio::time::timeout(Duration::from_secs(8), task)
        .await
        .unwrap()
        .unwrap()
        .unwrap_err();
    assert_eq!(failure, AcpFailure::Canceled);
    assert!(workspace.path().join("cancel").exists());
    assert_eq!(
        std::fs::read_dir(root.join("acp-sessions"))
            .unwrap()
            .count(),
        0
    );
}

async fn parent_exit_reclaims_descendant_before_workspace_cleanup(root: &Path) {
    let workspace = tempfile::tempdir().unwrap();
    let mut adapter = fixture::adapter("orphan");
    adapter
        .args
        .push(workspace.path().to_string_lossy().into_owned());
    let failure = diagnose(root, &adapter, &input(), CancellationToken::new())
        .await
        .unwrap_err();
    assert_eq!(failure, AcpFailure::Protocol);
    let pid = std::fs::read_to_string(workspace.path().join("descendant"))
        .unwrap()
        .parse()
        .unwrap();
    let cwd = std::fs::read_to_string(workspace.path().join("cwd")).unwrap();
    assert!(!std::path::Path::new(&cwd).exists());
    let mut system = sysinfo::System::new();
    let pid = sysinfo::Pid::from_u32(pid);
    system.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[pid]), true);
    assert!(
        system
            .process(pid)
            .is_none_or(|process| process.status() == sysinfo::ProcessStatus::Zombie)
    );
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    #[cfg(unix)]
    if std::env::args().nth(1).as_deref() == Some("trial-launcher") {
        use std::os::unix::process::CommandExt;
        let mut args = std::env::args_os().skip_while(|arg| arg != "--").skip(1);
        let error = std::process::Command::new(args.next().unwrap())
            .args(args)
            .exec();
        panic!("trial fixture launcher failed {error}");
    }
    if std::env::args().nth(1).as_deref() == Some("--version") {
        println!("git version 2.40.1");
        return;
    }
    if std::env::args().nth(1).as_deref() == Some("descendant") {
        std::thread::sleep(Duration::from_secs(60));
        return;
    }
    if std::env::var_os("EMISSARY_TEST_ACP_CHILD").is_some() {
        fixture::serve().await;
        return;
    }
    let root = tempfile::tempdir().unwrap();
    health_probe_confirms_model_and_registered_version(root.path()).await;
    collects_the_diagnostic_and_denies_agent_permissions(root.path()).await;
    preflight_uses_measured_probe_results(root.path()).await;
    maintenance_tool_returns_durable_cache_receipt(root.path()).await;
    #[cfg(unix)]
    source_trial_measures_exit_and_rejects_source_changes(root.path()).await;
    classifies_authentication_error_without_exposing_the_message(root.path()).await;
    rejects_unknown_evidence_and_oversized_output(root.path()).await;
    rejects_a_result_without_the_expected_terminal_response(root.path()).await;
    cancellation_sends_a_notification_and_rejects_late_success(root.path()).await;
    parent_exit_reclaims_descendant_before_workspace_cleanup(root.path()).await;
}
