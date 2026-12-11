//! [INPUT]: 依赖隔离数据库、固定源码、获授权原生节点与实测探针夹具。
//! [OUTPUT]: 验证原生预检准入、幂等、测量回执与计划采信。
//! [POS]: 规划桥接的预检回归。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::super::validate_preflight_evidence;
use super::{
    Database, PlanningEventCommit, Result, Uuid, Value, enable_acp, json, native_failure, params,
    sql,
};

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn preflight_uses_authorized_native_node_and_persists_probe_results() -> Result<()> {
    use crate::store::acp::Admission;
    use artifactory_emissary_protocol::{
        acp::{DiagnosticResult, DiagnosticState, StartReply, TaskUpdate},
        operations::{ProbeReport, ProbeStatus},
    };
    use artifactory_planning_protocol::PlanningGrant;

    let db = Database::new().await?;
    let (project, build, run, _, attempt) = native_failure(&db).await?;
    enable_acp(&db, project, attempt).await?;
    let mut connection = db.pool.clone();
    let node: Uuid = sql::scalar(
        &mut connection,
        "SELECT node_id FROM attempts WHERE id=$1",
        params![attempt],
    )
    .await?;
    sql::execute(
        &mut connection,
        "UPDATE builds SET status='planning' WHERE id=$1",
        params![build],
    )
    .await?;
    sql::execute(
        &mut connection,
        "UPDATE planning_runs SET purpose='initial',failed_targets='{}' WHERE id=$1",
        params![run],
    )
    .await?;
    assert!(
        db.store
            .acp_preflight_candidates(run, Some(node), Some("app"))
            .await?
            .is_empty()
    );
    sql::execute(&mut connection,
        "UPDATE nodes SET capabilities=capabilities || '[\"acp-preflight-v1\"]'::jsonb, metadata=metadata || '{\"emissary.acp_preflight_adapters\":[\"codex\"]}'::jsonb WHERE id=$1",
        params![node]).await?;
    assert!(
        db.store
            .acp_preflight_candidates(run, Some(node), Some("wrong"))
            .await?
            .is_empty()
    );
    let candidate = db
        .store
        .acp_preflight_candidates(run, Some(node), Some("app"))
        .await?
        .remove(0);
    assert_eq!(db.store.acp_preflight_targets(run).await?, vec!["app"]);
    assert_eq!(candidate.attempt_id, None);
    let now = chrono::Utc::now();
    let timestamp = now.timestamp_millis();
    let grant = PlanningGrant {
        run_id: run,
        generation: 1,
        execution_uid: "fixture-worker".into(),
        deadline_ms: timestamp + 60_000,
        lease_until_ms: timestamp + 30_000,
    };
    let request = Uuid::new_v4();
    let admission = |request_id| Admission {
        kind: crate::store::acp::TaskKind::Preflight,
        candidate: &candidate,
        grant: &grant,
        request_id,
        request_digest: "request",
        input_digest: "input",
        ciphertext: "sealed",
        deadline: timestamp + 40_000,
        adapter: "codex",
    };
    let StartReply::Task(first) = db.store.admit_acp(admission(request)).await? else {
        anyhow::bail!("preflight rejected");
    };
    assert_eq!(
        db.store.admit_acp(admission(request)).await?,
        StartReply::Task(first.clone())
    );
    assert_eq!(
        db.store.admit_acp(admission(Uuid::new_v4())).await?,
        StartReply::Unavailable {
            reason: "node_busy".into()
        }
    );
    let owner: Uuid = sql::scalar(
        &mut connection,
        "SELECT connection_owner FROM nodes WHERE id=$1",
        params![node],
    )
    .await?;
    let task = db.store.acp_task(first.task_id).await?.unwrap();
    let expires = timestamp + 15_000;
    assert!(db.store.extend_acp(&task, owner, expires).await?);
    db.store
        .commit_acp_update(
            &TaskUpdate {
                grant: task.grant(expires),
                sequence: 2,
                state: DiagnosticState::Succeeded,
                reason: None,
                cleaned_up: true,
                result: Some(DiagnosticResult {
                    summary: "Git available".into(),
                    evidence_ids: vec!["preflight-tools".into()],
                    recommendations: vec![],
                }),
                preflight_observation: Some(std::collections::BTreeMap::from([(
                    "git".into(),
                    ProbeReport {
                        status: ProbeStatus::Available,
                        observed_at: now,
                        duration_ms: 1,
                        probe_version: 1,
                        version: Some("2.49.0".into()),
                        error_code: None,
                    },
                )])),
                source_trial_observation: None,
                maintenance_observation: None,
            },
            Some(expires),
        )
        .await?;
    let finished = db.store.acp_task(first.task_id).await?.unwrap().status();
    assert_eq!(finished.state, DiagnosticState::Succeeded);
    assert_eq!(
        finished.preflight_observation.unwrap()["git"]
            .version
            .as_deref(),
        Some("2.49.0")
    );
    assert!(matches!(
        db.store.admit_acp(admission(Uuid::new_v4())).await?,
        StartReply::Task(_)
    ));
    let mut transaction = connection.transaction().await?;
    let proposal = |generation, task_ids| {
        json!({
            "generation": generation,
            "payload": {"preflight_task_ids": task_ids}
        })
    };
    let cited = vec![first.task_id];
    assert_eq!(
        validate_preflight_evidence(&mut transaction, run, build, &proposal(1, cited.clone()))
            .await?,
        cited
    );
    for invalid in [
        proposal(2, cited.clone()),
        proposal(1, vec![Uuid::new_v4()]),
        proposal(1, vec![first.task_id, first.task_id]),
    ] {
        assert!(
            validate_preflight_evidence(&mut transaction, run, build, &invalid)
                .await
                .is_err()
        );
    }
    for statement in [
        "UPDATE workspaces SET acp_policy=jsonb_set(acp_policy,'{model_origins}','[]') WHERE id=(SELECT workspace_id FROM projects WHERE id=$1)",
        "UPDATE projects SET pool_ids='{}' WHERE id=$1",
    ] {
        let mut savepoint = transaction.transaction().await?;
        sql::execute(&mut savepoint, statement, params![project]).await?;
        assert!(
            validate_preflight_evidence(&mut savepoint, run, build, &proposal(1, cited.clone()))
                .await
                .is_err()
        );
        savepoint.rollback().await?;
    }
    transaction.rollback().await?;
    let mut transaction = connection.transaction().await?;
    sql::execute(
        &mut transaction,
        "UPDATE nodes SET acp_enabled=false WHERE id=$1",
        params![node],
    )
    .await?;
    assert!(
        validate_preflight_evidence(&mut transaction, run, build, &proposal(1, cited))
            .await
            .is_err()
    );
    transaction.rollback().await?;
    // 初次规划尚未创建 Job。前面的诊断夹具仅提供已授权的节点。
    sql::execute(
        &mut connection,
        "DELETE FROM attempts WHERE id=$1",
        params![attempt],
    )
    .await?;
    sql::execute(
        &mut connection,
        "DELETE FROM jobs WHERE build_id=$1",
        params![build],
    )
    .await?;
    let plan = json!({"summary":"Build using the measured toolchain",
        "evidence":[{"path":"Makefile","reason":"Native build entry point"}],
        "recipe":{"version":1,"targets":{"app":{"os":"linux","arch":"amd64","application_platform":null,
        "steps":[{"name":"build","run":"make"}],"artifacts":["dist/app"]}}}});
    let payload = json!({"kind":"submit_plan","generation":1,
        "deadline_ms":timestamp+60_000,"payload":{"plan":plan,"preflight_task_ids":[first.task_id]}});
    let result = db
        .store
        .commit_planning_event(
            PlanningEventCommit {
                event: Uuid::new_v4(),
                run,
                build,
                hash: "preflight-proposal".into(),
                kind: "proposal",
                payload: &payload,
                validation: None,
                artifact_measurement: None,
            },
            |_| async { crate::execution_plan::ExecutionPlan::parse(plan) },
        )
        .await?;
    assert_eq!(result["accepted"], true, "{result}");
    let audited: Value = sql::scalar(
        &mut connection,
        "SELECT payload->'preflight_task_ids' FROM planning_events WHERE run_id=$1
         AND kind='planning_result' AND payload->>'accepted'='true'",
        params![run],
    )
    .await?;
    assert_eq!(audited, json!([first.task_id]));
    let queued: i64 = sql::scalar(
        &mut connection,
        "SELECT count(*) FROM jobs WHERE build_id=$1 AND target='app' AND status='queued'",
        params![build],
    )
    .await?;
    assert_eq!(queued, 1);

    db.close().await
}
