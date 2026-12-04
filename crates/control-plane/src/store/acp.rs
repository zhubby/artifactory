//! [INPUT]: 依赖固定源码、失败尝试、租户策略及当前设备会话。
//! [OUTPUT]: 查询诊断资格并持久化单槽工单和清理回执。
//! [POS]: 锁定当前授权范围，再提交 ACP 诊断工单变更。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::ControlStore;
use anyhow::{Result, ensure};
use artifactory_database::{params, sql};
use artifactory_emissary_protocol::{
    acp::{DiagnosticState, DiagnosticStatus, StartReply, TaskGrant, TaskUpdate},
    acp_capabilities::{AcpObservation, AdapterCatalog, AdapterState},
};
use artifactory_planning_protocol::PlanningGrant;
use serde::Deserialize;
use serde_json::Value;
use uuid::Uuid;

const CANDIDATES: &str = "
    SELECT jsonb_build_object(
        'tenant_id',t.id,'build_id',b.id,'attempt_id',a.id,'target',j.target,
        'node_id',n.id,'startup_id',n.startup_id,'control_session',n.active_session,
        'source_digest',s.digest,'catalog',n.metadata->'emissary.acp',
        'observation',n.diagnostics->'acp','model_origins',t.acp_policy->'model_origins',
        'adapter_priority',p.acp_policy->'adapter_priority',
        'tools',(SELECT coalesce(jsonb_object_agg(key, value),'{}') FROM jsonb_each(n.metadata)
            WHERE key LIKE 'tools.%' AND jsonb_typeof(value)='object'
              AND octet_length(value::text)<=256)
    )
    FROM planning_runs r JOIN builds b ON b.id=r.build_id
    JOIN projects p ON p.id=b.project_id JOIN tenants t ON t.id=b.tenant_id
    JOIN jobs j ON j.build_id=b.id
    JOIN LATERAL (SELECT * FROM attempts WHERE job_id=j.id
        ORDER BY created_at DESC,id DESC LIMIT 1) a ON true
    JOIN nodes n ON n.id=a.node_id
    JOIN source_manifests s ON s.id=b.source_manifest_id
    WHERE r.id=$1 AND ($2::uuid IS NULL OR a.id=$2)
      AND r.purpose='revision' AND r.state IN ('queued','leased')
      AND NOT EXISTS (SELECT 1 FROM planning_runs newer WHERE newer.build_id=b.id
          AND (newer.created_at,newer.id)>(r.created_at,r.id))
      AND NOT b.cancel_requested AND b.status='replanning'
      AND p.status='active' AND t.status='active'
      AND t.acp_policy->'enabled'='true'::jsonb AND p.acp_policy->'enabled'='true'::jsonb
      AND j.target=ANY(r.failed_targets) AND j.status='failed'
      AND j.target_config->>'executor' IS DISTINCT FROM 'buildkit'
      AND a.status='failed' AND a.failure_kind='execution'
      AND a.source_manifest_id=b.source_manifest_id
      AND a.plan_revision_id IS NOT DISTINCT FROM j.plan_revision_id
      AND build_node_allowed(b.id,n.id)
      AND NOT n.revoked AND NOT n.draining AND NOT n.ota_draining
      AND n.startup_id IS NOT NULL AND n.connection_owner IS NOT NULL AND n.active_session IS NOT NULL
      AND n.last_seen>clock_timestamp()-interval '30 seconds'
      AND n.certificate_expires_at>clock_timestamp()
      AND n.capabilities @> '[\"acp-diagnostics-v1\"]'";

#[derive(Deserialize)]
pub(crate) struct Candidate {
    pub tenant_id: Uuid,
    pub build_id: Uuid,
    pub attempt_id: Uuid,
    pub target: String,
    pub node_id: Uuid,
    pub startup_id: Uuid,
    pub control_session: Uuid,
    pub source_digest: String,
    pub tools: Value,
    catalog: Value,
    observation: Value,
    model_origins: Value,
    adapter_priority: Value,
}

impl Candidate {
    pub fn adapter_allowed(&self, id: &str) -> bool {
        let Some(adapter) = self.catalog["adapters"]
            .as_array()
            .and_then(|list| list.iter().find(|item| item["id"] == id))
        else {
            return false;
        };
        self.adapter_priority
            .as_array()
            .is_some_and(|ids| ids.iter().any(|item| item == id))
            && adapter["model_origins"].as_array().is_some_and(|origins| {
                !origins.is_empty()
                    && self.model_origins.as_array().is_some_and(|allowed| {
                        origins.iter().all(|origin| allowed.contains(origin))
                    })
            })
    }

    pub fn ready_adapter(&self, now: i64) -> Option<&str> {
        let catalog: AdapterCatalog = serde_json::from_value(self.catalog.clone()).ok()?;
        let observation: AcpObservation = serde_json::from_value(self.observation.clone()).ok()?;
        if !observation.is_current(now, self.startup_id, self.control_session) {
            return None;
        }
        self.adapter_priority
            .as_array()?
            .iter()
            .filter_map(Value::as_str)
            .find(|id| {
                catalog.adapters.iter().any(|adapter| adapter.id == *id)
                    && self.adapter_allowed(id)
                    && observation.adapters.iter().any(|health| {
                        health.id == *id
                            && health.state == AdapterState::Ready
                            && health.free_slots == 1
                    })
            })
    }

    pub fn same_task(&self, task: &Task) -> bool {
        self.tenant_id == task.tenant_id
            && self.build_id == task.build_id
            && self.node_id == task.node_id
            && self.startup_id == task.startup_id
            && self.control_session == task.control_session
            && self.source_digest == task.source_digest
            && self.adapter_allowed(&task.adapter_id)
    }
}

#[derive(Deserialize)]
pub(crate) struct Task {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub build_id: Uuid,
    pub run_id: Uuid,
    pub generation: i64,
    pub execution_uid: String,
    pub attempt_id: Uuid,
    pub node_id: Uuid,
    pub startup_id: Uuid,
    pub control_session: Uuid,
    grant_id: Uuid,
    request_id: Uuid,
    request_digest: String,
    pub adapter_id: String,
    pub source_digest: String,
    pub input_digest: String,
    pub input_ciphertext: Option<String>,
    pub state: DiagnosticState,
    pub reason: Option<String>,
    pub result: Option<artifactory_emissary_protocol::acp::DiagnosticResult>,
    pub deadline_ms: i64,
    pub expires_at_ms: i64,
    sequence: u64,
    update_digest: Option<String>,
}

impl Task {
    pub fn grant(&self, expires_at_ms: i64) -> TaskGrant {
        TaskGrant {
            task_id: self.id,
            node_id: self.node_id,
            startup_id: self.startup_id,
            control_session: self.control_session,
            grant_id: self.grant_id,
            expires_at_ms,
        }
    }

    pub fn terminal(&self) -> bool {
        !matches!(
            self.state,
            DiagnosticState::Queued | DiagnosticState::Running
        )
    }

    pub fn status(&self) -> DiagnosticStatus {
        DiagnosticStatus {
            task_id: self.id,
            state: self.state,
            deadline_ms: self.deadline_ms,
            reason: self.reason.clone(),
            result: self.result.clone(),
        }
    }

    pub fn belongs_to(&self, grant: &PlanningGrant) -> bool {
        self.run_id == grant.run_id
            && self.generation == grant.generation
            && self.execution_uid == grant.execution_uid
    }
}

pub(crate) struct Admission<'a> {
    pub candidate: &'a Candidate,
    pub grant: &'a PlanningGrant,
    pub request_id: Uuid,
    pub request_digest: &'a str,
    pub input_digest: &'a str,
    pub ciphertext: &'a str,
    pub deadline: i64,
    pub adapter: &'a str,
}

pub(crate) fn unavailable(reason: &str) -> StartReply {
    StartReply::Unavailable {
        reason: reason.into(),
    }
}

fn replay(task: Task, grant: &PlanningGrant, request: Uuid, digest: &str) -> Result<StartReply> {
    if !task.belongs_to(grant) || task.request_id != request {
        return Ok(unavailable("revision_budget_exhausted"));
    }
    ensure!(
        task.request_digest == digest,
        "diagnostic idempotency conflict"
    );
    Ok(StartReply::Task(task.status()))
}

impl ControlStore {
    pub(crate) async fn acp_candidates(
        &self,
        run: Uuid,
        attempt: Option<Uuid>,
    ) -> Result<Vec<Candidate>> {
        let rows: Vec<Value> = sql::scalars(
            &mut self.pool.clone(),
            &format!("{CANDIDATES} ORDER BY j.target LIMIT 32"),
            params![run, attempt],
        )
        .await?;
        Ok(rows
            .into_iter()
            .map(serde_json::from_value)
            .collect::<serde_json::Result<_>>()?)
    }

    pub(crate) async fn acp_replay(
        &self,
        grant: &PlanningGrant,
        request: Uuid,
        digest: &str,
    ) -> Result<Option<StartReply>> {
        let row: Option<Value> = sql::optional_scalar(
            &mut self.pool.clone(),
            "SELECT to_jsonb(d) FROM acp_diagnostic_tasks d WHERE run_id=$1",
            params![grant.run_id],
        )
        .await?;
        row.map(|row| replay(serde_json::from_value(row)?, grant, request, digest))
            .transpose()
    }

    pub(crate) async fn acp_logs(&self, candidate: &Candidate) -> Result<Vec<String>> {
        Ok(sql::scalars(
            &mut self.pool.clone(),
            "SELECT l.object_key FROM log_chunks l JOIN attempts a ON a.id=l.attempt_id
             JOIN jobs j ON j.id=a.job_id WHERE l.tenant_id=$1 AND j.build_id=$2 AND a.id=$3
             ORDER BY l.id DESC LIMIT 8",
            params![
                candidate.tenant_id,
                candidate.build_id,
                candidate.attempt_id
            ],
        )
        .await?)
    }

    pub(crate) async fn admit_acp(&self, input: Admission<'_>) -> Result<StartReply> {
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        let run = input.grant.run_id;
        let c = input.candidate;
        if !lock_acp_scope(&mut tx, c.tenant_id, c.build_id, run, true).await? {
            return Ok(unavailable("attempt_not_eligible"));
        }
        let existing: Option<Value> = sql::optional_scalar(
            &mut tx,
            "SELECT to_jsonb(d) FROM acp_diagnostic_tasks d WHERE run_id=$1",
            params![run],
        )
        .await?;
        if let Some(row) = existing {
            return replay(
                serde_json::from_value(row)?,
                input.grant,
                input.request_id,
                input.request_digest,
            );
        }
        if !lock_acp_session(&mut tx, c.node_id, c.startup_id, c.control_session, None).await? {
            return Ok(unavailable("adapter_unavailable"));
        }
        let current: Option<Value> =
            sql::optional_scalar(&mut tx, CANDIDATES, params![run, c.attempt_id]).await?;
        let Some(current) = current
            .map(serde_json::from_value::<Candidate>)
            .transpose()?
        else {
            return Ok(unavailable("attempt_not_eligible"));
        };
        let now = chrono::Utc::now().timestamp_millis();
        if current.control_session != c.control_session
            || current.startup_id != c.startup_id
            || current.source_digest != c.source_digest
            || current.node_id != c.node_id
            || now >= input.grant.lease_until_ms
            || current.ready_adapter(now) != Some(input.adapter)
            || now >= input.deadline
        {
            return Ok(unavailable("adapter_unavailable"));
        }
        let id = Uuid::new_v4();
        let inserted = sql::execute(
            &mut tx,
            "INSERT INTO acp_diagnostic_tasks (
                id,tenant_id,run_id,build_id,attempt_id,node_id,startup_id,control_session,
                grant_id,generation,execution_uid,request_id,request_digest,adapter_id,
                source_digest,input_digest,input_ciphertext,deadline_ms)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
             ON CONFLICT DO NOTHING",
            params![
                id,
                c.tenant_id,
                run,
                c.build_id,
                c.attempt_id,
                c.node_id,
                c.startup_id,
                c.control_session,
                Uuid::new_v4(),
                input.grant.generation,
                &input.grant.execution_uid,
                input.request_id,
                input.request_digest,
                input.adapter,
                &c.source_digest,
                input.input_digest,
                input.ciphertext,
                input.deadline
            ],
        )
        .await?;
        tx.commit().await?;
        if inserted == 0 {
            return Ok(unavailable("node_busy"));
        }
        Ok(StartReply::Task(DiagnosticStatus {
            task_id: id,
            state: DiagnosticState::Queued,
            deadline_ms: input.deadline,
            reason: None,
            result: None,
        }))
    }

    pub(crate) async fn acp_task(&self, id: Uuid) -> Result<Option<Task>> {
        let row: Option<Value> = sql::optional_scalar(
            &mut self.pool.clone(),
            "SELECT to_jsonb(d) FROM acp_diagnostic_tasks d WHERE id=$1",
            params![id],
        )
        .await?;
        Ok(row.map(serde_json::from_value).transpose()?)
    }

    pub(crate) async fn pending_acp(&self, owner: Uuid, limit: i64) -> Result<Vec<Task>> {
        let rows: Vec<Value> = sql::scalars(&mut self.pool.clone(),
            "SELECT to_jsonb(d) FROM acp_diagnostic_tasks d JOIN nodes n ON n.id=d.node_id
             WHERE d.slot_released_at IS NULL AND n.connection_owner=$1
               AND n.active_session=d.control_session
               AND (d.finished_at IS NULL OR d.expires_at_ms>floor(extract(epoch FROM clock_timestamp())*1000)::bigint-120000)
             ORDER BY d.finished_at NULLS FIRST,d.expires_at_ms,d.id LIMIT $2",
            params![owner,limit]).await?;
        Ok(rows
            .into_iter()
            .map(serde_json::from_value)
            .collect::<serde_json::Result<_>>()?)
    }

    pub(crate) async fn reap_acp(&self, now: i64) -> Result<()> {
        sql::execute(
            &mut self.pool.clone(),
            "WITH observed AS (
                SELECT d.id,
                    d.deadline_ms<=$1 OR (d.expires_at_ms>0 AND d.expires_at_ms<=$1) AS expired,
                    n.active_session IS DISTINCT FROM d.control_session
                        OR n.connection_owner IS NULL AS disconnected,
                    d.expires_at_ms=0 OR (
                        n.connection_owner IS NOT NULL
                        AND n.diagnostics #>> '{acp,control_session}'=n.active_session::text
                        AND n.diagnostics #>> '{acp,startup_id}'=n.startup_id::text
                        AND n.diagnostics #> '{acp,observed_at_ms}'
                            BETWEEN to_jsonb(greatest($1-30000,d.expires_at_ms)+1) AND to_jsonb($1)
                        AND jsonb_path_exists(n.diagnostics,
                            '$.acp.adapters[*] ? (@.state == \"ready\" && @.free_slots == 1)')
                    ) AS cleaned
                FROM acp_diagnostic_tasks d JOIN nodes n ON n.id=d.node_id
                WHERE d.slot_released_at IS NULL
                FOR UPDATE OF d SKIP LOCKED
             )
             UPDATE acp_diagnostic_tasks d SET
                state=CASE WHEN d.finished_at IS NOT NULL THEN d.state
                    WHEN o.expired THEN 'timed_out' ELSE 'unavailable' END,
                reason=CASE WHEN d.finished_at IS NOT NULL THEN d.reason
                    WHEN o.expired THEN 'timed_out' ELSE 'disconnect' END,
                input_ciphertext=NULL,finished_at=coalesce(d.finished_at,clock_timestamp()),
                slot_released_at=CASE WHEN o.cleaned THEN clock_timestamp() END
             FROM observed o WHERE d.id=o.id AND (
                (d.finished_at IS NULL AND (o.expired OR o.disconnected))
                OR (d.finished_at IS NOT NULL AND o.cleaned)
             )",
            params![now],
        )
        .await?;
        Ok(())
    }

    pub(crate) async fn expire_acp(&self, id: Uuid, reason: &str) -> Result<()> {
        sql::execute(&mut self.pool.clone(),
            "UPDATE acp_diagnostic_tasks SET state='canceled',reason=$2,input_ciphertext=NULL,
                finished_at=clock_timestamp(),slot_released_at=CASE WHEN expires_at_ms=0 THEN clock_timestamp() END
             WHERE id=$1 AND finished_at IS NULL", params![id,reason]).await?;
        Ok(())
    }

    pub(crate) async fn extend_acp(&self, task: &Task, owner: Uuid, expires: i64) -> Result<bool> {
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        if !lock_acp_scope(&mut tx, task.tenant_id, task.build_id, task.run_id, false).await?
            || !lock_acp_session(
                &mut tx,
                task.node_id,
                task.startup_id,
                task.control_session,
                Some(owner),
            )
            .await?
        {
            return Ok(false);
        }
        let active: Option<Uuid> = sql::optional_scalar(
            &mut tx,
            "SELECT id FROM acp_diagnostic_tasks
             WHERE id=$1 AND finished_at IS NULL AND slot_released_at IS NULL FOR UPDATE",
            params![task.id],
        )
        .await?;
        if active.is_none()
            || !current_candidate(&mut tx, task).await?
            || expires <= chrono::Utc::now().timestamp_millis()
        {
            return Ok(false);
        }
        let changed = sql::execute(
            &mut tx,
            "UPDATE acp_diagnostic_tasks SET expires_at_ms=$2
             WHERE id=$1 AND expires_at_ms<=$2 AND $2<=deadline_ms
               AND (expires_at_ms=0 OR expires_at_ms>extract(epoch FROM clock_timestamp())*1000)",
            params![task.id, expires],
        )
        .await?;
        tx.commit().await?;
        Ok(changed == 1)
    }

    pub(crate) async fn commit_acp_update(
        &self,
        update: &TaskUpdate,
        authorized_until: Option<i64>,
    ) -> Result<()> {
        let g = &update.grant;
        let Some(scope) = self.acp_task(g.task_id).await? else {
            return Ok(());
        };
        if scope.grant(g.expires_at_ms) != *g {
            return Ok(());
        }
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        if !lock_acp_scope(
            &mut tx,
            scope.tenant_id,
            scope.build_id,
            scope.run_id,
            false,
        )
        .await?
            || !lock_acp_session(&mut tx, g.node_id, g.startup_id, g.control_session, None).await?
        {
            return Ok(());
        }
        let row: Option<Value> = sql::optional_scalar(
            &mut tx,
            "SELECT to_jsonb(d) FROM acp_diagnostic_tasks d WHERE d.id=$1 FOR UPDATE",
            params![g.task_id],
        )
        .await?;
        let Some(row) = row else {
            return Ok(());
        };
        let task: Task = serde_json::from_value(row)?;
        if task.grant(g.expires_at_ms) != *g
            || g.expires_at_ms > task.expires_at_ms
            || task.expires_at_ms == 0
        {
            return Ok(());
        }
        let digest = crate::crypto::hash(serde_json::to_vec(update)?);
        if update.sequence <= task.sequence {
            ensure!(
                update.sequence != task.sequence || task.update_digest.as_deref() == Some(&digest),
                "conflicting diagnostic update"
            );
            return Ok(());
        }
        let finished = update.state != DiagnosticState::Running;
        let accept = if let Some(until) = authorized_until {
            !task.terminal()
                && current_candidate(&mut tx, &task).await?
                && chrono::Utc::now().timestamp_millis() < until.min(g.expires_at_ms)
        } else {
            false
        };
        if !accept && !finished {
            return Ok(());
        }
        let status = if accept {
            update.state
        } else if task.terminal() {
            task.state
        } else {
            DiagnosticState::Canceled
        };
        let reason = if accept {
            update.reason.as_deref()
        } else {
            Some("authorization_expired")
        };
        let finalize = finished && !task.terminal();
        let status = serde_json::to_value(status)?;
        sql::execute(&mut tx,
            "UPDATE acp_diagnostic_tasks SET state=$2,sequence=$3,update_digest=$4,
                started_at=CASE WHEN $10 THEN coalesce(started_at,clock_timestamp()) ELSE started_at END,
                finished_at=CASE WHEN $5 THEN coalesce(finished_at,clock_timestamp()) ELSE finished_at END,
                input_ciphertext=CASE WHEN $5 THEN NULL ELSE input_ciphertext END,
                reason=CASE WHEN $5 THEN $7 ELSE reason END,
                result=CASE WHEN $6 THEN $8 ELSE result END,
                slot_released_at=CASE WHEN $9 THEN coalesce(slot_released_at,clock_timestamp()) ELSE slot_released_at END
             WHERE id=$1",
            params![task.id,status.as_str(),update.sequence as i64,digest,
                finalize,accept,reason,update.result.as_ref().map(serde_json::to_value).transpose()?,
                update.cleaned_up,accept && (update.sequence==2 || !finished)]).await?;
        tx.commit().await?;
        Ok(())
    }
}

async fn lock_acp_scope(
    tx: &mut toasty::db::Transaction<'_>,
    tenant: Uuid,
    build: Uuid,
    run: Uuid,
    admitting: bool,
) -> Result<bool> {
    let project: Option<Uuid> = sql::optional_scalar(
        tx,
        "SELECT project_id FROM builds WHERE id=$1 AND tenant_id=$2",
        params![build, tenant],
    )
    .await?;
    let Some(project) = project else {
        return Ok(false);
    };
    // 沿用源码准入的父级锁顺序，等待结束后以新快照复核策略。
    let build_lock = if admitting {
        "SELECT id FROM builds WHERE id=$1 FOR UPDATE"
    } else {
        "SELECT id FROM builds WHERE id=$1 FOR SHARE"
    };
    for (query, id) in [
        ("SELECT id FROM tenants WHERE id=$1 FOR SHARE", tenant),
        ("SELECT id FROM projects WHERE id=$1 FOR SHARE", project),
        (build_lock, build),
        ("SELECT id FROM planning_runs WHERE id=$1 FOR SHARE", run),
    ] {
        if sql::optional_scalar::<Uuid>(tx, query, params![id])
            .await?
            .is_none()
        {
            return Ok(false);
        }
    }
    Ok(true)
}

async fn lock_acp_session(
    tx: &mut toasty::db::Transaction<'_>,
    node_id: Uuid,
    startup_id: Uuid,
    session: Uuid,
    owner: Option<Uuid>,
) -> Result<bool> {
    let node: Option<Uuid> = sql::optional_scalar(
        tx,
        "SELECT id FROM nodes WHERE id=$1 AND active_session=$2 AND startup_id=$3
          AND connection_owner IS NOT NULL AND ($4::uuid IS NULL OR connection_owner=$4)
          FOR SHARE",
        params![node_id, session, startup_id, owner],
    )
    .await?;
    Ok(node.is_some())
}

async fn current_candidate(tx: &mut toasty::db::Transaction<'_>, task: &Task) -> Result<bool> {
    let candidate: Option<Value> =
        sql::optional_scalar(tx, CANDIDATES, params![task.run_id, task.attempt_id]).await?;
    Ok(candidate
        .map(serde_json::from_value::<Candidate>)
        .transpose()?
        .is_some_and(|candidate| candidate.same_task(task)))
}
