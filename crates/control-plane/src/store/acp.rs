//! [INPUT]: 依赖固定源码、失败尝试、工作空间策略及当前设备会话。
//! [OUTPUT]: 查询原生任务资格，持久化单槽工单和测量回执。
//! [POS]: 锁定当前授权范围，再提交 ACP 工单变更。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{
    ControlStore,
    acp_candidates::{candidate_row, own_candidate},
    acp_maintenance,
};
use anyhow::{Result, ensure};
use artifactory_database::{params, sql};
use artifactory_emissary_protocol::{
    acp::{DiagnosticState, DiagnosticStatus, StartReply, TaskGrant, TaskUpdate},
    acp_capabilities::{AcpObservation, AdapterCatalog, AdapterState},
    maintenance::{Action, Receipt},
    source_trial::{SourceTrialInput, SourceTrialObservation},
};
use artifactory_planning_protocol::PlanningGrant;
use serde::Deserialize;
use serde_json::Value;
use std::collections::BTreeMap;
use uuid::Uuid;

#[derive(Clone, Copy, Default)]
pub(crate) enum TaskKind<'a> {
    #[default]
    Diagnostic,
    Preflight,
    Trial(&'a SourceTrialInput),
    Maintenance(&'a Action),
}

impl TaskKind<'_> {
    fn diagnostic(self) -> bool {
        matches!(self, Self::Diagnostic)
    }
}

#[derive(Deserialize)]
pub(crate) struct Candidate {
    pub workspace_id: Uuid,
    pub build_id: Uuid,
    pub attempt_id: Option<Uuid>,
    pub target: String,
    pub node_id: Uuid,
    pub startup_id: Uuid,
    pub control_session: Uuid,
    pub source_digest: String,
    pub tools: Value,
    catalog: Value,
    observation: Value,
    model_origins: Value,
    default_model_url: Option<String>,
    adapter_priority: Value,
    #[serde(default)]
    preflight_adapters: Option<Vec<String>>,
    #[serde(default)]
    trial_adapters: Option<Vec<String>>,
    #[serde(default)]
    trial_recipes: Value,
    pub(super) base_plan_sha256: Option<String>,
    #[serde(default)]
    maintenance_actions: Value,
    #[serde(default)]
    project_id: Option<Uuid>,
}

impl Candidate {
    pub fn supports_source_trial(&self) -> bool {
        self.base_plan_sha256.is_some()
            && self
                .trial_recipes
                .as_object()
                .is_some_and(|recipes| !recipes.is_empty())
            && self
                .trial_adapters
                .as_ref()
                .is_some_and(|adapters| !adapters.is_empty())
    }

    pub fn scope_task(&mut self, kind: TaskKind<'_>) -> bool {
        match kind {
            TaskKind::Trial(trial) => {
                if self.preflight_adapters.is_none() {
                    self.preflight_adapters = Some(self.trial_adapters.clone().unwrap_or_default());
                }
                self.trial_recipes[&trial.recipe] == trial.recipe_sha256
                    && trial.revision.as_ref().is_none_or(|revision| {
                        self.base_plan_sha256.as_deref() == Some(&revision.base_plan_sha256)
                    })
            }
            TaskKind::Maintenance(action) => self.project_id.is_some_and(|project| {
                action.valid_for(project)
                    && serde_json::to_value(action).is_ok_and(|action| {
                        self.maintenance_actions
                            .as_array()
                            .is_some_and(|actions| actions.contains(&action))
                    })
            }),
            _ => true,
        }
    }
    pub fn adapter_allowed(&self, id: &str) -> bool {
        if self
            .preflight_adapters
            .as_ref()
            .is_some_and(|adapters| !adapters.iter().any(|adapter| adapter == id))
        {
            return false;
        }
        let Some(adapter) = self.catalog["adapters"]
            .as_array()
            .and_then(|list| list.iter().find(|item| item["id"] == id))
        else {
            return false;
        };
        crate::node_query::adapter_in_priority(&self.adapter_priority, id)
            && serde_json::from_value::<Vec<String>>(adapter["model_origins"].clone()).is_ok_and(
                |origins| {
                    super::acp_model::model_origin_allowed(
                        id,
                        &origins,
                        &self.model_origins,
                        self.default_model_url.as_deref(),
                    )
                },
            )
    }

    pub fn ready_adapter(&self, now: i64) -> Option<&str> {
        let catalog: AdapterCatalog = serde_json::from_value(self.catalog.clone()).ok()?;
        let observation: AcpObservation = serde_json::from_value(self.observation.clone()).ok()?;
        if !observation.is_current(now, self.startup_id, self.control_session) {
            return None;
        }
        let ready = |id: &str| {
            self.adapter_allowed(id)
                && observation.adapters.iter().any(|health| {
                    health.id == id && health.state == AdapterState::Ready && health.free_slots == 1
                })
        };
        if let Some(priority) = self
            .adapter_priority
            .as_array()
            .filter(|ids| !ids.is_empty())
        {
            return priority
                .iter()
                .filter_map(Value::as_str)
                .find(|id| ready(id));
        }
        // 观测值用于筛选。返回的标识借用设备上报目录。
        self.catalog["adapters"]
            .as_array()?
            .iter()
            .filter_map(|adapter| adapter["id"].as_str())
            .find(|id| catalog.adapters.iter().any(|adapter| adapter.id == *id) && ready(id))
    }

    pub fn same_task(&self, task: &Task) -> bool {
        self.workspace_id == task.workspace_id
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
    pub workspace_id: Uuid,
    pub build_id: Uuid,
    pub run_id: Uuid,
    pub generation: i64,
    pub execution_uid: String,
    pub attempt_id: Option<Uuid>,
    pub preflight_target: Option<String>,
    pub source_trial: Option<SourceTrialInput>,
    pub source_trial_observation: Option<SourceTrialObservation>,
    pub maintenance: Option<Action>,
    maintenance_observation: Option<Receipt>,
    preflight_observation:
        Option<BTreeMap<String, artifactory_emissary_protocol::operations::ProbeReport>>,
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
    pub fn kind(&self) -> TaskKind<'_> {
        if let Some(trial) = &self.source_trial {
            TaskKind::Trial(trial)
        } else if let Some(action) = &self.maintenance {
            TaskKind::Maintenance(action)
        } else if self.preflight_target.is_some() {
            TaskKind::Preflight
        } else {
            TaskKind::Diagnostic
        }
    }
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
            preflight_observation: self.preflight_observation.clone(),
            source_trial_observation: self.source_trial_observation.clone(),
            maintenance_observation: self.maintenance_observation.clone(),
        }
    }

    pub fn belongs_to(&self, grant: &PlanningGrant) -> bool {
        self.run_id == grant.run_id
            && self.generation == grant.generation
            && self.execution_uid == grant.execution_uid
    }
}

pub(crate) struct Admission<'a> {
    pub kind: TaskKind<'a>,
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
    Ok(StartReply::Task(Box::new(task.status())))
}

impl ControlStore {
    pub(crate) async fn acp_replay(
        &self,
        grant: &PlanningGrant,
        request: Uuid,
        digest: &str,
        preflight: bool,
    ) -> Result<Option<StartReply>> {
        if preflight
            && let Some(reply) =
                acp_maintenance::lookup(&mut self.pool.clone(), grant, request, Some(digest))
                    .await?
        {
            return Ok(Some(reply));
        }
        let row: Option<Value> = sql::optional_scalar(
            &mut self.pool.clone(),
            "SELECT to_jsonb(d) FROM acp_diagnostic_tasks d WHERE run_id=$1
              AND ((NOT $2 AND attempt_id IS NOT NULL AND source_trial IS NULL)
                OR ($2 AND (preflight_target IS NOT NULL OR source_trial IS NOT NULL)
                    AND generation=$3 AND request_id=$4))",
            params![grant.run_id, preflight, grant.generation, request],
        )
        .await?;
        row.map(|row| replay(serde_json::from_value(row)?, grant, request, digest))
            .transpose()
    }

    pub(crate) async fn acp_logs(&self, candidate: &Candidate) -> Result<Vec<String>> {
        Ok(sql::scalars(
            &mut self.pool.clone(),
            "SELECT l.object_key FROM log_chunks l JOIN attempts a ON a.id=l.attempt_id
             JOIN jobs j ON j.id=a.job_id WHERE l.workspace_id=$1 AND j.build_id=$2 AND a.id=$3
             ORDER BY l.id DESC LIMIT 8",
            params![
                candidate.workspace_id,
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
        let preflight_target = c.attempt_id.is_none().then_some(c.target.as_str());
        if matches!(input.kind, TaskKind::Maintenance(_)) {
            acp_maintenance::serialize(&mut tx, c.build_id).await?;
        }
        if !lock_acp_scope(&mut tx, c.workspace_id, c.build_id, run, true).await? {
            return Ok(unavailable("attempt_not_eligible"));
        }
        if !input.kind.diagnostic()
            && let Some(reply) = acp_maintenance::lookup(
                &mut tx,
                input.grant,
                input.request_id,
                Some(input.request_digest),
            )
            .await?
        {
            return Ok(reply);
        }
        let existing: Option<Value> = sql::optional_scalar(
            &mut tx,
            "SELECT to_jsonb(d) FROM acp_diagnostic_tasks d WHERE run_id=$1
              AND ((NOT $2 AND attempt_id IS NOT NULL AND source_trial IS NULL)
                OR ($2 AND (preflight_target IS NOT NULL OR source_trial IS NOT NULL)
                    AND generation=$3 AND request_id=$4))",
            params![
                run,
                !input.kind.diagnostic(),
                input.grant.generation,
                input.request_id
            ],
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
        // 正式 build 的准入使用同一设备行锁。锁后重读活跃 attempt。
        if matches!(input.kind, TaskKind::Maintenance(_)) {
            sql::execute(
                &mut tx,
                "SELECT id FROM nodes WHERE id=$1 FOR UPDATE",
                params![c.node_id],
            )
            .await?;
        }
        if !lock_acp_session(&mut tx, c.node_id, c.startup_id, c.control_session, None).await? {
            return Ok(unavailable("adapter_unavailable"));
        }
        if !input.kind.diagnostic() {
            let count: i64 = sql::scalar(
                &mut tx,
                "SELECT (SELECT count(*) FROM acp_diagnostic_tasks WHERE run_id=$1
                    AND (preflight_target IS NOT NULL OR source_trial IS NOT NULL))
                    + (SELECT count(*) FROM acp_maintenance_requests WHERE run_id=$1)",
                params![run],
            )
            .await?;
            if count >= 8 {
                return Ok(unavailable("preflight_budget_exhausted"));
            }
        }
        let Some(current) = candidate_row(
            &mut tx,
            run,
            c.node_id,
            c.attempt_id,
            &c.target,
            input.kind,
            true,
        )
        .await?
        else {
            return Ok(unavailable("attempt_not_eligible"));
        };
        let now = chrono::Utc::now().timestamp_millis();
        if current.control_session != c.control_session
            || current.startup_id != c.startup_id
            || current.source_digest != c.source_digest
            || current.node_id != c.node_id
            || now >= input.grant.lease_until_ms
            || now >= input.deadline
        {
            return Ok(unavailable("adapter_unavailable"));
        }
        if let Some(status) = acp_maintenance::attach(&mut tx, &input, &current, now).await? {
            tx.commit().await?;
            return Ok(StartReply::Task(Box::new(status)));
        }
        if current.ready_adapter(now) != Some(input.adapter) {
            return Ok(unavailable("adapter_unavailable"));
        }
        let id = Uuid::new_v4();
        let (trial, maintenance) = match input.kind {
            TaskKind::Trial(trial) => (Some(serde_json::to_value(trial)?), None),
            TaskKind::Maintenance(action) => (None, Some(serde_json::to_value(action)?)),
            _ => (None, None),
        };
        let inserted = sql::execute(
            &mut tx,
            "INSERT INTO acp_diagnostic_tasks (
                id,workspace_id,run_id,build_id,attempt_id,node_id,startup_id,control_session,
                grant_id,generation,execution_uid,request_id,request_digest,adapter_id,
                source_digest,input_digest,input_ciphertext,deadline_ms,preflight_target,source_trial,maintenance)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
             ON CONFLICT DO NOTHING",
            params![
                id,
                c.workspace_id,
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
                input.deadline,
                preflight_target,
                trial,
                maintenance
            ],
        )
        .await?;
        tx.commit().await?;
        if inserted == 0 {
            return Ok(unavailable("node_busy"));
        }
        Ok(StartReply::Task(Box::new(DiagnosticStatus {
            task_id: id,
            state: DiagnosticState::Queued,
            deadline_ms: input.deadline,
            reason: None,
            result: None,
            preflight_observation: None,
            source_trial_observation: None,
            maintenance_observation: None,
        })))
    }

    pub(crate) async fn delegated_candidate(
        &self,
        run: Uuid,
        node: Uuid,
        target: &str,
        kind: TaskKind<'_>,
    ) -> Result<Option<Candidate>> {
        let attempt = match kind {
            TaskKind::Trial(trial) => trial.revision.as_ref().map(|revision| revision.attempt_id),
            _ => None,
        };
        candidate_row(
            &mut self.pool.clone(),
            run,
            node,
            attempt,
            target,
            kind,
            true,
        )
        .await
    }

    pub(crate) async fn acp_task_eligible(&self, task: &Task) -> Result<bool> {
        current_candidate(&mut self.pool.clone(), task).await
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

    pub(crate) async fn expire_acp(&self, task: &Task, reason: &str) -> Result<bool> {
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        if task.maintenance.is_some()
            && lock_task_scope(&mut tx, task).await?
            && task.deadline_ms > chrono::Utc::now().timestamp_millis()
            && current_candidate(&mut tx, task).await?
        {
            return Ok(false);
        }
        sql::execute(&mut tx,
            "UPDATE acp_diagnostic_tasks SET state='canceled',reason=$2,input_ciphertext=NULL,
                finished_at=clock_timestamp(),slot_released_at=CASE WHEN expires_at_ms=0 THEN clock_timestamp() END
             WHERE id=$1 AND finished_at IS NULL", params![task.id,reason]).await?;
        tx.commit().await?;
        Ok(true)
    }

    pub(crate) async fn extend_acp(&self, task: &Task, owner: Uuid, expires: i64) -> Result<bool> {
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        if !lock_task_scope(&mut tx, task).await?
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
        if !lock_task_scope(&mut tx, &scope).await?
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
                preflight_observation=CASE WHEN $6 AND $2='succeeded' THEN $11 ELSE preflight_observation END,
                source_trial_observation=CASE WHEN $6 AND $2='succeeded' THEN $12 ELSE source_trial_observation END,
                maintenance_observation=CASE WHEN $6 AND $2='succeeded' THEN $13 ELSE maintenance_observation END,
                slot_released_at=CASE WHEN $9 THEN coalesce(slot_released_at,clock_timestamp()) ELSE slot_released_at END
             WHERE id=$1",
            params![task.id,status.as_str(),update.sequence as i64,digest,
                finalize,accept,reason,update.result.as_ref().map(serde_json::to_value).transpose()?,
                update.cleaned_up,accept && (update.sequence==2 || !finished),
                update.preflight_observation.as_ref().map(serde_json::to_value).transpose()?,
                update.source_trial_observation.as_ref().map(serde_json::to_value).transpose()?,
                update.maintenance_observation.as_ref().map(serde_json::to_value).transpose()?]).await?;
        tx.commit().await?;
        Ok(())
    }
}

pub(super) async fn lock_acp_scope(
    tx: &mut toasty::db::Transaction<'_>,
    workspace: Uuid,
    build: Uuid,
    run: Uuid,
    admitting: bool,
) -> Result<bool> {
    let project: Option<Uuid> = sql::optional_scalar(
        tx,
        "SELECT project_id FROM builds WHERE id=$1 AND workspace_id=$2",
        params![build, workspace],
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
        ("SELECT id FROM workspaces WHERE id=$1 FOR SHARE", workspace),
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

pub(super) async fn current_candidate(tx: &mut dyn toasty::Executor, task: &Task) -> Result<bool> {
    if own_candidate(tx, task).await? {
        return Ok(true);
    }
    if task.maintenance.is_some() {
        return acp_maintenance::has_waiter(tx, task).await;
    }
    Ok(false)
}

pub(super) async fn lock_task_scope(
    tx: &mut toasty::db::Transaction<'_>,
    task: &Task,
) -> Result<bool> {
    if task.maintenance.is_some() {
        acp_maintenance::serialize(tx, task.build_id).await?;
    }
    let locked = lock_acp_scope(tx, task.workspace_id, task.build_id, task.run_id, false).await?;
    if locked {
        acp_maintenance::lock_waiting_builds(tx, task).await?;
    }
    Ok(locked)
}
