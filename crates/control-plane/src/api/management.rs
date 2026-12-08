//! [INPUT]: 依赖租户鉴权、共享名称与来源校验、凭据加密。
//! [OUTPUT]: 提供节点池管理、设备分页筛选与改名、Git 凭据编辑、来源登记及审计分页筛选。
//! [POS]: 管理写入先验证权限，再进入业务存储。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::auth::TenantState;
use crate::store::audit::AuditQuery;
use crate::store::dto;
pub use crate::store::{NewToken, NodeUpdate};
use crate::{
    auth::Auth,
    crypto,
    error::{ApiError, Result},
    source::GitCredential,
    store::{NodeListFilters, UpdateCredential, encrypted_git_credential, git_credential_origin},
};
use axum::{
    Json,
    extract::{Path, Query},
};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

pub async fn overview(TenantState(state): TenantState, auth: Auth) -> Result<Json<dto::Overview>> {
    auth.session_role("viewer")?;
    let value = state.store.overview().await?;
    Ok(Json(value))
}

pub async fn tokens(
    TenantState(state): TenantState,
    auth: Auth,
) -> Result<Json<Vec<dto::TokenSummary>>> {
    auth.session_role("viewer")?;
    Ok(Json(state.store.tokens(auth.user_id).await?))
}

pub async fn create_token(
    TenantState(state): TenantState,
    auth: Auth,
    Json(input): Json<NewToken>,
) -> Result<Json<Value>> {
    auth.session_role("viewer")?;
    if input.name.is_empty()
        || input.name.len() > 100
        || input.project_ids.is_empty()
        || input.scopes.is_empty()
        || !(1..=365).contains(&input.days)
        || input
            .scopes
            .iter()
            .any(|scope| !["read", "build", "release"].contains(&scope.as_str()))
    {
        return Err(ApiError::BadRequest("invalid token scope or expiry".into()));
    }
    for project in &input.project_ids {
        for scope in &input.scopes {
            auth.project(*project, scope)?;
        }
        let exists: bool = state.store.project_exists(*project).await?;
        if !exists {
            return Err(ApiError::NotFound);
        }
    }
    let id = Uuid::new_v4();
    let token = format!("artifactory_{}", crypto::token());
    state
        .store
        .create_token(id, auth.user_id, input, crypto::hash(&token))
        .await?;
    state
        .audit(auth.user_id, "api_token_created", id, json!({}))
        .await?;
    Ok(Json(json!({"id":id,"token":token})))
}

pub async fn revoke_token(
    TenantState(state): TenantState,
    auth: Auth,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    auth.session_role("viewer")?;
    state.store.revoke_token(id, auth.user_id).await?;
    state
        .audit(auth.user_id, "api_token_revoked", id, json!({}))
        .await?;
    Ok(Json(json!({"ok":true})))
}

pub async fn pools(
    TenantState(state): TenantState,
    auth: Auth,
) -> Result<Json<Vec<dto::PoolSummary>>> {
    auth.session_role("viewer")?;
    Ok(Json(state.store.pools().await?))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Name {
    name: String,
}

pub async fn create_pool(
    TenantState(state): TenantState,
    auth: Auth,
    Json(input): Json<Name>,
) -> Result<Json<Value>> {
    auth.session_role("admin")?;
    let name = pool_name(&input.name)?;
    let id = Uuid::new_v4();
    state.store.create_pool(id, name).await?;
    state
        .audit(auth.user_id, "pool_created", id, json!({}))
        .await?;
    Ok(Json(json!({"id":id})))
}

fn pool_name(name: &str) -> Result<&str> {
    let name = name.trim();
    if name.is_empty() || name.len() > 100 || name.chars().any(char::is_control) {
        return Err(ApiError::BadRequest("invalid pool name".into()));
    }
    Ok(name)
}

pub async fn rename_pool(
    TenantState(state): TenantState,
    auth: Auth,
    Path(id): Path<Uuid>,
    Json(input): Json<Name>,
) -> Result<Json<Value>> {
    auth.session_role("admin")?;
    state.store.rename_pool(id, pool_name(&input.name)?).await?;
    Ok(Json(json!({"ok":true})))
}

pub async fn delete_pool(
    TenantState(state): TenantState,
    auth: Auth,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    auth.session_role("admin")?;
    state.store.delete_pool(id).await?;
    Ok(Json(json!({"ok":true})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NewEnrollment {
    pool_id: Uuid,
}

pub async fn enrollment_token(
    TenantState(state): TenantState,
    auth: Auth,
    Json(input): Json<NewEnrollment>,
) -> Result<Json<Value>> {
    auth.session_role("admin")?;
    let id = Uuid::new_v4();
    let token = crypto::token();
    state
        .store
        .enrollment_token(id, crypto::hash(&token), input.pool_id)
        .await?;
    state
        .audit(
            auth.user_id,
            "enrollment_token_created",
            id,
            json!({"pool_id":input.pool_id}),
        )
        .await?;
    Ok(Json(json!({"id":id,"token":token,"expires_seconds":900})))
}

#[derive(Debug, Deserialize)]
pub struct NodeQuery {
    #[serde(default = "node_page_size")]
    limit: i64,
    #[serde(default)]
    offset: i64,
    #[serde(default)]
    q: String,
    pool_id: Option<Uuid>,
    os: Option<String>,
    arch: Option<String>,
    include_revoked: Option<bool>,
}
fn node_page_size() -> i64 {
    100
}

pub async fn nodes(
    TenantState(state): TenantState,
    auth: Auth,
    Query(query): Query<NodeQuery>,
) -> Result<Json<Vec<dto::NodeSummary>>> {
    auth.session_role("viewer")?;
    if !(1..=500).contains(&query.limit)
        || !(0..=10_000_000).contains(&query.offset)
        || query.q.len() > 100
        || query.os.as_ref().is_some_and(|os| os.len() > 100)
        || query.arch.as_ref().is_some_and(|arch| arch.len() > 100)
    {
        return Err(ApiError::BadRequest(
            "invalid node pagination or search".into(),
        ));
    }
    Ok(Json(
        state
            .store
            .filtered_nodes(
                query.limit,
                query.offset,
                &query.q,
                NodeListFilters {
                    pool: query.pool_id,
                    os: query.os.as_deref(),
                    arch: query.arch.as_deref(),
                    exclude_revoked: query.include_revoked == Some(false),
                },
            )
            .await?,
    ))
}

pub async fn update_node(
    TenantState(state): TenantState,
    auth: Auth,
    Path(id): Path<Uuid>,
    Json(input): Json<NodeUpdate>,
) -> Result<Json<Value>> {
    auth.session_role("admin")?;
    if !(1..=32).contains(&input.slots)
        || !input.labels.is_object()
        || input.labels.to_string().len() > 8192
        || input.signing_profiles.len() > 32
    {
        return Err(ApiError::BadRequest("invalid node settings".into()));
    }
    let revoked = state.store.update_node(id, &input).await?;
    state
        .audit(
            auth.user_id,
            "node_updated",
            id,
            json!({"draining":input.draining,"revoked":revoked}),
        )
        .await?;
    Ok(Json(json!({"ok":true})))
}

pub async fn rename_node(
    TenantState(state): TenantState,
    auth: Auth,
    Path(id): Path<Uuid>,
    Json(input): Json<Name>,
) -> Result<Json<Value>> {
    auth.session_role("admin")?;
    let name = artifactory_emissary_protocol::nodes::normalize_node_name(&input.name)
        .map_err(|error| ApiError::BadRequest(error.to_string()))?;
    state.store.rename_node(id, &name).await?;
    Ok(Json(json!({"ok":true})))
}

pub async fn credentials(
    TenantState(state): TenantState,
    auth: Auth,
) -> Result<Json<Vec<dto::CredentialSummary>>> {
    auth.session_role("admin")?;
    Ok(Json(state.store.credentials().await?))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NewCredential {
    name: String,
    kind: String,
    #[serde(default)]
    username: String,
    secret: String,
    #[serde(default)]
    known_hosts: String,
    source_origin: Option<String>,
}

pub async fn create_credential(
    TenantState(state): TenantState,
    actor: Auth,
    Json(input): Json<NewCredential>,
) -> Result<Json<Value>> {
    actor.session_role("admin")?;
    let input_name = input.name;
    let source_origin = git_credential_origin(&input.kind, input.source_origin.as_deref())?;
    let input = GitCredential {
        kind: input.kind,
        username: input.username,
        secret: input.secret,
        known_hosts: input.known_hosts,
    };
    let id = Uuid::new_v4();
    let encrypted = encrypted_git_credential(&state.settings.master_key, &input_name, &input)?;
    state
        .store
        .create_credential(id, input_name, input.kind.clone(), encrypted, source_origin)
        .await?;
    state
        .audit(actor.user_id, "credential_created", id, json!({}))
        .await?;
    Ok(Json(json!({"id":id})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CredentialOrigin {
    source_origin: String,
}

pub async fn register_credential_origin(
    TenantState(state): TenantState,
    auth: Auth,
    Path(id): Path<Uuid>,
    Json(input): Json<CredentialOrigin>,
) -> Result<Json<Value>> {
    auth.session_role("admin")?;
    let origin = state
        .store
        .register_credential_origin(id, auth.user_id, &input.source_origin)
        .await?;
    Ok(Json(json!({"source_origin": origin})))
}

/// 保存当前工作空间的 Git 凭据。
pub async fn update_credential(
    TenantState(state): TenantState,
    auth: Auth,
    Path(id): Path<Uuid>,
    Json(input): Json<UpdateCredential>,
) -> Result<Json<Value>> {
    auth.session_role("admin")?;
    state
        .store
        .update_credential(id, auth.user_id, &state.settings.master_key, input)
        .await?;
    Ok(Json(json!({"ok":true})))
}

pub async fn delete_credential(
    TenantState(state): TenantState,
    auth: Auth,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    auth.session_role("admin")?;
    state.store.delete_credential(id, auth.user_id).await?;
    Ok(Json(json!({"ok":true})))
}

pub async fn audit(
    TenantState(state): TenantState,
    auth: Auth,
    Query(query): Query<AuditQuery>,
) -> Result<Json<Value>> {
    auth.session_role("admin")?;
    Ok(Json(if query.is_empty() {
        json!(state.store.audit_events().await?)
    } else {
        json!(state.store.audit_page(query).await?)
    }))
}

pub async fn node_metadata(
    TenantState(state): TenantState,
    auth: Auth,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    auth.session_role("viewer")?;
    Ok(Json(
        state
            .store
            .node_metadata(id)
            .await?
            .ok_or(ApiError::NotFound)?,
    ))
}
