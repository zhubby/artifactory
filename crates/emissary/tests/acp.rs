//! [INPUT]: 依赖本机 ACP 运行时和假适配器进程。
//! [OUTPUT]: 验证握手、就绪、诊断边界、许可拒绝和回收。
//! [POS]: 设备 ACP 客户端与本机进程的黑盒契约。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
#[path = "support/acp_fixture.rs"]
mod fixture;

use artifactory_emissary::{
    acp::{AcpFailure, diagnose, probe},
    protocol::acp::{DiagnosticInput, DiagnosticKind, Evidence},
};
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
    if std::env::args().nth(1).as_deref() == Some("descendant") {
        std::thread::sleep(Duration::from_secs(60));
        return;
    }
    if std::env::var_os("EMISSARY_TEST_ACP_CHILD").is_some() {
        fixture::serve();
        return;
    }
    let root = tempfile::tempdir().unwrap();
    health_probe_confirms_model_and_registered_version(root.path()).await;
    collects_the_diagnostic_and_denies_agent_permissions(root.path()).await;
    classifies_authentication_error_without_exposing_the_message(root.path()).await;
    rejects_unknown_evidence_and_oversized_output(root.path()).await;
    rejects_a_result_without_the_expected_terminal_response(root.path()).await;
    cancellation_sends_a_notification_and_rejects_late_success(root.path()).await;
    parent_exit_reclaims_descendant_before_workspace_cleanup(root.path()).await;
}
