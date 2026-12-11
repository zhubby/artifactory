//! [INPUT]: 依赖已认证的管理员会话、工作空间作用域与 ACP 策略。
//! [OUTPUT]: 保存设备 ACP 开关及范围策略，审计修改并取消已关闭设备的工单。
//! [POS]: ACP 调度策略的管理存储边界。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::ControlStore;
use crate::error::{ApiError, Result};
use artifactory_database::{params, sql};
use serde_json::{Value, json};
use uuid::Uuid;

#[derive(Clone, Copy)]
pub(crate) enum AcpPolicyScope {
    Workspace,
    Project(Uuid),
}

impl ControlStore {
    pub(crate) async fn update_device_acp(&self, node: Uuid, enabled: bool) -> Result<()> {
        let workspace = self.workspace()?;
        let auth = self.scope.as_ref().ok_or(ApiError::WorkspaceRequired)?;
        auth.session_role("admin")?;
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        self.lock_admin(&mut tx).await?;
        let current: Option<bool> = sql::optional_scalar(
            &mut tx,
            "SELECT acp_enabled FROM nodes WHERE id=$1 AND workspace_id=$2 AND NOT revoked FOR UPDATE",
            params![node, workspace],
        )
        .await?;
        if current.ok_or(ApiError::NotFound)? == enabled {
            return Ok(());
        }
        sql::execute(
            &mut tx,
            "UPDATE nodes SET acp_enabled=$2 WHERE id=$1",
            params![node, enabled],
        )
        .await?;
        if !enabled {
            sql::execute(
                &mut tx,
                "UPDATE acp_diagnostic_tasks SET state='canceled',reason='authorization_revoked',
                    input_ciphertext=NULL,finished_at=clock_timestamp(),
                    slot_released_at=CASE WHEN expires_at_ms=0 THEN clock_timestamp() END
                 WHERE node_id=$1 AND finished_at IS NULL",
                params![node],
            )
            .await?;
        }
        sql::execute(
            &mut tx,
            "INSERT INTO audit_events(workspace_id,actor,action,resource_id,details)
             VALUES($1,$2,'node_acp_policy_updated',$3,$4)",
            params![
                workspace,
                auth.user_id.to_string(),
                node.to_string(),
                json!({"enabled":enabled})
            ],
        )
        .await?;
        tx.commit().await?;
        Ok(())
    }

    pub(crate) async fn acp_policy(
        &self,
        scope: AcpPolicyScope,
        defaults: &Value,
    ) -> Result<Value> {
        let workspace = self.workspace()?;
        let mut db = self.pool.clone();
        let policy = match scope {
            AcpPolicyScope::Workspace => {
                sql::optional_scalar(
                    &mut db,
                    "SELECT $2::jsonb || (acp_policy-'enabled') FROM workspaces WHERE id=$1",
                    params![workspace, defaults.clone()],
                )
                .await?
            }
            AcpPolicyScope::Project(project) => {
                sql::optional_scalar(
                    &mut db,
                    "SELECT $3::jsonb || (acp_policy-'enabled') FROM projects WHERE id=$1 AND workspace_id=$2",
                    params![project, workspace, defaults.clone()],
                )
                .await?
            }
        };
        policy.ok_or(ApiError::NotFound)
    }

    pub(crate) async fn update_acp_policy(
        &self,
        scope: AcpPolicyScope,
        defaults: &Value,
        expected: Value,
        policy: Value,
    ) -> Result<Value> {
        let workspace = self.workspace()?;
        let actor = self
            .scope
            .as_ref()
            .ok_or(ApiError::WorkspaceRequired)?
            .user_id;
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        let (resource, current): (Uuid, Value) = match scope {
            AcpPolicyScope::Workspace => {
                self.lock_admin(&mut tx).await?;
                let current = sql::scalar(
                    &mut tx,
                    "SELECT $2::jsonb || (acp_policy-'enabled') FROM workspaces WHERE id=$1",
                    params![workspace, defaults.clone()],
                )
                .await?;
                (workspace, current)
            }
            AcpPolicyScope::Project(project) => {
                self.lock_project_admin(&mut tx, project).await?;
                let current = sql::scalar(
                    &mut tx,
                    "SELECT $2::jsonb || (acp_policy-'enabled') FROM projects WHERE id=$1",
                    params![project, defaults.clone()],
                )
                .await?;
                (project, current)
            }
        };
        if current == policy {
            return Ok(current);
        }
        if current != expected {
            return Err(ApiError::Conflict(
                "ACP policy changed; reload before saving".into(),
            ));
        }

        let action = match scope {
            AcpPolicyScope::Workspace => {
                sql::execute(
                    &mut tx,
                    "UPDATE workspaces SET acp_policy=$2 WHERE id=$1",
                    params![workspace, policy.clone()],
                )
                .await?;
                "workspace_acp_policy_updated"
            }
            AcpPolicyScope::Project(project) => {
                sql::execute(
                    &mut tx,
                    "UPDATE projects SET acp_policy=$2 WHERE id=$1 AND workspace_id=$3",
                    params![project, policy.clone(), workspace],
                )
                .await?;
                "project_acp_policy_updated"
            }
        };
        sql::execute(
            &mut tx,
            "INSERT INTO audit_events(workspace_id,actor,action,resource_id,details) VALUES($1,$2,$3,$4,$5)",
            params![workspace, actor.to_string(), action, resource.to_string(), json!({
                "model_origin_count": policy["model_origins"].as_array().map(Vec::len),
                "adapter_priority": policy["adapter_priority"],
                "artifact_verification_rule": policy["artifact_verification_rule"],
            })],
        )
        .await?;
        tx.commit().await?;
        Ok(policy)
    }
}
