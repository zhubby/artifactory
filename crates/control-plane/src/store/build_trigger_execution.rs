//! [INPUT]: 依赖已接收事件、项目授权锁和版本构建事务。
//! [OUTPUT]: 原子复用或创建版本，登记唯一触发构建与审计。
//! [POS]: 自动构建的事务边界，复用手动构建的目标与资源校验。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::ControlStore;
use crate::{
    auth::{Auth, CredentialKind},
    error::{ApiError, Result},
    webhooks::{
        matching, providers,
        types::{Event, TriggerRule},
    },
};
use artifactory_database::{params, sql};
use serde_json::{Value, json};
use uuid::Uuid;

/// Compare repository identity across clone URLs and provider web URLs.
pub(crate) fn same_repository(left: &str, right: &str) -> bool {
    fn identity(value: &str) -> Option<(String, Option<u16>, String, bool)> {
        crate::source::validate_repository(value).ok()?;
        let url = if value.contains("://") {
            url::Url::parse(value).ok()?
        } else {
            let (host, path) = value.split_once(':')?;
            url::Url::parse(&format!("ssh://{host}/{path}")).ok()?
        };
        let path = url.path().trim_end_matches('/');
        let path = path.strip_suffix(".git").unwrap_or(path);
        Some((
            url.host_str()?.to_ascii_lowercase(),
            url.port(),
            path.to_owned(),
            url.scheme() == "http",
        ))
    }
    let left = identity(left);
    let Some((left_host, left_port, left_path, left_http)) = left else {
        return false;
    };
    let Some((right_host, right_port, right_path, right_http)) = identity(right) else {
        return false;
    };
    left_host == right_host
        && left_port == right_port
        && left_path == right_path
        && left_http == right_http
}

impl ControlStore {
    /// Execute one rule with current authority and the claimed delivery generation.
    pub async fn execute_webhook_rule(&self, claimed: &Value, rule: &TriggerRule) -> Result<Value> {
        let project: Uuid =
            serde_json::from_value(claimed["project_id"].clone()).map_err(anyhow::Error::from)?;
        let workspace: Uuid =
            serde_json::from_value(claimed["workspace_id"].clone()).map_err(anyhow::Error::from)?;
        let delivery: Uuid =
            serde_json::from_value(claimed["id"].clone()).map_err(anyhow::Error::from)?;
        let generation = claimed["generation"].as_i64().ok_or(ApiError::NotFound)?;
        let event: Event =
            serde_json::from_value(claimed["event"].clone()).map_err(anyhow::Error::from)?;
        let outcome = matching::evaluate(rule, &event);
        let mut result = json!({"rule_id":rule.id,"rule_name":rule.name,"status":"skipped","reason":outcome.reason,"version":outcome.version,"release_id":null,"build_id":null});
        if !outcome.matched {
            return Ok(result);
        }

        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        // 与配置写入和权限撤销保持工作空间、项目、配置、事件的锁序。
        sql::execute(
            &mut tx,
            "SELECT id FROM workspaces WHERE id=$1 FOR SHARE",
            params![workspace],
        )
        .await?;
        let project_row: Option<Value> = sql::optional_scalar(
            &mut tx,
            "SELECT to_jsonb(p) FROM projects p WHERE id=$1 AND workspace_id=$2 FOR UPDATE",
            params![project, workspace],
        )
        .await?;
        let Some(project_row) = project_row else {
            result["reason"] = json!("project_unavailable");
            return Ok(result);
        };
        let active: bool = sql::scalar(
            &mut tx,
            "SELECT EXISTS(SELECT 1 FROM workspaces WHERE id=$1 AND status='active')",
            params![workspace],
        )
        .await?;
        if !active || project_row["status"] != "active" {
            result["reason"] = json!("project_inactive");
            return Ok(result);
        }
        let config: Value = sql::optional_scalar(&mut tx,
            "SELECT to_jsonb(c) FROM project_build_triggers c WHERE project_id=$1 AND workspace_id=$2 FOR SHARE",params![project,workspace]).await?.ok_or(ApiError::NotFound)?;
        let valid_lease: Option<Uuid> = sql::optional_scalar(&mut tx,
            "SELECT id FROM webhook_deliveries WHERE id=$1 AND generation=$2 AND status='processing' AND lease_expires_at>clock_timestamp() FOR UPDATE",params![delivery,generation]).await?;
        if valid_lease.is_none() {
            return Err(ApiError::Conflict("event lease expired".into()));
        }
        if config["enabled"] != true {
            result["reason"] = json!("endpoint_disabled");
            return Ok(result);
        }
        for (field, reason) in [
            ("revision", "rule_changed"),
            ("binding_generation", "binding_changed"),
            ("authorization_generation", "authorization_changed"),
        ] {
            let expected = if field == "revision" {
                &claimed["config_revision"]
            } else {
                &claimed[field]
            };
            if config[field] != *expected {
                result["reason"] = json!(reason);
                return Ok(result);
            }
        }
        if config["provider"] != event.provider
            || !same_repository(
                config["repository_url"].as_str().unwrap_or_default(),
                &event.repository_url,
            )
            || config["repository_id"]
                .as_str()
                .is_some_and(|id| Some(id) != event.repository_id.as_deref())
        {
            result["reason"] = json!("repository_mismatch");
            return Ok(result);
        }
        let actor: Uuid =
            serde_json::from_value(config["updated_by"].clone()).map_err(anyhow::Error::from)?;
        let authorized: bool = sql::scalar(&mut tx,
            "SELECT EXISTS(SELECT 1 FROM workspace_members t LEFT JOIN project_members p ON p.workspace_id=t.workspace_id AND p.user_id=t.user_id AND p.project_id=$3 WHERE t.workspace_id=$1 AND t.user_id=$2 AND (t.role IN ('owner','admin') OR p.role='admin'))",params![workspace,actor,project]).await?;
        if !authorized {
            result["reason"] = json!("authorization_revoked");
            return Ok(result);
        }

        let event_key = providers::business_key(&event);
        let repository_id = config["repository_id"]
            .as_str()
            .unwrap_or(config["repository_url"].as_str().unwrap_or_default());
        let existing: Option<Value> = sql::optional_scalar(&mut tx,
            "SELECT jsonb_build_object('id',id,'rule_id',rule_id,'status',status,'reason','duplicate','version',version,'release_id',release_id,'build_id',build_id) FROM build_trigger_runs WHERE project_id=$1 AND provider=$2 AND repository_id=$3 AND event_key=$4 AND rule_id=$5 AND status='succeeded'",params![project,&event.provider,repository_id,&event_key,rule.id]).await?;
        if let Some(mut existing) = existing {
            existing["rule_name"] = json!(rule.name);
            return Ok(existing);
        }

        let root = project_row["repository_url"]
            .as_str()
            .ok_or(ApiError::NotFound)?;
        if !same_repository(root, &event.repository_url) {
            result["reason"] = json!("project_repository_mismatch");
            return Ok(result);
        }
        let (source, credential) = if event.event == "pr" && event.action != "merged" {
            let Some(event_source) = event.source_repository_url.as_deref() else {
                result["reason"] = json!("source_unavailable");
                return Ok(result);
            };
            if same_repository(root, event_source) {
                let credential = serde_json::from_value(project_row["credential_id"].clone())
                    .map_err(anyhow::Error::from)?;
                (root.to_owned(), credential)
            } else {
                let bindings: Vec<crate::source::CredentialBinding> =
                    serde_json::from_value(project_row["source_credentials"].clone())
                        .map_err(anyhow::Error::from)?;
                let Some(binding) = bindings.iter().find(|binding| {
                    binding
                        .repository_url
                        .as_deref()
                        .is_some_and(|url| same_repository(url, event_source))
                }) else {
                    result["reason"] = json!("source_binding_missing");
                    return Ok(result);
                };
                let bound_repository = binding.repository_url.as_deref().unwrap();
                let origin =
                    artifactory_source_checkout::repository_credential_origin(bound_repository);
                let valid: bool = sql::scalar(&mut tx,"SELECT EXISTS(SELECT 1 FROM credentials WHERE id=$1 AND workspace_id=$2 AND source_origin=$3)",params![binding.credential_id,workspace,origin]).await?;
                if !valid {
                    result["reason"] = json!("source_credential_mismatch");
                    return Ok(result);
                }
                (bound_repository.to_owned(), Some(binding.credential_id))
            }
        } else {
            let credential = serde_json::from_value(project_row["credential_id"].clone())
                .map_err(anyhow::Error::from)?;
            (root.to_owned(), credential)
        };
        let version = outcome.version.as_deref().ok_or(ApiError::NotFound)?;
        // 发布先锁版本再读项目。版本被占用时交回事件队列重试。
        let existing_release: Option<Uuid> = sql::optional_scalar(
            &mut tx,
            "SELECT id FROM releases WHERE project_id=$1 AND version=$2 FOR UPDATE NOWAIT",
            params![project, version],
        )
        .await?;
        let release = match existing_release {
            Some(id) => id,
            None => {
                let id = Uuid::new_v4();
                sql::execute(
                    &mut tx,
                    "INSERT INTO releases(id,workspace_id,project_id,version) VALUES($1,$2,$3,$4)",
                    params![id, workspace, project, version],
                )
                .await?;
                id
            }
        };
        let mut auth = Auth::scoped(actor, "admin", vec![project], CredentialKind::Session);
        auth.workspace_id = workspace;
        let scoped = self.for_auth(&auth);
        let mut input = rule.build.clone();
        input.reference = outcome.reference.ok_or(ApiError::NotFound)?;
        let build = scoped
            .create_release_build_with(&mut tx, release, None, &input, Some((&source, credential)))
            .await?;
        let run = Uuid::new_v4();
        sql::execute(&mut tx,
            "INSERT INTO build_trigger_runs(id,delivery_id,rule_id,project_id,workspace_id,provider,repository_id,event_key,rule_revision,status,release_id,build_id,version) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'succeeded',$10,$11,$12)",params![run,delivery,rule.id,project,workspace,&event.provider,repository_id,event_key,claimed["config_revision"].as_i64().ok_or(ApiError::NotFound)?,release,build,version]).await?;
        sql::execute(&mut tx,"INSERT INTO audit_events(workspace_id,actor,action,resource_id,details) VALUES($1,$2,'webhook_build_created',$3,$4)",params![workspace,actor.to_string(),build.to_string(),json!({"delivery_id":delivery,"rule_id":rule.id,"release_id":release,"version":version,"trigger_run_id":run})]).await?;
        let lease: bool = sql::scalar(
            &mut tx,
            "SELECT lease_expires_at>clock_timestamp() FROM webhook_deliveries WHERE id=$1",
            params![delivery],
        )
        .await?;
        if !lease {
            return Err(ApiError::Conflict("event lease expired".into()));
        }
        tx.commit().await?;
        Ok(
            json!({"id":run,"rule_id":rule.id,"rule_name":rule.name,"status":"succeeded","reason":null,"version":version,"release_id":release,"build_id":build}),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::same_repository;

    #[test]
    fn repository_identity_rejects_http_downgrade() {
        assert!(same_repository(
            "https://example.com/org/repo.git",
            "git@example.com:org/repo.git"
        ));
        assert!(!same_repository(
            "https://example.com/org/repo.git",
            "http://example.com/org/repo.git"
        ));
    }
}
