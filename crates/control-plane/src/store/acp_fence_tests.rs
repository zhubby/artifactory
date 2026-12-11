//! [INPUT]: 依赖 PostgreSQL、原生失败尝试和 ACP 工单夹具。
//! [OUTPUT]: 验证工单授权锁、维护租约和构建卷采样围栏。
//! [POS]: ACP 工单与并发策略撤销的数据库回归。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::Database;
use crate::store::acp::{Admission, TaskKind};
use anyhow::{Context, Result};
use artifactory_database::{params, sql};
use artifactory_emissary_protocol::{
    acp::{DiagnosticResult, DiagnosticState, StartReply, TaskUpdate},
    maintenance::{Action, Receipt},
    nodes::Resources,
};
use artifactory_planning_protocol::PlanningGrant;
use serde_json::json;
use std::{future::Future, time::Duration};
use uuid::Uuid;

pub(super) async fn native_failure(db: &Database) -> Result<(Uuid, Uuid, Uuid, Uuid, Uuid)> {
    let (project, build, run, source) = db.planning_fixture().await?;
    let pool = Uuid::from_u128(1);
    let node = Uuid::new_v4();
    let startup = Uuid::new_v4();
    let session = Uuid::new_v4();
    let manifest = json!({"emissary.acp":{"adapters":[{
        "id":"codex","adapter_version":"1.0.0","protocol_version":1,
        "model_origins":["https://model.example"]
    }]}});
    let observation = json!({"acp":{
        "observed_at_ms":chrono::Utc::now().timestamp_millis(),
        "startup_id":startup,"control_session":session,
        "adapters":[{"id":"codex","state":"ready","free_slots":1}]
    }});
    let job = Uuid::new_v4();
    let attempt = Uuid::new_v4();
    let mut connection = db.pool.clone();
    sql::execute(&mut connection, "
        INSERT INTO nodes(id,name,os,arch,pool_id,certificate_hash,certificate_expires_at,
                          startup_id,active_session,connection_owner,last_seen,capabilities,metadata,diagnostics)
        VALUES($1,'diagnostic-node','linux','amd64',$2,'fixture',now()+interval '1 day',
               $3,$4,gen_random_uuid(),now(),'[\"acp-diagnostics-v1\"]',$5,$6)",
        params![node,pool,startup,session,manifest,observation]).await?;
    sql::execute(&mut connection, "
        UPDATE builds SET status='replanning',planning_context=jsonb_build_object('pool_ids',jsonb_build_array($2::uuid))
        WHERE id=$1",params![build,pool]).await?;
    sql::execute(
        &mut connection,
        "
        UPDATE planning_runs SET purpose='revision',failed_targets=ARRAY['app'] WHERE id=$1",
        params![run],
    )
    .await?;
    sql::execute(
        &mut connection,
        "
        INSERT INTO jobs(id,build_id,target,target_config,status)
        VALUES($1,$2,'app','{\"os\":\"linux\",\"arch\":\"amd64\"}','failed')",
        params![job, build],
    )
    .await?;
    sql::execute(&mut connection, "
        INSERT INTO attempts(id,job_id,node_id,lease_token,lease_expires_at,status,command_id,source_manifest_id,error)
        VALUES($1,$2,$3,'fixture',now(),'failed',gen_random_uuid(),$4,'SDK mismatch')",
        params![attempt,job,node,source]).await?;
    Ok((project, build, run, source, attempt))
}

pub(super) async fn enable_acp(db: &Database, project: Uuid, attempt: Uuid) -> Result<()> {
    let mut connection = db.pool.clone();
    let pool = Uuid::from_u128(1);
    sql::execute(&mut connection, "
                UPDATE workspaces SET acp_policy='{\"model_origins\":[\"https://model.example\"]}' WHERE id=$1",
        params![pool]).await?;
    sql::execute(
        &mut connection,
        "
        UPDATE projects SET pool_ids=ARRAY[$2::uuid],acp_policy='{\"adapter_priority\":[\"codex\"]}'
        WHERE id=$1",
        params![project, pool],
    )
    .await?;
    sql::execute(
        &mut connection,
        "UPDATE nodes SET acp_enabled=true WHERE id=(SELECT node_id FROM attempts WHERE id=$1)",
        params![attempt],
    )
    .await?;
    Ok(())
}

async fn revoke_during<T>(
    db: &Database,
    statement: &str,
    resource: Uuid,
    operation: impl Future<Output = Result<T>>,
) -> Result<(bool, T)> {
    let mut connection = db.pool.clone();
    let mut revoke = connection.transaction().await?;
    sql::execute(&mut revoke, statement, params![resource]).await?;
    let holder: i32 = sql::scalar(&mut revoke, "SELECT pg_backend_pid()", params![]).await?;
    let wait_for_lock = async {
        loop {
            let waiting: bool = sql::scalar(
                &mut db.pool.clone(),
                "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid)))",
                params![holder],
            )
            .await?;
            if waiting {
                return Ok::<_, anyhow::Error>(());
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    };
    tokio::pin!(operation);
    tokio::select! {
        result = &mut operation => {
            revoke.commit().await?;
            Ok((false, result?))
        }
        waiting = tokio::time::timeout(Duration::from_secs(5), wait_for_lock) => {
            revoke.commit().await?;
            waiting.context("diagnostic operation did not reach the authorization lock")??;
            Ok((true, operation.await?))
        }
    }
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn acp_rechecks_authorization_after_policy_lock_wait() -> Result<()> {
    let db = Database::new().await?;
    let result = async {
        let (project, _, run, _, attempt) = native_failure(&db).await?;
        enable_acp(&db, project, attempt).await?;
        let candidate = db.store.acp_candidates(run, Some(attempt)).await?.remove(0);
        let now = chrono::Utc::now().timestamp_millis();
        let grant = PlanningGrant {
            run_id: run,
            generation: 1,
            execution_uid: "fixture-worker".into(),
            deadline_ms: now + 60_000,
            lease_until_ms: now + 30_000,
        };
        let request_id = Uuid::new_v4();
        let admission = || Admission {
            kind: crate::store::acp::TaskKind::Diagnostic,
            candidate: &candidate,
            grant: &grant,
            request_id,
            request_digest: "request",
            input_digest: "input",
            ciphertext: "sealed",
            deadline: now + 45_000,
            adapter: "codex",
        };
        let (waited, reply) = revoke_during(
            &db,
            "UPDATE workspaces SET acp_policy='{}' WHERE id=$1",
            candidate.workspace_id,
            db.store.admit_acp(admission()),
        )
        .await?;
        assert!(waited, "admission bypassed the workspace policy lock");
        assert!(matches!(reply, StartReply::Unavailable { .. }));
        enable_acp(&db, project, attempt).await?;
        let StartReply::Task(status) = db.store.admit_acp(admission()).await? else {
            anyhow::bail!("active policies did not admit an ACP task");
        };
        let task = db.store.acp_task(status.task_id).await?.unwrap();
        let owner: Uuid = sql::scalar(
            &mut db.pool.clone(),
            "SELECT connection_owner FROM nodes WHERE id=$1",
            params![candidate.node_id],
        )
        .await?;
        let expiry = now + 15_000;
        let (waited, renewed) = revoke_during(
            &db,
            "UPDATE nodes SET acp_enabled=false WHERE id=$1",
            candidate.node_id,
            db.store.extend_acp(&task, owner, expiry),
        )
        .await?;
        assert!(waited, "dispatch bypassed the device policy lock");
        assert!(!renewed);
        assert_eq!(db.store.acp_task(task.id).await?.unwrap().expires_at_ms, 0);
        enable_acp(&db, project, attempt).await?;
        assert!(db.store.extend_acp(&task, owner, expiry).await?);

        let update = TaskUpdate {
            grant: task.grant(expiry),
            sequence: 2,
            state: DiagnosticState::Succeeded,
            reason: None,
            result: Some(DiagnosticResult {
                summary: "SDK mismatch".into(),
                evidence_ids: vec!["node-tools".into()],
                recommendations: vec!["Use the configured SDK".into()],
            }),
            cleaned_up: true,
            preflight_observation: None,
            source_trial_observation: None,
            maintenance_observation: None,
        };
        let (waited, ()) = revoke_during(
            &db,
            "UPDATE projects SET acp_policy='{\"adapter_priority\":[\"other\"]}' WHERE id=$1",
            project,
            db.store.commit_acp_update(&update, Some(expiry)),
        )
        .await?;
        assert!(waited, "result acceptance bypassed the project policy lock");
        let finished = db.store.acp_task(task.id).await?.unwrap();
        assert_eq!(finished.state, DiagnosticState::Canceled);
        assert!(finished.result.is_none());
        assert!(finished.input_ciphertext.is_none());
        assert!(db.store.pending_acp(owner, 1).await?.is_empty());
        Ok(())
    }
    .await;
    let cleaned = db.close().await;
    result.and(cleaned)
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn maintenance_survives_placement_completion_and_fences_old_disk_samples() -> Result<()> {
    let db = Database::new().await?;
    let result = async {
        let (project, build, run, source, attempt) = native_failure(&db).await?;
        enable_acp(&db, project, attempt).await?;
        let mut connection = db.pool.clone();
        let (job, node): (Uuid, Uuid) = sql::tuple(
            &mut connection,
            "SELECT job_id,node_id FROM attempts WHERE id=$1",
            params![attempt],
        ).await?;
        let action = Action::ReclaimCache { id: "sdk-cache".into() };
        let digest = "a".repeat(64);
        let placement = json!({
            "candidates":[{"node_id":node,"metadata_digest":digest,"reason":"fixture"}],
            "resources":{"min_build_disk_available_bytes":4096}
        });
        sql::execute(&mut connection,
            "UPDATE nodes SET metadata_digest=$2,
                capabilities=capabilities || '[\"git\",\"external-build-plan-v1\",\"acp-preflight-v1\",\"acp-maintenance-v1\"]'::jsonb,
                metadata=metadata || jsonb_build_object('emissary.acp_preflight_adapters','[\"codex\"]'::jsonb,
                    'emissary.acp.maintenance.v1',$3::jsonb)
             WHERE id=$1",
            params![node,digest,json!([action])]).await?;
        sql::execute(&mut connection, "UPDATE builds SET status='queued' WHERE id=$1", params![build]).await?;
        sql::execute(&mut connection, "UPDATE jobs SET status='queued' WHERE id=$1", params![job]).await?;
        sql::execute(&mut connection,
            "UPDATE planning_runs SET purpose='placement',failed_targets='{}' WHERE id=$1",
            params![run]).await?;
        sql::execute(&mut connection,
            "INSERT INTO job_placements(job_id,placement,version) VALUES($1,$2,1)",
            params![job,placement]).await?;
        sql::execute(&mut connection,
            "INSERT INTO placement_rounds(build_id,round,run_id,versions) VALUES($1,1,$2,$3)",
            params![build,run,json!({"app":{"job_id":job,"version":1}})]).await?;
        let kind = TaskKind::Maintenance(&action);
        let candidate = db.store.delegated_candidate(run,node,"app",kind).await?
            .context("maintenance candidate")?;
        let now = chrono::Utc::now();
        let timestamp = now.timestamp_millis();
        let grant = PlanningGrant {
            run_id: run,
            generation: 1,
            execution_uid: "fixture-worker".into(),
            deadline_ms: timestamp + 20_000,
            lease_until_ms: timestamp + 10_000,
        };
        let StartReply::Task(status) = db.store.admit_acp(Admission {
            kind,
            candidate: &candidate,
            grant: &grant,
            request_id: Uuid::new_v4(),
            request_digest: "request",
            input_digest: "input",
            ciphertext: "sealed",
            deadline: timestamp + 90_000,
            adapter: "codex",
        }).await? else {
            anyhow::bail!("eligible maintenance task was rejected");
        };
        let task = db.store.acp_task(status.task_id).await?.context("maintenance task")?;
        assert!(task.deadline_ms > grant.deadline_ms);
        let owner: Uuid = sql::scalar(&mut connection, "SELECT connection_owner FROM nodes WHERE id=$1",
            params![node]).await?;
        sql::execute(&mut connection,
            "UPDATE planning_runs SET state='succeeded',finished_at=clock_timestamp(),
                 deadline_at=clock_timestamp()-interval '1 second' WHERE id=$1", params![run]).await?;
        sql::execute(&mut connection, "UPDATE job_placements SET version=2 WHERE job_id=$1", params![job]).await?;
        assert!(db.store.delegated_candidate(run,node,"app",kind).await?.is_none());
        assert!(db.store.acp_task_eligible(&task).await?);
        sql::execute(&mut connection, "UPDATE jobs SET status='canceled' WHERE id=$1", params![job]).await?;
        assert!(!db.store.acp_task_eligible(&task).await?);
        let waiter_build = Uuid::new_v4();
        let waiter_job = Uuid::new_v4();
        let waiter_run = Uuid::new_v4();
        sql::execute(&mut connection,
            "INSERT INTO builds(id,project_id,release_id,release_version,requested_ref,status,
                 source_repository_url,source_manifest_id,planning_context,selected_targets,target_requirements)
             SELECT $2,project_id,release_id,release_version,requested_ref,'queued',
                 source_repository_url,$3,planning_context,selected_targets,target_requirements
             FROM builds WHERE id=$1",
            params![build,waiter_build,source]).await?;
        sql::execute(&mut connection,
            "INSERT INTO jobs(id,build_id,target,target_config,status)
             SELECT $2,$3,target,target_config,'queued' FROM jobs WHERE id=$1",
             params![job,waiter_job,waiter_build]).await?;
        sql::execute(&mut connection,
            "INSERT INTO job_placements(job_id,placement,version) VALUES($1,$2,1)",
            params![waiter_job,placement]).await?;
        sql::execute(&mut connection,
            "INSERT INTO planning_runs(id,build_id,purpose,model_config,deadline_at)
             VALUES($1,$2,'placement','{}',clock_timestamp()+interval '1 minute')",
            params![waiter_run,waiter_build]).await?;
        sql::execute(&mut connection,
            "INSERT INTO placement_rounds(build_id,round,run_id,versions) VALUES($1,1,$2,$3)",
            params![waiter_build,waiter_run,json!({"app":{"job_id":waiter_job,"version":1}})]).await?;
        let waiting = db.store.delegated_candidate(waiter_run,node,"app",kind).await?
            .context("waiting build maintenance candidate")?;
        let waiter_grant = PlanningGrant { run_id:waiter_run, ..grant.clone() };
        let waiter_request = Uuid::new_v4();
        let StartReply::Task(waiter) = db.store.admit_acp(Admission {
            kind, candidate:&waiting, grant:&waiter_grant, request_id:waiter_request,
            request_digest:"waiting", input_digest:"input", ciphertext:"sealed",
            deadline:task.deadline_ms, adapter:"",
        }).await? else { anyhow::bail!("maintenance request did not join") };
        assert_ne!(waiter.task_id, task.id);
        assert_eq!(db.store.acp_replay(&waiter_grant,waiter_request,"waiting",true).await?,
            Some(StartReply::Task(waiter.clone())));
        assert!(db.store.acp_maintenance_status(&grant,waiter.task_id).await?.is_none());
        assert!(db.store.acp_task_eligible(&task).await?);
        assert!(!db.store.expire_acp(&task,"authorization_revoked").await?);
        let context = db.store.placement_context(waiter_run).await?.context("waiting placement")?;
        assert_eq!(context["maintenance_tasks"][0]["task_id"],json!(waiter.task_id));
        let count: i64 = sql::scalar(&mut connection,
            "SELECT count(*) FROM acp_diagnostic_tasks WHERE node_id=$1 AND maintenance IS NOT NULL",
            params![node]).await?;
        assert_eq!(count,1);
        sql::execute(&mut connection, "UPDATE jobs SET status='canceled' WHERE id=$1", params![waiter_job]).await?;
        assert!(!db.store.acp_task_eligible(&task).await?);
        sql::execute(&mut connection, "UPDATE jobs SET status='queued' WHERE id=$1", params![job]).await?;
        let expiry = timestamp + 15_000;
        let (waited, renewed) = revoke_during(
            &db, "UPDATE projects SET acp_policy='{\"adapter_priority\":[\"other\"]}' WHERE id=$1",
            project, db.store.extend_acp(&task,owner,expiry),
        ).await?;
        assert!(waited && !renewed);
        enable_acp(&db, project, attempt).await?;
        assert!(db.store.extend_acp(&task,owner,expiry).await?);
        let mut admission = db.store.placement_admission(4).await?;
        admission.resources.insert(node, Resources {
            startup_id: task.startup_id,
            sampled_at: now,
            received_at: now,
            available_memory_bytes: None,
            build_disk_available_bytes: Some(8192),
            cpu_percent: None,
        });
        assert!(db.store.schedule_one(&admission).await?);
        let job_status = || {
            let mut connection = db.pool.clone();
            async move { sql::scalar::<String>(&mut connection,"SELECT status FROM jobs WHERE id=$1",params![job]).await }
        };
        assert_eq!(job_status().await?,"queued", "active maintenance owns the node");
        let receipt = Receipt::ReclaimCache { id: "sdk-cache".into(), before_bytes: 4096, after_bytes: 8192 };
        db.store.commit_acp_update(&TaskUpdate {
            grant: task.grant(expiry),
            sequence: 2,
            state: DiagnosticState::Succeeded,
            reason: None,
            result: Some(DiagnosticResult {
                summary: "Reclaimed managed cache".into(),
                evidence_ids: vec![artifactory_emissary_protocol::maintenance::EVIDENCE_ID.into()],
                recommendations: Vec::new(),
            }),
            cleaned_up: true,
            preflight_observation: None,
            source_trial_observation: None,
            maintenance_observation: Some(receipt.clone()),
        }, Some(expiry)).await?;
        let finished = db.store.acp_task(task.id).await?.context("finished maintenance")?;
        assert_eq!(finished.state, DiagnosticState::Succeeded);
        let next_run = Uuid::new_v4();
        sql::execute(&mut connection,
            "INSERT INTO planning_runs(id,build_id,purpose,model_config,deadline_at)
             VALUES($1,$2,'placement','{}',clock_timestamp()+interval '1 minute')",
            params![next_run,build]).await?;
        sql::execute(&mut connection,
            "INSERT INTO placement_rounds(build_id,round,run_id,versions) VALUES($1,2,$2,$3)",
            params![build,next_run,json!({"app":{"job_id":job,"version":2}})]).await?;
        let context = db.store.placement_context(next_run).await?.context("next round context")?;
        assert_eq!(context["maintenance_tasks"][0]["receipt"],json!(receipt));

        sql::execute(&mut connection, "UPDATE jobs SET dispatch_after=now() WHERE id=$1", params![job]).await?;
        assert!(db.store.schedule_one(&admission).await?);
        assert_eq!(job_status().await?,"queued", "pre-maintenance sample must be rejected");
        let resources = admission.resources.get_mut(&node).context("sample fixture")?;
        resources.sampled_at = chrono::Utc::now();
        resources.received_at = resources.sampled_at;
        sql::execute(&mut connection, "UPDATE jobs SET dispatch_after=now() WHERE id=$1", params![job]).await?;
        assert!(db.store.schedule_one(&admission).await?);
        assert_eq!(job_status().await?,"leased", "new adequate sample must restore scheduling");
        Ok(())
    }.await;
    let cleaned = db.close().await;
    result.and(cleaned)
}
