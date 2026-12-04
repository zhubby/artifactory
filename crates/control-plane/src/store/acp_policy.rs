//! [INPUT]: 依赖已认证的管理员会话、租户作用域与 ACP 策略。
//! [OUTPUT]: 提供策略读取、并发比较、修改和事务审计。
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
    pub(crate) async fn acp_policy(
        &self,
        scope: AcpPolicyScope,
        defaults: &Value,
    ) -> Result<Value> {
        let tenant = self.tenant()?;
        let mut db = self.pool.clone();
        let policy = match scope {
            AcpPolicyScope::Workspace => {
                sql::optional_scalar(
                    &mut db,
                    "SELECT $2::jsonb || acp_policy FROM tenants WHERE id=$1",
                    params![tenant, defaults.clone()],
                )
                .await?
            }
            AcpPolicyScope::Project(project) => {
                sql::optional_scalar(
                    &mut db,
                    "SELECT $3::jsonb || acp_policy FROM projects WHERE id=$1 AND tenant_id=$2",
                    params![project, tenant, defaults.clone()],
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
        let tenant = self.tenant()?;
        let actor = self.scope.as_ref().ok_or(ApiError::TenantRequired)?.user_id;
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        let (resource, current): (Uuid, Value) = match scope {
            AcpPolicyScope::Workspace => {
                self.lock_admin(&mut tx).await?;
                let current = sql::scalar(
                    &mut tx,
                    "SELECT $2::jsonb || acp_policy FROM tenants WHERE id=$1",
                    params![tenant, defaults.clone()],
                )
                .await?;
                (tenant, current)
            }
            AcpPolicyScope::Project(project) => {
                self.lock_project_admin(&mut tx, project).await?;
                let current = sql::scalar(
                    &mut tx,
                    "SELECT $2::jsonb || acp_policy FROM projects WHERE id=$1",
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
                    "UPDATE tenants SET acp_policy=$2 WHERE id=$1",
                    params![tenant, policy.clone()],
                )
                .await?;
                "workspace_acp_policy_updated"
            }
            AcpPolicyScope::Project(project) => {
                sql::execute(
                    &mut tx,
                    "UPDATE projects SET acp_policy=$2 WHERE id=$1 AND tenant_id=$3",
                    params![project, policy.clone(), tenant],
                )
                .await?;
                "project_acp_policy_updated"
            }
        };
        sql::execute(
            &mut tx,
            "INSERT INTO audit_events(tenant_id,actor,action,resource_id,details) VALUES($1,$2,$3,$4,$5)",
            params![tenant, actor.to_string(), action, resource.to_string(), json!({
                "enabled": policy["enabled"],
            })],
        )
        .await?;
        tx.commit().await?;
        Ok(policy)
    }
}
