//! [INPUT]: 依赖账户 Session、CSRF 检查和个人令牌存储。
//! [OUTPUT]: 列出、创建和吊销当前账户的访问令牌。
//! [POS]: 账户 API，创建响应仅显示一次令牌明文。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::{
    auth::AccountAuth,
    crypto,
    error::{ApiError, Result},
    state::AppState,
    store::dto::PersonalTokenSummary,
};
use axum::{
    Json,
    extract::{Path, State},
    http::{StatusCode, header},
    response::IntoResponse,
};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct NewPersonalToken {
    name: String,
    days: i64,
}

pub(super) async fn list(
    State(state): State<AppState>,
    auth: AccountAuth,
) -> Result<Json<Vec<PersonalTokenSummary>>> {
    Ok(Json(state.store.personal_tokens(auth.user_id).await?))
}

pub(super) async fn create(
    State(state): State<AppState>,
    auth: AccountAuth,
    Json(input): Json<NewPersonalToken>,
) -> Result<impl IntoResponse> {
    let name = input.name.trim();
    if name.is_empty()
        || name.len() > 100
        || name.chars().any(char::is_control)
        || !(1..=365).contains(&input.days)
    {
        return Err(ApiError::BadRequest("invalid token name or expiry".into()));
    }
    let id = Uuid::new_v4();
    let token = format!("artifactory_pat_{}", crypto::token());
    state
        .store
        .create_personal_token(
            auth.user_id,
            id,
            name,
            &crypto::hash(&token),
            input.days as u16,
        )
        .await?;
    Ok((
        StatusCode::CREATED,
        [(header::CACHE_CONTROL, "no-store")],
        Json(json!({"id": id, "token": token})),
    ))
}

pub(super) async fn revoke(
    State(state): State<AppState>,
    auth: AccountAuth,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    state.store.revoke_personal_token(auth.user_id, id).await?;
    Ok(Json(json!({"ok": true})))
}
