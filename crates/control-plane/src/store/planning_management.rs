//! [INPUT]: 依赖模型配置、主体规划记录、版本状态与项目读写权限。
//! [OUTPUT]: 在草稿版本校验回答和补充的运行身份。历史排除本地核验，标记可预览的活动运行。
//! [POS]: 控制台规划管理与 Coordinator 审计查询的业务边界。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::ControlStore;
use super::dto;
use super::models::ModelProfile;
use crate::{
    auth::Auth,
    crypto,
    error::{ApiError, Result},
};
use artifactory_database::{params, sql};
use serde_json::{Value, json};
use toasty::stmt::Type;

use uuid::Uuid;

use serde::Deserialize;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProfileInput {
    pub(crate) name: String,
    pub(crate) api: String,
    pub(crate) base_url: String,
    pub(crate) model: String,
    #[serde(default)]
    pub(crate) api_key: String,
    #[serde(default = "object")]
    pub(crate) parameters: Value,
    #[serde(default = "yes")]
    pub(crate) enabled: bool,
    #[serde(default)]
    pub(crate) is_default: bool,
    #[serde(default = "calls")]
    pub(crate) max_calls: i32,
    #[serde(default = "timeout")]
    pub(crate) timeout_seconds: i32,
}

fn object() -> Value {
    json!({})
}

fn yes() -> bool {
    true
}

fn calls() -> i32 {
    20
}

fn timeout() -> i32 {
    600
}

impl ControlStore {
    pub(crate) async fn conversation_context(&self, build: Uuid) -> anyhow::Result<Value> {
        let project: Uuid = sql::scalar(
            &mut self.pool.clone(),
            "SELECT project_id FROM builds WHERE id=$1 AND workspace_id=$2",
            params![build, self.workspace()?],
        )
        .await?;
        let runs: Vec<Value> = sql::scalars(
            &mut self.pool.clone(),
            "SELECT jsonb_build_object('run_id',r.id,'purpose',r.purpose,
                'preview',r.state IN ('queued','leased') AND r.purpose IN ('initial','revision','clarification')
                    AND b.status IN ('planning','replanning') AND NOT b.cancel_requested)
             FROM planning_runs r JOIN builds b ON b.id=r.build_id
             WHERE r.build_id=$1 AND NOT r.control_verification ORDER BY r.created_at,r.id",
            params![build],
        ).await?;
        Ok(json!({"project_id":project,"runs":runs}))
    }

    pub async fn model_profiles(&self) -> Result<Vec<dto::ModelProfile>> {
        Ok(sql::scalars(&mut self.pool.clone(), "SELECT (to_jsonb(m)-'key_ciphertext') || jsonb_build_object('has_key',key_ciphertext<>'','api_key','********') FROM model_profiles m WHERE workspace_id=$1 ORDER BY created_at", params![self.workspace()?]).await?)
    }

    pub async fn model_options(&self) -> Result<Vec<dto::ModelOption>> {
        Ok(sql::scalars(&mut self.pool.clone(), "SELECT jsonb_build_object('id',id,'name',name,'enabled',enabled) FROM model_profiles WHERE enabled AND workspace_id=$1 ORDER BY name", params![self.workspace()?]).await?)
    }

    pub async fn save_model_profile(
        &self,
        master_key: &[u8; 32],
        id: Uuid,
        input: ProfileInput,
        update: bool,
    ) -> Result<()> {
        let mut tx_db = self.pool.clone();
        let mut tx = tx_db.transaction().await?;
        sql::execute(
            &mut tx,
            "SELECT pg_advisory_xact_lock(hashtextextended($1,92))",
            params![self.workspace()?.to_string()],
        )
        .await?;
        if input.is_default {
            sql::execute(
                &mut tx,
                "UPDATE model_profiles SET is_default=false WHERE workspace_id=$1 AND is_default",
                params![self.workspace()?],
            )
            .await?;
        }
        let mut existing = if update {
            Some(ModelProfile::get_by_id(&mut tx, id).await?)
        } else {
            None
        };
        let ciphertext = if input.api_key.is_empty() || input.api_key == "********" {
            if !update {
                return Err(ApiError::BadRequest("model API key is required".into()));
            }
            existing
                .as_ref()
                .ok_or(ApiError::NotFound)?
                .key_ciphertext
                .clone()
        } else {
            crypto::seal(master_key, input.api_key.as_bytes())?
        };
        if let Some(profile) = existing.as_mut() {
            profile
                .update()
                .name(input.name)
                .api(input.api)
                .base_url(input.base_url.trim_end_matches('/'))
                .model(input.model)
                .key_ciphertext(ciphertext)
                .parameters(toasty::Json(input.parameters))
                .enabled(input.enabled)
                .is_default(input.is_default)
                .max_calls(input.max_calls)
                .timeout_seconds(input.timeout_seconds)
                .revision(toasty::stmt::increment())
                .exec(&mut tx)
                .await?;
        } else {
            ModelProfile::create()
                .workspace_id(self.workspace()?)
                .id(id)
                .name(input.name)
                .api(input.api)
                .base_url(input.base_url.trim_end_matches('/'))
                .model(input.model)
                .key_ciphertext(ciphertext)
                .parameters(toasty::Json(input.parameters))
                .enabled(input.enabled)
                .is_default(input.is_default)
                .max_calls(input.max_calls)
                .timeout_seconds(input.timeout_seconds)
                .exec(&mut tx)
                .await?;
        }
        tx.commit().await?;
        Ok(())
    }

    pub async fn delete_model_profile(&self, id: Uuid) -> Result<()> {
        super::models::ModelProfile::filter(super::models::ModelProfile::fields().id().eq(id))
            .delete()
            .exec(&mut self.pool.clone())
            .await?;
        Ok(())
    }

    pub async fn model_snapshot(
        &self,
        id: Option<Uuid>,
        workspace: Uuid,
    ) -> anyhow::Result<Option<Value>> {
        Ok(sql::optional_scalar(&mut self.pool.clone(), "SELECT to_jsonb(m) FROM model_profiles m WHERE workspace_id=$2 AND enabled AND (($1::uuid IS NOT NULL AND id=$1) OR ($1::uuid IS NULL AND is_default)) LIMIT 1", params![id,workspace]).await?)
    }

    async fn planning_draft(
        &self,
        tx: &mut toasty::db::Transaction<'_>,
        build: Uuid,
        auth: &Auth,
    ) -> Result<(Uuid, Uuid)> {
        let workspace = self.workspace()?;
        if auth.workspace_id != workspace {
            return Err(ApiError::Forbidden);
        }
        let project: Uuid = sql::optional_scalar(
            tx,
            "SELECT b.project_id FROM builds b WHERE b.id=$1 AND b.workspace_id=$2",
            params![build, workspace],
        )
        .await?
        .ok_or(ApiError::NotFound)?;
        auth.project(project, "build")?;
        sql::execute(tx, "SELECT require_active_project($1)", params![project]).await?;
        let draft: Uuid = sql::optional_scalar(
            tx,
            "SELECT r.id FROM releases r JOIN builds b ON b.release_id=r.id
             WHERE b.id=$1 AND r.status='draft' FOR SHARE OF r",
            params![build],
        )
        .await?
        .ok_or_else(|| ApiError::Conflict("release is sealed".into()))?;
        Ok((project, draft))
    }

    pub async fn clarify_build(
        &self,
        id: Uuid,
        answer: &str,
        run: Option<Uuid>,
        auth: &Auth,
    ) -> Result<()> {
        let mut tx_db = self.pool.clone();
        let mut tx = tx_db.transaction().await?;
        let (project, draft) = self.planning_draft(&mut tx, id, auth).await?;
        let row = sql::record(
            &mut tx,
            "SELECT status,cancel_requested,planning_context,clarification FROM builds
             WHERE id=$1 AND project_id=$2 AND release_id=$3 FOR UPDATE",
            params![id, project, draft],
            &[
                ("status", Type::String),
                ("cancel_requested", Type::Bool),
                ("planning_context", Type::String),
                ("clarification", Type::String),
            ],
        )
        .await?;
        let prompt: Value = row
            .decode::<Option<Value>>("clarification")?
            .unwrap_or_default();
        if row.decode::<String>("status")? != "needs_input"
            || row.decode::<bool>("cancel_requested")?
            || run.is_some_and(|id| prompt["run_id"] != json!(id))
        {
            return Err(ApiError::Conflict("planning question changed".into()));
        }
        let previous = sql::record(
            &mut tx,
            "SELECT model_config,failed_targets FROM planning_runs
             WHERE build_id=$1 AND purpose IN ('initial','revision','clarification')
             ORDER BY created_at DESC,id DESC LIMIT 1",
            params![id],
            &[
                ("model_config", Type::String),
                ("failed_targets", Type::List(Box::new(Type::String))),
            ],
        )
        .await?;
        let mut context: Value = row.decode("planning_context")?;
        if !context["clarifications"].is_array() {
            context["clarifications"] = json!([]);
        }
        // 下一轮只读取问题和已确认的回答，候选项留在原提案。
        context["clarifications"]
            .as_array_mut()
            .unwrap()
            .push(json!({"question":{"question":prompt["question"]},"answer":answer}));
        super::models::PlanningRun::create()
            .id(Uuid::new_v4())
            .build_id(id)
            .purpose("clarification")
            .model_config(toasty::Json(
                (previous.decode::<Value>("model_config")?).clone(),
            ))
            .failed_targets(previous.decode::<Vec<String>>("failed_targets")?)
            .exec(&mut tx)
            .await?;
        sql::execute(&mut tx, "UPDATE builds SET planning_context=$2,clarification=NULL,status=CASE WHEN current_plan_id IS NULL THEN 'planning' ELSE 'replanning' END WHERE id=$1", params![id, context]).await?;
        tx.commit().await?;
        Ok(())
    }

    pub(crate) async fn supplement_planning(
        &self,
        build: Uuid,
        run: Uuid,
        message: &str,
        auth: &Auth,
    ) -> Result<Uuid> {
        if message.trim().is_empty() || message.len() > 8000 {
            return Err(ApiError::BadRequest(
                "planning message must be 1..8000 bytes".into(),
            ));
        }
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        let (project, draft) = self.planning_draft(&mut tx, build, auth).await?;
        let workspace = auth.workspace_id;
        // 提案也先锁构建再锁运行。迟到的补充不能替换已经开始的下一轮。
        let active: Option<Uuid> = sql::optional_scalar(
            &mut tx,
            "SELECT id FROM builds WHERE id=$1 AND workspace_id=$2 AND project_id=$3
             AND NOT cancel_requested AND status IN ('planning','replanning')
             AND source_manifest_id IS NOT NULL AND release_id=$4 FOR UPDATE",
            params![build, workspace, project, draft],
        )
        .await?;
        let stale = || ApiError::Conflict("planning run changed".into());
        active.ok_or_else(stale)?;
        let canceled = sql::execute(
            &mut tx,
            "UPDATE planning_runs SET state='canceled',finished_at=clock_timestamp()
             WHERE build_id=$1 AND id=$2 AND state IN ('queued','leased')
             AND purpose IN ('initial','revision','clarification')
             AND (deadline_at IS NULL OR deadline_at>clock_timestamp())",
            params![build, run],
        )
        .await?;
        if canceled != 1 {
            return Err(stale());
        }
        let next = Uuid::new_v4();
        let supplement = json!([{"kind":"supplement","answer":message,"run_id":next}]);
        sql::execute(
            &mut tx,
            "UPDATE builds SET planning_context=jsonb_set(planning_context,'{clarifications}',
             (CASE WHEN jsonb_typeof(planning_context->'clarifications')='array'
                THEN planning_context->'clarifications' ELSE '[]'::jsonb END) || $2::jsonb) WHERE id=$1",
            params![build, supplement],
        ).await?;
        // 沿用原规划目的，保留预检和失败诊断的准入条件。触发器投递取消和创建意图。
        sql::execute(
            &mut tx,
            "INSERT INTO planning_runs(id,build_id,purpose,model_config,failed_targets,created_at)
             SELECT $2,build_id,purpose,model_config,failed_targets,clock_timestamp()
             FROM planning_runs WHERE id=$1",
            params![run, next],
        )
        .await?;
        sql::execute(
            &mut tx,
            "INSERT INTO audit_events(workspace_id,actor,action,resource_id,details)
             VALUES($1,$2,'planning_supplemented',$3,$4)",
            params![
                workspace,
                auth.user_id.to_string(),
                build.to_string(),
                json!({"previous_run_id":run,"run_id":next})
            ],
        )
        .await?;
        tx.commit().await?;
        Ok(next)
    }

    pub async fn plans(&self, id: Uuid, auth: &Auth) -> Result<dto::BuildPlans> {
        let project: Uuid = sql::scalar(
            &mut self.pool.clone(),
            "SELECT project_id FROM builds WHERE id=$1",
            params![id],
        )
        .await?;
        auth.project(project, "read")?;
        let plans: Vec<dto::PlanRevision> = sql::scalars(
            &mut self.pool.clone(),
            "SELECT to_jsonb(p) FROM plan_revisions p WHERE build_id=$1 ORDER BY revision",
            params![id],
        )
        .await?;
        let runs:Vec<dto::PlanningRun>=sql::scalars(&mut self.pool.clone(), "SELECT to_jsonb(r)-'model_config'-'lease_hash' FROM planning_runs r WHERE build_id=$1 AND NOT control_verification ORDER BY created_at", params![id]).await?;
        let events:Vec<dto::PlanningEvent>=sql::scalars(&mut self.pool.clone(), "SELECT to_jsonb(e) FROM planning_events e JOIN planning_runs r ON r.id=e.run_id WHERE r.build_id=$1 ORDER BY e.id DESC LIMIT 300", params![id]).await?;
        Ok(dto::BuildPlans {
            plans,
            runs,
            events,
        })
    }
}
