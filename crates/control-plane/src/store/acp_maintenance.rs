//! [INPUT]: 依赖 ACP 维护工单、设备会话及各构建的选机目标。
//! [OUTPUT]: 合并同项目的在途维护动作，分别保存和复核各请求。
//! [POS]: Control 的维护请求与单个物理工单之间的关联。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{
    ControlStore,
    acp::{Admission, Candidate, Task, TaskKind, unavailable},
    acp_candidates::{candidate_row, own_candidate},
};
use anyhow::{Result, ensure};
use artifactory_database::{params, sql};
use artifactory_emissary_protocol::acp::{DiagnosticStatus, StartReply};
use artifactory_planning_protocol::PlanningGrant;
use serde::Deserialize;
use serde_json::Value;
use uuid::Uuid;

#[derive(Deserialize)]
struct Request {
    id: Uuid,
    run_id: Uuid,
    build_id: Uuid,
    target: String,
    source_digest: String,
    execution_uid: String,
    request_digest: String,
    task: Task,
}

fn status(task: &Task, request: Uuid) -> DiagnosticStatus {
    let mut result = task.status();
    result.task_id = request;
    // 共享实测回执，保留发起构建的 Agent 消息边界。
    result.result = None;
    result
}

async fn eligible(
    db: &mut dyn toasty::Executor,
    task: &Task,
    run: Uuid,
    build: Uuid,
    target: &str,
    source_digest: &str,
) -> Result<bool> {
    let candidate = candidate_row(db, run, task.node_id, None, target, task.kind(), false).await?;
    Ok(candidate.is_some_and(|candidate| {
        candidate.workspace_id == task.workspace_id
            && candidate.build_id == build
            && candidate.startup_id == task.startup_id
            && candidate.control_session == task.control_session
            && candidate.source_digest == source_digest
            && candidate.adapter_allowed(&task.adapter_id)
    }))
}

pub(super) async fn has_waiter(db: &mut dyn toasty::Executor, task: &Task) -> Result<bool> {
    let rows: Vec<Value> = sql::scalars(
        db,
        "SELECT jsonb_build_object('run_id',r.run_id,'build_id',r.build_id,
                  'target',r.target,'source_digest',r.source_digest)
         FROM acp_maintenance_requests r WHERE r.task_id=$1 ORDER BY r.id",
        params![task.id],
    )
    .await?;
    #[derive(Deserialize)]
    struct Waiter {
        run_id: Uuid,
        build_id: Uuid,
        target: String,
        source_digest: String,
    }
    for row in rows {
        let waiter: Waiter = serde_json::from_value(row)?;
        if eligible(
            db,
            task,
            waiter.run_id,
            waiter.build_id,
            &waiter.target,
            &waiter.source_digest,
        )
        .await?
        {
            return Ok(true);
        }
    }
    Ok(false)
}

pub(super) async fn lock_waiting_builds(
    tx: &mut toasty::db::Transaction<'_>,
    task: &Task,
) -> Result<()> {
    if task.maintenance.is_some() {
        // 与正式分配、构建取消使用同一构建行。先于节点锁取得这些锁。
        sql::execute(
            tx,
            "SELECT b.id FROM builds b WHERE b.id IN (
                SELECT build_id FROM acp_maintenance_requests WHERE task_id=$1
             ) ORDER BY b.id FOR SHARE",
            params![task.id],
        )
        .await?;
    }
    Ok(())
}

pub(super) async fn serialize(tx: &mut toasty::db::Transaction<'_>, build: Uuid) -> Result<()> {
    // 同项目的加入与续租共用事务锁。锁定等待构建时，请求集合保持稳定。
    sql::execute(tx,
        "SELECT pg_advisory_xact_lock(hashtextextended('artifactory:acp-maintenance:'||project_id::text,0))
         FROM builds WHERE id=$1",
        params![build],
    ).await?;
    Ok(())
}

pub(super) async fn attach(
    tx: &mut toasty::db::Transaction<'_>,
    input: &Admission<'_>,
    candidate: &Candidate,
    now: i64,
) -> Result<Option<DiagnosticStatus>> {
    let TaskKind::Maintenance(action) = input.kind else {
        return Ok(None);
    };
    let row: Option<Value> = sql::optional_scalar(
        tx,
        "SELECT to_jsonb(d) FROM acp_diagnostic_tasks d
         JOIN builds first_build ON first_build.id=d.build_id
         JOIN builds requested_build ON requested_build.id=$1
            AND requested_build.project_id=first_build.project_id
         WHERE d.workspace_id=$2 AND d.node_id=$3 AND d.startup_id=$4 AND d.control_session=$5
           AND d.maintenance=$6 AND d.finished_at IS NULL AND d.slot_released_at IS NULL
           AND d.deadline_ms>$7 AND (d.expires_at_ms=0 OR d.expires_at_ms>$7)
           AND (SELECT count(*) FROM acp_maintenance_requests WHERE task_id=d.id)<32
         FOR SHARE OF d",
        params![
            candidate.build_id,
            candidate.workspace_id,
            candidate.node_id,
            candidate.startup_id,
            candidate.control_session,
            serde_json::to_value(action)?,
            now
        ],
    )
    .await?;
    let Some(row) = row else { return Ok(None) };
    let task: Task = serde_json::from_value(row)?;
    if !candidate.adapter_allowed(&task.adapter_id) {
        return Ok(None);
    }
    let request = Uuid::new_v4();
    sql::execute(tx,
        "INSERT INTO acp_maintenance_requests
             (id,task_id,run_id,build_id,generation,execution_uid,request_id,request_digest,target,source_digest)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
        params![request,task.id,input.grant.run_id,candidate.build_id,input.grant.generation,
            &input.grant.execution_uid,input.request_id,input.request_digest,&candidate.target,
            &candidate.source_digest],
    ).await?;
    Ok(Some(status(&task, request)))
}

pub(super) async fn lookup(
    db: &mut dyn toasty::Executor,
    grant: &PlanningGrant,
    id: Uuid,
    digest: Option<&str>,
) -> Result<Option<StartReply>> {
    let row: Option<Value> = sql::optional_scalar(
        db,
        "SELECT to_jsonb(r)||jsonb_build_object('task',to_jsonb(d))
         FROM acp_maintenance_requests r JOIN acp_diagnostic_tasks d ON d.id=r.task_id
         WHERE r.run_id=$1 AND r.generation=$2
           AND CASE WHEN $3 THEN r.request_id=$4 ELSE r.id=$4 END",
        params![grant.run_id, grant.generation, digest.is_some(), id],
    )
    .await?;
    let Some(row) = row else { return Ok(None) };
    let request: Request = serde_json::from_value(row)?;
    if let Some(digest) = digest {
        ensure!(
            request.request_digest == digest,
            "diagnostic idempotency conflict"
        );
    }
    if request.execution_uid != grant.execution_uid
        || !eligible(
            db,
            &request.task,
            request.run_id,
            request.build_id,
            &request.target,
            &request.source_digest,
        )
        .await?
    {
        return Ok(Some(unavailable("diagnostic_task_unavailable")));
    }
    Ok(Some(StartReply::Task(Box::new(status(
        &request.task,
        request.id,
    )))))
}

impl ControlStore {
    pub(crate) async fn acp_maintenance_status(
        &self,
        grant: &PlanningGrant,
        request: Uuid,
    ) -> Result<Option<StartReply>> {
        lookup(&mut self.pool.clone(), grant, request, None).await
    }

    pub(crate) async fn acp_maintenance_origin_eligible(&self, task: &Task) -> Result<bool> {
        own_candidate(&mut self.pool.clone(), task).await
    }
}
