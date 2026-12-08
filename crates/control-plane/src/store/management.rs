//! [INPUT]: 依赖租户作用域、节点状态、数据库事务与凭据加解密。
//! [OUTPUT]: 提供节点池、设备分页筛选和 Git 凭据编辑、来源登记及删除审计事务。
//! [POS]: 管理接口的持久化边界。设备摘要保留公开诊断字段。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::ControlStore;
use super::dto;
use crate::{
    crypto,
    error::{ApiError, Result},
    source::GitCredential,
};
use artifactory_database::{params, sql};
use chrono::{Duration, Utc};
use serde_json::{Value, json};
use uuid::Uuid;
use zeroize::{Zeroize, Zeroizing};

use serde::Deserialize;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NewToken {
    pub(crate) name: String,
    pub(crate) project_ids: Vec<Uuid>,
    pub(crate) scopes: Vec<String>,
    pub(crate) days: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NodeUpdate {
    pub(crate) draining: bool,
    pub(crate) revoked: bool,
    pub(crate) slots: i32,
    pub(crate) labels: Value,
    pub(crate) signing_profiles: Vec<String>,
    pub(crate) pool_id: Uuid,
}

#[derive(Default)]
pub(crate) struct NodeListFilters<'a> {
    pub pool: Option<Uuid>,
    pub os: Option<&'a str>,
    pub arch: Option<&'a str>,
    pub exclude_revoked: bool,
}

/// Git 凭据编辑输入。省略认证材料时保留相同来源和协议的已有值。
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UpdateCredential {
    name: String,
    kind: String,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    source_origin: Option<String>,
    username: Option<String>,
    secret: Option<String>,
    known_hosts: Option<String>,
}

pub(crate) fn git_credential_origin(kind: &str, origin: Option<&str>) -> Result<Option<String>> {
    origin
        .map(|origin| artifactory_source_checkout::credential_origin(kind, origin))
        .transpose()
        .map_err(|_| ApiError::BadRequest("invalid Git credential source origin".into()))
}

pub(crate) fn encrypted_git_credential(
    master: &[u8; 32],
    name: &str,
    credential: &GitCredential,
) -> Result<String> {
    validate_git_credential_metadata(name, &credential.kind)?;
    if credential.secret.is_empty()
        || credential.secret.len() > 65536
        || (credential.kind == "ssh" && credential.known_hosts.trim().is_empty())
    {
        return Err(invalid_git_credential());
    }
    let plaintext = Zeroizing::new(serde_json::to_vec(credential).map_err(anyhow::Error::from)?);
    Ok(crypto::seal(master, &plaintext)?)
}

fn validate_git_credential_metadata(name: &str, kind: &str) -> Result<()> {
    if name.is_empty() || name.len() > 100 || !["ssh", "https"].contains(&kind) {
        return Err(invalid_git_credential());
    }
    Ok(())
}

fn invalid_git_credential() -> ApiError {
    ApiError::BadRequest("invalid credential; SSH requires known_hosts".into())
}

impl ControlStore {
    pub async fn overview(&self) -> Result<dto::Overview> {
        let visible = self.scoped_projects();
        Ok(sql::scalar(&mut self.pool.clone(), "WITH vp AS (SELECT id FROM projects WHERE tenant_id=$1 AND ($2::uuid[] IS NULL OR id=ANY($2))), vn AS (SELECT n.* FROM nodes n WHERE n.tenant_id=$1 AND ($3 OR EXISTS(SELECT 1 FROM vp WHERE project_node_allowed(vp.id,n.id)))) SELECT jsonb_build_object('projects',(SELECT count(*) FROM vp),'nodes_registered',(SELECT count(*) FROM vn),'nodes_online',(SELECT count(*) FROM vn WHERE NOT revoked AND last_seen>now()-interval '30 seconds'),'running',(SELECT count(*) FROM jobs j JOIN builds b ON b.id=j.build_id WHERE b.project_id IN(SELECT id FROM vp) AND j.status IN ('leased','running')),'queued',(SELECT count(*) FROM jobs j JOIN builds b ON b.id=j.build_id WHERE b.project_id IN(SELECT id FROM vp) AND j.status='queued'),'releases',(SELECT count(*) FROM releases WHERE project_id IN(SELECT id FROM vp)),'builds_today',(SELECT count(*) FROM builds WHERE project_id IN(SELECT id FROM vp) AND created_at>now()-interval '24 hours'))", params![self.tenant()?,visible,self.scoped_admin()]).await?)
    }

    pub async fn tokens(&self, user_id: Uuid) -> Result<Vec<dto::TokenSummary>> {
        Ok(sql::scalars(&mut self.pool.clone(), "SELECT to_jsonb(t)-'token_hash' FROM api_tokens t WHERE user_id=$1 AND tenant_id=$2 ORDER BY created_at DESC", params![user_id,self.tenant()?]).await?)
    }

    pub async fn project_exists(&self, project: Uuid) -> Result<bool> {
        Ok(sql::scalar(
            &mut self.pool.clone(),
            "SELECT EXISTS(SELECT 1 FROM projects WHERE id=$1)",
            params![project],
        )
        .await?)
    }

    pub async fn create_token(
        &self,
        id: Uuid,
        user_id: Uuid,
        input: NewToken,
        hash: String,
    ) -> Result<()> {
        super::models::ApiToken::create()
            .tenant_id(self.tenant()?)
            .id(id)
            .user_id(user_id)
            .name(input.name)
            .token_hash(hash)
            .project_ids(input.project_ids)
            .scopes(input.scopes)
            .expires_at(sql::timestamp(Utc::now() + Duration::days(input.days))?)
            .exec(&mut self.pool.clone())
            .await?;
        Ok(())
    }

    pub async fn revoke_token(&self, id: Uuid, user_id: Uuid) -> Result<()> {
        sql::execute(
            &mut self.pool.clone(),
            "UPDATE api_tokens SET revoked=true WHERE id=$1 AND user_id=$2 AND tenant_id=$3",
            params![id, user_id, self.tenant()?],
        )
        .await?;
        Ok(())
    }

    pub async fn pools(&self) -> Result<Vec<dto::PoolSummary>> {
        Ok(sql::scalars(
            &mut self.pool.clone(),
            "WITH visible_nodes AS (SELECT n.pool_id,NOT n.revoked AND n.last_seen>now()-interval '30 seconds' AS online FROM nodes n WHERE n.tenant_id=$1 AND ($2 OR EXISTS(SELECT 1 FROM projects pr WHERE pr.id=ANY($3) AND project_node_allowed(pr.id,n.id)))) SELECT to_jsonb(p)||jsonb_build_object('node_count',(SELECT count(*) FROM visible_nodes n WHERE n.pool_id=p.id),'online_count',(SELECT count(*) FROM visible_nodes n WHERE n.pool_id=p.id AND n.online)) FROM node_pools p WHERE p.tenant_id=$1 AND ($2 OR EXISTS(SELECT 1 FROM visible_nodes n WHERE n.pool_id=p.id) OR EXISTS(SELECT 1 FROM projects pr WHERE pr.id=ANY($3) AND pr.node_access_mode='pools' AND p.id=ANY(pr.pool_ids))) ORDER BY p.name,p.id",
            params![self.tenant()?,self.scoped_admin(),self.scoped_projects().unwrap_or_default()],
        )
        .await?)
    }

    pub async fn create_pool(&self, id: Uuid, name: &str) -> Result<()> {
        super::models::NodePool::create()
            .tenant_id(self.tenant()?)
            .id(id)
            .name(name)
            .exec(&mut self.pool.clone())
            .await?;
        Ok(())
    }

    pub async fn rename_pool(&self, id: Uuid, name: &str) -> Result<()> {
        let auth = self.scope.as_ref().ok_or(ApiError::TenantRequired)?;
        auth.session_role("admin")?;
        let tenant = self.tenant()?;
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        let old_name: String = sql::optional_scalar(
            &mut tx,
            "SELECT name FROM node_pools WHERE id=$1 AND tenant_id=$2 FOR UPDATE",
            params![id, tenant],
        )
        .await?
        .ok_or(ApiError::NotFound)?;
        sql::execute(
            &mut tx,
            "UPDATE node_pools SET name=$3 WHERE id=$1 AND tenant_id=$2",
            params![id, tenant, name],
        )
        .await?;
        sql::execute(&mut tx, "INSERT INTO audit_events(tenant_id,actor,action,resource_id,details) VALUES($1,$2,'pool_renamed',$3,$4)",
            params![tenant,auth.user_id.to_string(),id.to_string(),json!({"old_name":old_name,"new_name":name})]).await?;
        tx.commit().await?;
        Ok(())
    }

    pub async fn delete_pool(&self, id: Uuid) -> Result<()> {
        let auth = self.scope.as_ref().ok_or(ApiError::TenantRequired)?;
        auth.session_role("admin")?;
        let tenant = self.tenant()?;
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        // 独占池行；注册、设备迁移和项目授权的外键引用等待本事务。
        let (name, is_default): (String, bool) = sql::tuple(
            &mut tx,
            "SELECT name,is_default FROM node_pools WHERE id=$1 AND tenant_id=$2 FOR UPDATE",
            params![id, tenant],
        )
        .await?;
        if is_default {
            return Err(ApiError::Conflict(
                "default node pool cannot be deleted".into(),
            ));
        }
        let in_use: bool = sql::scalar(&mut tx,
            "SELECT EXISTS(SELECT 1 FROM nodes WHERE pool_id=$1) OR EXISTS(SELECT 1 FROM projects WHERE tenant_id=$2 AND $1=ANY(pool_ids)) OR EXISTS(SELECT 1 FROM project_pool_grants WHERE pool_id=$1) OR EXISTS(SELECT 1 FROM emissary_updates WHERE pool_id=$1)",
            params![id,tenant]).await?;
        if in_use {
            return Err(ApiError::Conflict(
                "node pool is still referenced by devices, projects or update history".into(),
            ));
        }
        sql::execute(
            &mut tx,
            // 注册先锁令牌再创建设备；跳过其令牌，避免等待池外键的注册形成死锁。
            "DELETE FROM enrollment_tokens WHERE id IN (SELECT id FROM enrollment_tokens WHERE pool_id=$1 FOR UPDATE SKIP LOCKED)",
            params![id],
        )
        .await?;
        let enrolling: bool = sql::scalar(
            &mut tx,
            "SELECT EXISTS(SELECT 1 FROM enrollment_tokens WHERE pool_id=$1)",
            params![id],
        )
        .await?;
        if enrolling {
            return Err(ApiError::Conflict(
                "node pool enrollment is in progress; retry after it finishes".into(),
            ));
        }
        sql::execute(
            &mut tx,
            "DELETE FROM node_pools WHERE id=$1 AND tenant_id=$2",
            params![id, tenant],
        )
        .await?;
        sql::execute(&mut tx, "INSERT INTO audit_events(tenant_id,actor,action,resource_id,details) VALUES($1,$2,'pool_deleted',$3,$4)",
            params![tenant,auth.user_id.to_string(),id.to_string(),json!({"name":name})]).await?;
        tx.commit().await?;
        Ok(())
    }

    pub async fn enrollment_token(&self, id: Uuid, hash: String, pool_id: Uuid) -> Result<()> {
        self.authorize_owned("node_pools", pool_id).await?;
        sql::execute(&mut self.pool.clone(), "INSERT INTO enrollment_tokens(id,token_hash,pool_id,expires_at) VALUES($1,$2,$3,now()+interval '15 minutes')", params![id, hash, pool_id]).await?;
        Ok(())
    }

    pub async fn nodes(&self, limit: i64, offset: i64, q: &str) -> Result<Vec<dto::NodeSummary>> {
        self.filtered_nodes(limit, offset, q, NodeListFilters::default())
            .await
    }

    pub async fn nodes_in_pool(
        &self,
        limit: i64,
        offset: i64,
        q: &str,
        pool: Option<Uuid>,
        os: Option<&str>,
        arch: Option<&str>,
    ) -> Result<Vec<dto::NodeSummary>> {
        self.filtered_nodes(
            limit,
            offset,
            q,
            NodeListFilters {
                pool,
                os,
                arch,
                ..Default::default()
            },
        )
        .await
    }

    pub(crate) async fn filtered_nodes(
        &self,
        limit: i64,
        offset: i64,
        q: &str,
        filters: NodeListFilters<'_>,
    ) -> Result<Vec<dto::NodeSummary>> {
        // 在数据库投影摘要，避免列表传输和反序列化完整元数据。
        Ok(sql::scalars(&mut self.pool.clone(), r#"SELECT to_jsonb(summary) FROM (
            SELECT n.id,n.name,n.os,n.arch,n.pool_id,n.labels,n.capabilities,CASE WHEN $5 THEN n.diagnostics-'acp' ELSE '{}'::jsonb END AS diagnostics,identity.summary AS identity,
                n.signing_profiles,n.slots,n.draining,n.acp_enabled,n.revoked,n.certificate_expires_at,
                n.last_seen,n.created_at,n.emissary_target_release,n.emissary_current_version,
                n.emissary_launcher_version,CASE WHEN $5 THEN n.emissary_ota_status ELSE '{}'::jsonb END AS emissary_ota_status,n.ota_draining,
                coalesce(n.emissary_target_release,p.emissary_target_release) AS emissary_desired_release,
                p.emissary_updates_paused AS emissary_pool_paused,p.name AS pool_name,
                NOT n.revoked AND n.last_seen>now()-interval '30 seconds' AS online,
                (SELECT count(*) FROM attempts a WHERE a.node_id=n.id
                    AND a.status IN ('leased','running') AND a.lease_expires_at>now()) AS active_jobs
            FROM nodes n JOIN node_pools p ON p.id=n.pool_id
            CROSS JOIN LATERAL (SELECT CASE WHEN $5 THEN jsonb_strip_nulls(jsonb_build_object(
                'hostname',CASE WHEN jsonb_typeof(n.metadata->'system.hostname')='string' THEN n.metadata->'system.hostname' END,
                'device_model',CASE WHEN jsonb_typeof(n.metadata->'hardware.device_model')='string' THEN n.metadata->'hardware.device_model' END,
                'device_vendor',CASE WHEN jsonb_typeof(n.metadata->'hardware.device_vendor')='string' THEN n.metadata->'hardware.device_vendor' END,
                'cpu_model',CASE WHEN jsonb_typeof(n.metadata->'hardware.cpu_model')='string' THEN n.metadata->'hardware.cpu_model' END,
                'memory_total_bytes',CASE WHEN jsonb_typeof(n.metadata->'hardware.physical_memory_bytes')='number' THEN
                    CASE WHEN (n.metadata->>'hardware.physical_memory_bytes') ~ '^(0|[1-9][0-9]*)$'
                        AND (n.metadata->>'hardware.physical_memory_bytes')::numeric<=18446744073709551615
                        THEN n.metadata->'hardware.physical_memory_bytes' END END
            )) ELSE '{}'::jsonb END AS summary) identity
            WHERE n.tenant_id=$4 AND ($5 OR EXISTS(SELECT 1 FROM projects pr WHERE pr.id=ANY($6) AND project_node_allowed(pr.id,n.id)))
                AND ($7::uuid IS NULL OR n.pool_id=$7)
                AND ($8::text IS NULL OR n.os=$8)
                AND ($9::text IS NULL OR n.arch=$9)
                AND (NOT $10 OR NOT n.revoked)
                AND ($3='' OR strpos(lower(concat_ws(' ',n.name,n.os,n.arch,n.id::text,p.name,
                    identity.summary->>'hostname',identity.summary->>'device_model',identity.summary->>'cpu_model')),lower($3))>0)
            ORDER BY n.created_at DESC,n.id DESC LIMIT $1 OFFSET $2
        ) summary"#, params![limit, offset, q, self.tenant()?, self.scoped_admin(), self.scoped_projects().unwrap_or_default(), filters.pool, filters.os, filters.arch, filters.exclude_revoked]).await?)
    }

    pub async fn rename_node(&self, id: Uuid, name: &str) -> Result<()> {
        let auth = self.scope.as_ref().ok_or(ApiError::TenantRequired)?;
        auth.session_role("admin")?;
        let tenant = self.tenant()?;
        let mut db = self.pool.clone();
        let mut transaction = db.transaction().await?;
        let old_name: String = sql::optional_scalar(
            &mut transaction,
            "SELECT name FROM nodes WHERE id=$1 AND tenant_id=$2 FOR UPDATE",
            params![id, tenant],
        )
        .await?
        .ok_or(ApiError::NotFound)?;
        sql::execute(
            &mut transaction,
            "UPDATE nodes SET name=$3 WHERE id=$1 AND tenant_id=$2",
            params![id, tenant, name],
        )
        .await?;
        sql::execute(
            &mut transaction,
            "INSERT INTO audit_events(tenant_id,actor,action,resource_id,details) VALUES($1,$2,'node_renamed',$3,$4)",
            params![tenant, auth.user_id.to_string(), id.to_string(), json!({"old_name":old_name,"new_name":name})],
        )
        .await?;
        transaction.commit().await?;
        Ok(())
    }

    pub async fn update_node(&self, id: Uuid, input: &NodeUpdate) -> Result<bool> {
        self.authorize_owned("node_pools", input.pool_id).await?;
        let mut transaction_db = self.pool.clone();
        let mut transaction = transaction_db.transaction().await?;
        sql::execute(
            &mut transaction,
            "SELECT id FROM nodes WHERE id=$1 FOR UPDATE",
            params![id],
        )
        .await?;
        let changing_pool_while_updating: bool = sql::scalar(
            &mut transaction,
            "SELECT EXISTS(SELECT 1 FROM nodes WHERE id=$1 AND ota_draining AND pool_id<>$2)",
            params![id, input.pool_id],
        )
        .await?;
        if changing_pool_while_updating {
            return Err(ApiError::Conflict(
                "wait for the active Emissary update before changing its pool".into(),
            ));
        }
        let revoked=sql::optional_scalar::<bool>(&mut transaction, "UPDATE nodes SET draining=$2,revoked=revoked OR $3,slots=$4,labels=$5,signing_profiles=$6,pool_id=$7 WHERE id=$1 RETURNING revoked", params![id, input.draining, input.revoked, input.slots, &input.labels, &input.signing_profiles, input.pool_id]).await?.ok_or(ApiError::NotFound)?;
        transaction.commit().await?;
        Ok(revoked)
    }

    pub async fn credentials(&self) -> Result<Vec<dto::CredentialSummary>> {
        Ok(sql::scalars(
            &mut self.pool.clone(),
            "SELECT to_jsonb(c)-'ciphertext' FROM credentials c WHERE c.tenant_id=$1 ORDER BY created_at DESC",
            params![self.tenant()?],
        )
        .await?)
    }

    pub async fn create_credential(
        &self,
        id: Uuid,
        name: String,
        kind: String,
        ciphertext: String,
        source_origin: Option<String>,
    ) -> Result<()> {
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        self.lock_admin(&mut tx).await?;
        sql::execute(
            &mut tx,
            "INSERT INTO credentials(id,tenant_id,name,kind,ciphertext,source_origin) VALUES($1,$2,$3,$4,$5,$6)",
            params![id, self.tenant()?, name, kind, ciphertext, source_origin],
        )
        .await?;
        tx.commit().await?;
        Ok(())
    }

    pub async fn register_credential_origin(
        &self,
        id: Uuid,
        actor: Uuid,
        origin: &str,
    ) -> Result<String> {
        let tenant = self.tenant()?;
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        self.lock_admin(&mut tx).await?;
        let row = sql::optional_record(
            &mut tx,
            "SELECT kind,source_origin FROM credentials WHERE tenant_id=$1 AND id=$2 FOR UPDATE",
            params![tenant, id],
            &[
                ("kind", toasty::stmt::Type::String),
                ("source_origin", toasty::stmt::Type::String),
            ],
        )
        .await?
        .ok_or(ApiError::NotFound)?;
        let kind: String = row.decode("kind")?;
        let current: Option<String> = row.decode("source_origin")?;
        let origin = artifactory_source_checkout::credential_origin(&kind, origin)
            .map_err(|_| ApiError::BadRequest("invalid Git credential source origin".into()))?;
        if let Some(current) = current {
            if current != origin {
                return Err(ApiError::Conflict(
                    "Git credential source origin is already registered".into(),
                ));
            }
            tx.commit().await?;
            return Ok(origin);
        }
        sql::execute(
            &mut tx,
            "UPDATE credentials SET source_origin=$3 WHERE tenant_id=$1 AND id=$2",
            params![tenant, id, &origin],
        )
        .await?;
        sql::execute(
            &mut tx,
            "INSERT INTO audit_events(tenant_id,actor,action,resource_id,details) VALUES($1,$2,'credential_origin_registered',$3,$4)",
            params![tenant, actor.to_string(), id.to_string(), json!({"source_origin": &origin})],
        )
        .await?;
        tx.commit().await?;
        Ok(origin)
    }

    /// 在同一租户事务内更新凭据与审计记录。
    pub(crate) async fn update_credential(
        &self,
        id: Uuid,
        actor: Uuid,
        master: &[u8; 32],
        input: UpdateCredential,
    ) -> Result<()> {
        let tenant = self.tenant()?;
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        self.lock_admin(&mut tx).await?;
        let row = sql::optional_record(
            &mut tx,
            "SELECT kind,source_origin,ciphertext FROM credentials WHERE tenant_id=$1 AND id=$2 FOR UPDATE",
            params![tenant, id],
            &[
                ("kind", toasty::stmt::Type::String),
                ("source_origin", toasty::stmt::Type::String),
                ("ciphertext", toasty::stmt::Type::String),
            ],
        )
        .await?
        .ok_or(ApiError::NotFound)?;
        let stored_kind: String = row.decode("kind")?;
        let stored_origin: Option<String> = row.decode("source_origin")?;
        let origin = git_credential_origin(&input.kind, input.source_origin.as_deref())?;
        let changed_scope = stored_kind != input.kind || stored_origin != origin;
        let replaced =
            input.secret.is_some() || input.username.is_some() || input.known_hosts.is_some();
        let ciphertext: String = row.decode("ciphertext")?;
        let ciphertext = if changed_scope {
            let secret = input.secret.filter(|secret| !secret.is_empty()).ok_or_else(|| {
                ApiError::BadRequest(
                    "Git credential secret is required when changing the source origin or authentication method".into(),
                )
            })?;
            let credential = GitCredential {
                kind: input.kind.clone(),
                secret,
                username: input.username.unwrap_or_default(),
                known_hosts: input.known_hosts.unwrap_or_default(),
            };
            encrypted_git_credential(master, &input.name, &credential)?
        } else if replaced {
            let plaintext = Zeroizing::new(crypto::open(master, &ciphertext)?);
            let mut credential: GitCredential =
                serde_json::from_slice(&plaintext).map_err(anyhow::Error::from)?;
            if let Some(secret) = input.secret {
                credential.secret.zeroize();
                credential.secret = secret;
            }
            if let Some(username) = input.username {
                credential.username.zeroize();
                credential.username = username;
            }
            if let Some(known_hosts) = input.known_hosts {
                credential.known_hosts = known_hosts;
            }
            encrypted_git_credential(master, &input.name, &credential)?
        } else {
            validate_git_credential_metadata(&input.name, &input.kind)?;
            ciphertext
        };
        sql::execute(
            &mut tx,
            "UPDATE credentials SET name=$3,kind=$4,source_origin=$5,ciphertext=$6 WHERE tenant_id=$1 AND id=$2",
            params![tenant, id, input.name, input.kind, &origin, ciphertext],
        )
        .await?;
        sql::execute(
            &mut tx,
            "INSERT INTO audit_events(tenant_id,actor,action,resource_id,details) VALUES($1,$2,'credential_updated',$3,$4)",
            params![tenant, actor.to_string(), id.to_string(), json!({"source_origin":origin,"material_replaced":replaced})],
        )
        .await?;
        tx.commit().await?;
        Ok(())
    }

    pub async fn delete_credential(&self, id: Uuid, actor: Uuid) -> Result<()> {
        let tenant = self.tenant()?;
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        // 租户锁与项目保存及源码快照写入使用同一锁边界。
        self.lock_admin(&mut tx).await?;
        let name: String = sql::scalar(
            &mut tx,
            "SELECT name FROM credentials WHERE tenant_id=$1 AND id=$2 FOR UPDATE",
            params![tenant, id],
        )
        .await?;
        let binding = json!([{"credential_id": id}]);
        let in_use: bool = sql::scalar(
            &mut tx,
            "SELECT EXISTS(SELECT 1 FROM projects WHERE tenant_id=$1 AND (credential_id=$2 OR source_credentials @> $3))
                 OR EXISTS(SELECT 1 FROM builds WHERE tenant_id=$1 AND (source_credential_id=$2 OR planning_context->'source_credentials' @> $3))
                 OR EXISTS(SELECT 1 FROM source_tasks WHERE tenant_id=$1 AND (credential_id=$2 OR bindings @> $3))",
            params![tenant, id, binding],
        )
        .await?;
        if in_use {
            return Err(ApiError::Conflict(
                "Git credential is still referenced by projects, builds or source tasks".into(),
            ));
        }
        sql::execute(
            &mut tx,
            "DELETE FROM credentials WHERE tenant_id=$1 AND id=$2",
            params![tenant, id],
        )
        .await?;
        sql::execute(
            &mut tx,
            "INSERT INTO audit_events(tenant_id,actor,action,resource_id,details) VALUES($1,$2,'credential_deleted',$3,$4)",
            params![tenant, actor.to_string(), id.to_string(), json!({"name":name})],
        )
        .await?;
        tx.commit().await?;
        Ok(())
    }
}
