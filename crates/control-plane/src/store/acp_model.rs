//! [INPUT]: 依赖当前设备会话、工作空间默认模型和 ACP 工单租约。
//! [OUTPUT]: 查询已授权的工作空间默认模型，并持久预留合成探测或工单调用。
//! [POS]: 设备模型访问的数据库授权边界。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{
    ControlStore,
    acp::{Task, current_candidate, lock_task_scope},
};
use anyhow::Result;
use artifactory_database::{params, sql};
use artifactory_emissary_protocol::acp::TaskGrant;
use serde::Deserialize;
use serde_json::Value;
use uuid::Uuid;

pub(crate) const MANAGED_PI_ID: &str = "pi";
pub(crate) const MANAGED_PI_ORIGIN: &str = "https://artifactory-managed.invalid";

pub(crate) fn model_origin(base: &str) -> Option<String> {
    let url = reqwest::Url::parse(base).ok()?;
    (url.scheme() == "https"
        && url.host().is_some()
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none())
    .then(|| url.origin().ascii_serialization())
}

pub(crate) fn model_origin_allowed(
    adapter_id: &str,
    origins: &[String],
    allowed: &Value,
    default_model_url: Option<&str>,
) -> bool {
    if adapter_id == MANAGED_PI_ID && origins == [MANAGED_PI_ORIGIN] {
        return default_model_url.and_then(model_origin).is_some();
    }
    !origins.is_empty()
        && allowed.as_array().is_some_and(|allowed| {
            origins
                .iter()
                .all(|origin| allowed.iter().any(|value| value == origin))
        })
}

#[derive(Clone, Copy)]
pub(crate) struct ModelSession {
    pub node: Uuid,
    pub startup: Uuid,
    pub session: Uuid,
}

#[derive(Deserialize)]
pub(crate) struct ModelProfile {
    pub id: Uuid,
    pub revision: i32,
    pub api: String,
    pub base_url: String,
    pub model: String,
    pub key_ciphertext: String,
    pub parameters: Value,
    pub max_calls: i32,
}

const ACTIVE_MODEL_SESSION: &str = "
    n.id=$1 AND n.startup_id=$2 AND n.active_session=$3
    AND n.connection_owner IS NOT NULL AND n.acp_enabled AND NOT n.revoked
    AND NOT n.draining AND NOT n.ota_draining
    AND n.last_seen>clock_timestamp()-interval '30 seconds'
    AND n.certificate_expires_at>clock_timestamp() AND t.status='active'
    AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(n.metadata->'emissary.acp'->'adapters') a
        WHERE a->>'id'=$4 AND a->'model_origins'=jsonb_build_array($5::text)
    )";

impl ControlStore {
    pub(crate) async fn acp_model_profile(
        &self,
        scope: ModelSession,
    ) -> Result<Option<ModelProfile>> {
        let row: Option<Value> = sql::optional_scalar(
            &mut self.pool.clone(),
            &format!(
                "SELECT to_jsonb(p)
                 FROM nodes n JOIN workspaces t ON t.id=n.workspace_id
                 JOIN model_profiles p ON p.workspace_id=t.id AND p.is_default AND p.enabled
                 WHERE {ACTIVE_MODEL_SESSION}"
            ),
            params![
                scope.node,
                scope.startup,
                scope.session,
                MANAGED_PI_ID,
                MANAGED_PI_ORIGIN
            ],
        )
        .await?;
        row.map(serde_json::from_value)
            .transpose()
            .map_err(Into::into)
    }

    pub(crate) async fn reserve_acp_model(
        &self,
        scope: ModelSession,
        grant: Option<&TaskGrant>,
        task: Option<&Task>,
        profile: &ModelProfile,
        origin: &str,
    ) -> Result<bool> {
        if model_origin(&profile.base_url).as_deref() != Some(origin) {
            return Ok(false);
        }
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        let workspace: Option<Uuid> = sql::optional_scalar(
            &mut tx,
            "SELECT workspace_id FROM nodes WHERE id=$1",
            params![scope.node],
        )
        .await?;
        let Some(workspace) = workspace else {
            return Ok(false);
        };
        let workspace_locked = if let Some(task) = task {
            task.workspace_id == workspace && lock_task_scope(&mut tx, task).await?
        } else {
            sql::optional_scalar::<Uuid>(
                &mut tx,
                "SELECT id FROM workspaces WHERE id=$1 FOR SHARE",
                params![workspace],
            )
            .await?
            .is_some()
        };
        if !workspace_locked {
            return Ok(false);
        }
        let node_lock: Option<Uuid> = sql::optional_scalar(
            &mut tx,
            &format!(
                "SELECT n.id FROM nodes n JOIN workspaces t ON t.id=n.workspace_id
                 WHERE {ACTIVE_MODEL_SESSION} AND n.workspace_id=$6 FOR UPDATE OF n"
            ),
            params![
                scope.node,
                scope.startup,
                scope.session,
                MANAGED_PI_ID,
                MANAGED_PI_ORIGIN,
                workspace
            ],
        )
        .await?;
        if node_lock.is_none() {
            return Ok(false);
        }
        let profile_lock: Option<Uuid> = sql::optional_scalar(
            &mut tx,
            "SELECT id FROM model_profiles WHERE id=$1 AND revision=$2 AND workspace_id=$3
             AND enabled AND is_default FOR SHARE",
            params![profile.id, profile.revision, workspace],
        )
        .await?;
        if profile_lock.is_none() {
            return Ok(false);
        }
        if let Some(task) = task
            && !current_candidate(&mut tx, task).await?
        {
            return Ok(false);
        }
        let changed = match grant {
            Some(grant) => {
                sql::execute(
                    &mut tx,
                    "UPDATE acp_diagnostic_tasks SET model_calls=model_calls+1
                 WHERE id=$1 AND node_id=$2 AND startup_id=$3 AND control_session=$4
                   AND workspace_id=$5 AND grant_id=$6 AND adapter_id=$7
                   AND state IN ('queued','running') AND slot_released_at IS NULL
                   AND $8<=expires_at_ms
                   AND $8>extract(epoch FROM clock_timestamp())*1000 AND model_calls<$9",
                    params![
                        grant.task_id,
                        scope.node,
                        scope.startup,
                        scope.session,
                        workspace,
                        grant.grant_id,
                        MANAGED_PI_ID,
                        grant.expires_at_ms,
                        profile.max_calls
                    ],
                )
                .await?
            }
            None => sql::execute(
                &mut tx,
                "UPDATE nodes SET acp_model_next_probe_at=clock_timestamp()+interval '60 seconds'
                 WHERE id=$1 AND coalesce(acp_model_next_probe_at,'-infinity')<=clock_timestamp()",
                params![scope.node],
            )
            .await?,
        };
        if changed != 1 {
            return Ok(false);
        }
        tx.commit().await?;
        Ok(true)
    }
}
