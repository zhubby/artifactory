//! [INPUT]: 依赖真实 PostgreSQL、原生失败尝试和受管 Pi 模型配置。
//! [OUTPUT]: 验证默认模型继承、会话隔离、探测频率、工单推理预算和设备撤权。
//! [POS]: 受管 Pi 模型准入的数据库回归。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{Database, enable_acp, native_failure};
use crate::store::{
    acp::{Admission, TaskKind},
    acp_model::{MANAGED_PI_ID, MANAGED_PI_ORIGIN, ModelSession},
};
use anyhow::{Context, Result};
use artifactory_database::{params, sql};
use artifactory_emissary_protocol::acp::StartReply;
use artifactory_planning_protocol::PlanningGrant;
use serde_json::json;
use uuid::Uuid;

const MODEL_ORIGIN: &str = "https://model.example";

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn managed_pi_model_reservation_rechecks_authorization_and_limits_calls() -> Result<()> {
    let db = Database::new().await?;
    let result = exercise(&db).await;
    db.close().await?;
    result
}

async fn exercise(db: &Database) -> Result<()> {
    let (project, _, run, _, attempt) = native_failure(db).await?;
    enable_acp(db, project, attempt).await?;
    let current = db.store.acp_candidates(run, Some(attempt)).await?.remove(0);
    let scope = ModelSession {
        node: current.node_id,
        startup: current.startup_id,
        session: current.control_session,
    };
    let catalog = json!({"emissary.acp":{"adapters":[{
        "id":MANAGED_PI_ID,"adapter_version":"1.0.0","protocol_version":1,
        "model_origins":[MANAGED_PI_ORIGIN]
    }]}});
    let observation = json!({"acp":{
        "observed_at_ms":chrono::Utc::now().timestamp_millis(),
        "startup_id":scope.startup,"control_session":scope.session,
        "adapters":[{"id":MANAGED_PI_ID,"state":"ready","free_slots":1}]
    }});
    let mut pool = db.pool.clone();
    sql::execute(
        &mut pool,
        "UPDATE nodes SET metadata=$2,diagnostics=$3 WHERE id=$1",
        params![scope.node, catalog, observation],
    )
    .await?;
    sql::execute(
        &mut pool,
        "UPDATE projects SET acp_policy='{}' WHERE id=$1",
        params![project],
    )
    .await?;
    assert!(db.store.acp_model_profile(scope).await?.is_none());
    assert!(!db.store.acp_candidates(run, Some(attempt)).await?[0].adapter_allowed(MANAGED_PI_ID));
    sql::execute(
        &mut pool,
        "INSERT INTO model_profiles(id,workspace_id,name,api,base_url,model,key_ciphertext,is_default,max_calls)
         VALUES($1,$2,'default','openai-completions',$3,'workspace-model','fixture',true,1)",
        params![Uuid::new_v4(), current.workspace_id, MODEL_ORIGIN],
    )
    .await?;
    sql::execute(
        &mut pool,
        "UPDATE workspaces SET acp_policy='{}' WHERE id=$1",
        params![current.workspace_id],
    )
    .await?;
    let profile = db
        .store
        .acp_model_profile(scope)
        .await?
        .context("model missing")?;
    assert_eq!(profile.base_url, MODEL_ORIGIN);
    assert!(
        db.store
            .acp_model_profile(ModelSession {
                session: Uuid::new_v4(),
                ..scope
            })
            .await?
            .is_none()
    );
    assert!(
        !db.store
            .reserve_acp_model(scope, None, None, &profile, "https://other.example")
            .await?
    );
    assert!(
        db.store
            .reserve_acp_model(scope, None, None, &profile, MODEL_ORIGIN)
            .await?
    );
    assert!(
        !db.store
            .reserve_acp_model(scope, None, None, &profile, MODEL_ORIGIN)
            .await?
    );

    let candidate = db.store.acp_candidates(run, Some(attempt)).await?.remove(0);
    let now = chrono::Utc::now().timestamp_millis();
    assert_eq!(candidate.ready_adapter(now), Some(MANAGED_PI_ID));
    let planning = PlanningGrant {
        run_id: run,
        generation: 1,
        execution_uid: "fixture-worker".into(),
        deadline_ms: now + 60_000,
        lease_until_ms: now + 30_000,
    };
    let StartReply::Task(status) = db
        .store
        .admit_acp(Admission {
            kind: TaskKind::Diagnostic,
            candidate: &candidate,
            grant: &planning,
            request_id: Uuid::new_v4(),
            request_digest: "request",
            input_digest: "input",
            ciphertext: "sealed",
            deadline: now + 45_000,
            adapter: MANAGED_PI_ID,
        })
        .await?
    else {
        anyhow::bail!("managed Pi work was rejected")
    };
    let task = db
        .store
        .acp_task(status.task_id)
        .await?
        .context("task missing")?;
    let owner: Uuid = sql::scalar(
        &mut pool,
        "SELECT connection_owner FROM nodes WHERE id=$1",
        params![scope.node],
    )
    .await?;
    assert!(db.store.extend_acp(&task, owner, now + 15_000).await?);
    let grant = task.grant(now + 15_000);
    let reserve = || {
        db.store
            .reserve_acp_model(scope, Some(&grant), Some(&task), &profile, MODEL_ORIGIN)
    };
    let (first, second) = tokio::join!(reserve(), reserve());
    assert_ne!(
        first?, second?,
        "concurrent replicas reserved more than one call"
    );
    assert!(!reserve().await?);
    sql::execute(
        &mut pool,
        "UPDATE model_profiles SET enabled=false WHERE id=$1",
        params![profile.id],
    )
    .await?;
    assert!(db.store.acp_model_profile(scope).await?.is_none());
    assert!(!reserve().await?);
    sql::execute(
        &mut pool,
        "UPDATE nodes SET acp_enabled=false WHERE id=$1",
        params![scope.node],
    )
    .await?;
    assert!(db.store.acp_model_profile(scope).await?.is_none());
    assert!(!reserve().await?);
    Ok(())
}
