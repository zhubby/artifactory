//! [INPUT]: 依赖项目管理员锁、密文封套和纯规则校验。
//! [OUTPUT]: 读取和保存项目触发配置，记录不可变修订。
//! [POS]: 项目配置写入边界，普通项目更新保留此配置。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::ControlStore;
use crate::{
    crypto,
    error::{ApiError, Result},
    webhooks::{matching, types::SettingsInput},
};
use artifactory_database::{params, sql};
use serde_json::{Value, json};
use uuid::Uuid;

impl ControlStore {
    pub async fn release_version_exists(&self, project: Uuid, version: &str) -> Result<bool> {
        Ok(sql::scalar(
            &mut self.pool.clone(),
            "SELECT EXISTS(SELECT 1 FROM releases WHERE project_id=$1 AND workspace_id=$2 AND version=$3)",
            params![project, self.workspace()?, version],
        )
        .await?)
    }

    pub async fn build_trigger_settings(&self, project: Uuid, public_url: &str) -> Result<Value> {
        let row: Option<Value> = sql::optional_scalar(&mut self.pool.clone(),
            "SELECT jsonb_build_object('revision',revision,'endpoint',jsonb_build_object('id',endpoint_id,'provider',provider,'repository_url',repository_url,'repository_id',repository_id,'enabled',enabled,'secret_configured',true),'rules',config->'rules') FROM project_build_triggers WHERE project_id=$1 AND workspace_id=$2",
            params![project,self.workspace()?]).await?;
        let mut value = row.unwrap_or_else(|| json!({"revision":0,"endpoint":null,"rules":[]}));
        if let Some(id) = value["endpoint"]["id"].as_str() {
            let url = format!("{}/hooks/v1/{id}", public_url.trim_end_matches('/'));
            value["endpoint"]["url"] = json!(url);
        }
        Ok(value)
    }

    pub async fn update_build_triggers(
        &self,
        project: Uuid,
        input: &SettingsInput,
        key: &[u8; 32],
    ) -> Result<()> {
        if !["github", "gitlab", "generic"].contains(&input.endpoint.provider.as_str())
            || input.rules.len() > 32
        {
            return Err(ApiError::BadRequest(
                "invalid provider or trigger rule limit".into(),
            ));
        }
        crate::source::validate_repository(&input.endpoint.repository_url)
            .map_err(|e| ApiError::BadRequest(e.to_string()))?;
        if input
            .endpoint
            .repository_id
            .as_ref()
            .is_some_and(|s| s.is_empty() || s.len() > 255)
        {
            return Err(ApiError::BadRequest("invalid repository identity".into()));
        }
        let mut ids = std::collections::BTreeSet::new();
        for rule in &input.rules {
            matching::validate_rule(rule).map_err(ApiError::BadRequest)?;
            super::releases::validate_build_contract(
                &rule.build.goal,
                &rule.build.target_requirements,
                &rule.build.targets,
            )?;
            if !rule.build.parameters.is_object()
                || rule.build.parameters.to_string().len() > 16384
                || !ids.insert(rule.id)
            {
                return Err(ApiError::BadRequest(
                    "invalid rule parameters or duplicate rule id".into(),
                ));
            }
        }
        let actor = self.scope.as_ref().ok_or(ApiError::Forbidden)?.user_id;
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        self.lock_project_admin(&mut tx, project).await?;
        let current: Option<Value> = sql::optional_scalar(
            &mut tx,
            "SELECT to_jsonb(c) FROM project_build_triggers c WHERE project_id=$1 FOR UPDATE",
            params![project],
        )
        .await?;
        let revision = current
            .as_ref()
            .and_then(|c| c["revision"].as_i64())
            .unwrap_or(0);
        if revision != input.revision {
            return Err(ApiError::Conflict(
                "trigger configuration changed; reload before saving".into(),
            ));
        }
        let endpoint = current
            .as_ref()
            .and_then(|c| c["endpoint_id"].as_str())
            .map(str::parse)
            .transpose()
            .map_err(anyhow::Error::from)?
            .unwrap_or_else(Uuid::new_v4);
        let encrypted = if let Some(secret) = input.endpoint.secret.as_deref() {
            if secret.len() < 32 || secret.len() > 1024 || secret.chars().any(char::is_control) {
                return Err(ApiError::BadRequest(
                    "webhook secret requires 32..1024 printable bytes".into(),
                ));
            }
            crypto::seal_context(key, secret.as_bytes(), endpoint.as_bytes())?
        } else {
            current
                .as_ref()
                .and_then(|c| c["secret_ciphertext"].as_str())
                .ok_or_else(|| ApiError::BadRequest("webhook secret is required".into()))?
                .to_owned()
        };
        let config = json!({"rules":input.rules});
        sql::execute(&mut tx,"INSERT INTO project_build_triggers(project_id,workspace_id,endpoint_id,revision,provider,repository_url,repository_id,enabled,secret_ciphertext,config,updated_by) VALUES($1,$2,$3,1,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(project_id) DO UPDATE SET revision=project_build_triggers.revision+1,provider=excluded.provider,repository_url=excluded.repository_url,repository_id=excluded.repository_id,enabled=excluded.enabled,secret_ciphertext=excluded.secret_ciphertext,secret_version=project_build_triggers.secret_version+CASE WHEN $11 THEN 1 ELSE 0 END,binding_generation=project_build_triggers.binding_generation+CASE WHEN (project_build_triggers.provider,project_build_triggers.repository_url,project_build_triggers.repository_id) IS DISTINCT FROM (excluded.provider,excluded.repository_url,excluded.repository_id) THEN 1 ELSE 0 END,authorization_generation=project_build_triggers.authorization_generation+CASE WHEN project_build_triggers.updated_by<>excluded.updated_by THEN 1 ELSE 0 END,config=excluded.config,updated_by=excluded.updated_by,updated_at=now()",
            params![project,self.workspace()?,endpoint,&input.endpoint.provider,&input.endpoint.repository_url,&input.endpoint.repository_id,input.endpoint.enabled,encrypted,&config,actor,input.endpoint.secret.is_some()]).await?;
        sql::execute(&mut tx,"INSERT INTO build_trigger_rule_revisions(project_id,workspace_id,revision,config,actor_id) VALUES($1,$2,$3,$4,$5)",params![project,self.workspace()?,revision+1,config,actor]).await?;
        sql::execute(&mut tx,"INSERT INTO audit_events(workspace_id,actor,action,resource_id,details) VALUES($1,$2,'project_build_triggers_updated',$3,$4)",params![self.workspace()?,actor.to_string(),project.to_string(),json!({"revision":revision+1,"endpoint_id":endpoint,"rule_count":input.rules.len()})]).await?;
        tx.commit().await?;
        Ok(())
    }
}
