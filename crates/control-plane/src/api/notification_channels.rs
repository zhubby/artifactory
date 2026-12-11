//! [INPUT]: 依赖个人会话、工作空间项目权限和通知渠道服务。
//! [OUTPUT]: 提供个人邮件设置和管理员 Webhook 路由。
//! [POS]: 外部渠道 HTTP 边界；个人设置不要求当前工作空间。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::{
    auth::{AccountAuth, Auth},
    error::Result,
    notifications::channels::{email, webhook},
    state::AppState,
};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    routing::{get, patch, post, put},
};
use serde::Deserialize;
use serde_json::Value;
use uuid::Uuid;
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Address {
    address: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Token {
    token: String,
}
pub fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/notifications/preferences",
            get(preferences).put(set_preferences),
        )
        .route("/notifications/email", put(bind).delete(retire))
        .route("/notifications/email/resend", post(resend))
        .route("/notifications/email/verify", post(verify))
        .route("/notifications/email/unsubscribe", post(unsubscribe))
        .route("/notifications/email/one-click", post(one_click))
        .route(
            "/workspace/notification-webhooks",
            get(workspace_list).post(workspace_create),
        )
        .route(
            "/workspace/notification-webhooks/{endpoint}",
            patch(workspace_patch).delete(workspace_delete),
        )
        .route(
            "/workspace/notification-webhooks/{endpoint}/rotate",
            post(workspace_rotate),
        )
        .route(
            "/workspace/notification-webhooks/{endpoint}/test",
            post(workspace_test),
        )
        .route(
            "/workspace/notification-webhooks/{endpoint}/deliveries",
            get(workspace_deliveries),
        )
        .route(
            "/workspace/notification-webhooks/{endpoint}/deliveries/{delivery}/retry",
            post(workspace_retry),
        )
        .route(
            "/projects/{id}/notification-webhooks",
            get(project_list).post(project_create),
        )
        .route(
            "/projects/{id}/notification-webhooks/{endpoint}",
            patch(project_patch).delete(project_delete),
        )
        .route(
            "/projects/{id}/notification-webhooks/{endpoint}/rotate",
            post(project_rotate),
        )
        .route(
            "/projects/{id}/notification-webhooks/{endpoint}/test",
            post(project_test),
        )
        .route(
            "/projects/{id}/notification-webhooks/{endpoint}/deliveries",
            get(project_deliveries),
        )
        .route(
            "/projects/{id}/notification-webhooks/{endpoint}/deliveries/{delivery}/retry",
            post(project_retry),
        )
}
async fn preferences(State(s): State<AppState>, a: AccountAuth) -> Result<Json<Value>> {
    Ok(Json(email::preferences(&s, a.user_id).await?))
}
async fn set_preferences(
    State(s): State<AppState>,
    a: AccountAuth,
    Json(v): Json<Value>,
) -> Result<Json<Value>> {
    Ok(Json(email::put_preferences(&s, a.user_id, v).await?))
}
async fn bind(
    State(s): State<AppState>,
    a: AccountAuth,
    Json(v): Json<Address>,
) -> Result<Json<Value>> {
    Ok(Json(email::bind(&s, a.user_id, Some(&v.address)).await?))
}
async fn resend(State(s): State<AppState>, a: AccountAuth) -> Result<Json<Value>> {
    Ok(Json(email::bind(&s, a.user_id, None).await?))
}
async fn verify(
    State(s): State<AppState>,
    a: AccountAuth,
    Json(v): Json<Token>,
) -> Result<Json<Value>> {
    Ok(Json(email::verify(&s, a.user_id, &v.token).await?))
}
async fn retire(State(s): State<AppState>, a: AccountAuth) -> Result<Json<Value>> {
    Ok(Json(email::retire(&s, a.user_id).await?))
}
async fn unsubscribe(State(s): State<AppState>, Json(v): Json<Token>) -> Result<Json<Value>> {
    Ok(Json(email::unsubscribe(&s, &v.token).await?))
}
async fn workspace_list(State(s): State<AppState>, a: Auth) -> Result<Json<Value>> {
    Ok(Json(webhook::list(&s, &a, None).await?))
}
async fn workspace_create(
    State(s): State<AppState>,
    a: Auth,
    Json(v): Json<webhook::Input>,
) -> Result<Json<Value>> {
    Ok(Json(webhook::write(&s, &a, None, None, v).await?))
}
async fn workspace_patch(
    State(s): State<AppState>,
    a: Auth,
    Path(e): Path<Uuid>,
    Json(v): Json<webhook::Input>,
) -> Result<Json<Value>> {
    Ok(Json(webhook::write(&s, &a, None, Some(e), v).await?))
}
async fn workspace_delete(
    State(s): State<AppState>,
    a: Auth,
    Path(e): Path<Uuid>,
) -> Result<Json<Value>> {
    Ok(Json(
        webhook::mutate(&s, &a, None, e, "delete", None).await?,
    ))
}
async fn workspace_rotate(
    State(s): State<AppState>,
    a: Auth,
    Path(e): Path<Uuid>,
) -> Result<Json<Value>> {
    Ok(Json(
        webhook::mutate(&s, &a, None, e, "rotate", None).await?,
    ))
}
async fn workspace_test(
    State(s): State<AppState>,
    a: Auth,
    Path(e): Path<Uuid>,
) -> Result<Json<Value>> {
    Ok(Json(webhook::mutate(&s, &a, None, e, "test", None).await?))
}
async fn workspace_deliveries(
    State(s): State<AppState>,
    a: Auth,
    Path(e): Path<Uuid>,
) -> Result<Json<Value>> {
    Ok(Json(webhook::deliveries(&s, &a, None, e).await?))
}
async fn workspace_retry(
    State(s): State<AppState>,
    a: Auth,
    Path((e, d)): Path<(Uuid, Uuid)>,
) -> Result<Json<Value>> {
    Ok(Json(
        webhook::mutate(&s, &a, None, e, "retry", Some(d)).await?,
    ))
}
async fn project_list(
    State(s): State<AppState>,
    a: Auth,
    Path(p): Path<Uuid>,
) -> Result<Json<Value>> {
    Ok(Json(webhook::list(&s, &a, Some(p)).await?))
}
async fn project_create(
    State(s): State<AppState>,
    a: Auth,
    Path(p): Path<Uuid>,
    Json(v): Json<webhook::Input>,
) -> Result<Json<Value>> {
    Ok(Json(webhook::write(&s, &a, Some(p), None, v).await?))
}
async fn project_patch(
    State(s): State<AppState>,
    a: Auth,
    Path((p, e)): Path<(Uuid, Uuid)>,
    Json(v): Json<webhook::Input>,
) -> Result<Json<Value>> {
    Ok(Json(webhook::write(&s, &a, Some(p), Some(e), v).await?))
}
async fn project_delete(
    State(s): State<AppState>,
    a: Auth,
    Path((p, e)): Path<(Uuid, Uuid)>,
) -> Result<Json<Value>> {
    Ok(Json(
        webhook::mutate(&s, &a, Some(p), e, "delete", None).await?,
    ))
}
async fn project_rotate(
    State(s): State<AppState>,
    a: Auth,
    Path((p, e)): Path<(Uuid, Uuid)>,
) -> Result<Json<Value>> {
    Ok(Json(
        webhook::mutate(&s, &a, Some(p), e, "rotate", None).await?,
    ))
}
async fn project_test(
    State(s): State<AppState>,
    a: Auth,
    Path((p, e)): Path<(Uuid, Uuid)>,
) -> Result<Json<Value>> {
    Ok(Json(
        webhook::mutate(&s, &a, Some(p), e, "test", None).await?,
    ))
}
async fn project_deliveries(
    State(s): State<AppState>,
    a: Auth,
    Path((p, e)): Path<(Uuid, Uuid)>,
) -> Result<Json<Value>> {
    Ok(Json(webhook::deliveries(&s, &a, Some(p), e).await?))
}
async fn project_retry(
    State(s): State<AppState>,
    a: Auth,
    Path((p, e, d)): Path<(Uuid, Uuid, Uuid)>,
) -> Result<Json<Value>> {
    Ok(Json(
        webhook::mutate(&s, &a, Some(p), e, "retry", Some(d)).await?,
    ))
}

async fn one_click(State(s): State<AppState>, Query(v): Query<Token>) -> Result<Json<Value>> {
    Ok(Json(email::unsubscribe(&s, &v.token).await?))
}
