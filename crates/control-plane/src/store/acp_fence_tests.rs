//! [INPUT]: 依赖 PostgreSQL、原生失败尝试和 ACP 工单夹具。
//! [OUTPUT]: 验证等待授权锁后的工单准入、续期和清理回执。
//! [POS]: ACP 工单与并发策略撤销的数据库回归。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::Database;
use crate::store::acp::Admission;
use anyhow::{Context, Result};
use artifactory_database::{params, sql};
use artifactory_emissary_protocol::acp::{
    DiagnosticResult, DiagnosticState, StartReply, TaskUpdate,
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

pub(super) async fn enable_acp(db: &Database, project: Uuid) -> Result<()> {
    let mut connection = db.pool.clone();
    let pool = Uuid::from_u128(1);
    sql::execute(&mut connection, "
        UPDATE tenants SET acp_policy='{\"enabled\":true,\"model_origins\":[\"https://model.example\"]}' WHERE id=$1",
        params![pool]).await?;
    sql::execute(&mut connection, "
        UPDATE projects SET pool_ids=ARRAY[$2::uuid],acp_policy='{\"enabled\":true,\"adapter_priority\":[\"codex\"]}'
        WHERE id=$1",params![project,pool]).await?;
    Ok(())
}

async fn revoke_during<T>(
    db: &Database,
    table: &str,
    resource: Uuid,
    operation: impl Future<Output = Result<T>>,
) -> Result<(bool, T)> {
    let mut connection = db.pool.clone();
    let mut revoke = connection.transaction().await?;
    sql::execute(
        &mut revoke,
        &format!("UPDATE {table} SET acp_policy='{{}}' WHERE id=$1"),
        params![resource],
    )
    .await?;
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
        enable_acp(&db, project).await?;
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
            "tenants",
            candidate.tenant_id,
            db.store.admit_acp(admission()),
        )
        .await?;
        assert!(waited, "admission bypassed the workspace policy lock");
        assert!(matches!(reply, StartReply::Unavailable { .. }));
        enable_acp(&db, project).await?;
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
            "projects",
            project,
            db.store.extend_acp(&task, owner, expiry),
        )
        .await?;
        assert!(waited, "dispatch bypassed the project policy lock");
        assert!(!renewed);
        assert_eq!(db.store.acp_task(task.id).await?.unwrap().expires_at_ms, 0);
        enable_acp(&db, project).await?;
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
        };
        let (waited, ()) = revoke_during(
            &db,
            "projects",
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
