//! [INPUT]: 依赖工作空间管理员会话、凭据存储与部署加密密钥。
//! [OUTPUT]: 提供对象存储凭据的列出、创建、编辑和停用接口。
//! [POS]: 对象存储凭据目录的 HTTP 边界。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::{
    auth::{Auth, WorkspaceState},
    error::Result,
    store::storage_credentials::Input,
};
use axum::{Json, extract::Path};
use serde_json::{Value, json};
use uuid::Uuid;

pub(super) async fn list(
    WorkspaceState(state): WorkspaceState,
    auth: Auth,
) -> Result<Json<Vec<Value>>> {
    auth.session_role("admin")?;
    Ok(Json(state.store.storage_credentials().await?))
}

pub(super) async fn create(
    WorkspaceState(state): WorkspaceState,
    auth: Auth,
    Json(input): Json<Input>,
) -> Result<Json<Value>> {
    auth.session_role("admin")?;
    let id = state
        .store
        .create_storage_credential(auth.user_id, &state.settings.master_key, input)
        .await?;
    Ok(Json(json!({"id":id})))
}

pub(super) async fn update(
    WorkspaceState(state): WorkspaceState,
    auth: Auth,
    Path(id): Path<Uuid>,
    Json(input): Json<Input>,
) -> Result<Json<Value>> {
    auth.session_role("admin")?;
    state
        .store
        .update_storage_credential(id, auth.user_id, &state.settings.master_key, input)
        .await?;
    Ok(Json(json!({"ok":true})))
}

pub(super) async fn disable(
    WorkspaceState(state): WorkspaceState,
    auth: Auth,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    auth.session_role("admin")?;
    state
        .store
        .disable_storage_credential(id, auth.user_id)
        .await?;
    Ok(Json(json!({"ok":true})))
}
