//! [INPUT]: 依赖网关身份、项目授权和触发规则合同。
//! [OUTPUT]: 提供事件接收及项目触发配置、预览、历史与重试接口。
//! [POS]: Webhook HTTP 边界；签名仅在可信 Control 内部验证。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::{
    auth::{Auth, WorkspaceState},
    error::Result,
    state::AppState,
    webhooks::{
        matching, providers,
        types::{Envelope, Event, SettingsInput},
    },
};
use axum::{
    Json,
    extract::Path,
    http::{HeaderMap, StatusCode},
};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PreviewInput {
    pub event: Event,
}

pub async fn receive(
    axum::extract::State(state): axum::extract::State<AppState>,
    headers: HeaderMap,
    Json(input): Json<Envelope>,
) -> Result<(StatusCode, Json<Value>)> {
    super::artifact_gateway::authorize_gateway(&headers)?;
    let receipt = state
        .store
        .receive_webhook(&input, &state.settings.master_key)
        .await?;
    Ok((StatusCode::ACCEPTED, Json(receipt)))
}

pub async fn settings(
    WorkspaceState(state): WorkspaceState,
    auth: Auth,
    Path(project): Path<Uuid>,
) -> Result<Json<Value>> {
    auth.project(project, "read")?;
    let value = state
        .store
        .for_auth(&auth)
        .build_trigger_settings(project, &state.settings.public_url)
        .await?;
    Ok(Json(value))
}

pub async fn update(
    WorkspaceState(state): WorkspaceState,
    auth: Auth,
    Path(project): Path<Uuid>,
    Json(input): Json<SettingsInput>,
) -> Result<Json<Value>> {
    auth.project(project, "admin")?;
    state
        .store
        .for_auth(&auth)
        .update_build_triggers(project, &input, &state.settings.master_key)
        .await?;
    Ok(Json(
        state
            .store
            .for_auth(&auth)
            .build_trigger_settings(project, &state.settings.public_url)
            .await?,
    ))
}

pub async fn preview(
    WorkspaceState(state): WorkspaceState,
    auth: Auth,
    Path(project): Path<Uuid>,
    Json(PreviewInput { mut event }): Json<PreviewInput>,
) -> Result<Json<Vec<Value>>> {
    auth.project(project, "admin")?;
    providers::validate_event(&mut event).map_err(crate::error::ApiError::BadRequest)?;
    let store = state.store.for_auth(&auth);
    let config = store
        .build_trigger_settings(project, &state.settings.public_url)
        .await?;
    let rules: Vec<crate::webhooks::types::TriggerRule> =
        serde_json::from_value(config["rules"].clone()).map_err(anyhow::Error::from)?;
    let endpoint = &config["endpoint"];
    let repository_matches = endpoint["provider"] == event.provider
        && crate::store::same_webhook_repository(
            endpoint["repository_url"].as_str().unwrap_or_default(),
            &event.repository_url,
        )
        && endpoint["repository_id"]
            .as_str()
            .is_none_or(|id| Some(id) == event.repository_id.as_deref());
    let mut outcomes = Vec::with_capacity(rules.len());
    for rule in &rules {
        if !repository_matches {
            outcomes
                .push(json!({"rule_id":rule.id,"matched":false,"reason":"repository_mismatch"}));
            continue;
        }
        if let Err(reason) = matching::validate_rule(rule) {
            outcomes.push(json!({"rule_id":rule.id,"matched":false,"reason":reason}));
            continue;
        }
        let outcome = matching::evaluate(rule, &event);
        let version_action = if outcome.matched {
            let version = outcome
                .version
                .as_deref()
                .ok_or(crate::error::ApiError::NotFound)?;
            Some(if store.release_version_exists(project, version).await? {
                "reuse"
            } else {
                "create"
            })
        } else {
            None
        };
        outcomes.push(json!({
            "rule_id":rule.id,
            "matched":outcome.matched,
            "reason":outcome.reason,
            "version":outcome.version,
            "version_action": version_action,
            "reference":outcome.reference,
        }));
    }
    Ok(Json(outcomes))
}

pub async fn events(
    WorkspaceState(state): WorkspaceState,
    auth: Auth,
    Path(project): Path<Uuid>,
) -> Result<Json<Vec<Value>>> {
    auth.project(project, "read")?;
    Ok(Json(
        state.store.for_auth(&auth).webhook_events(project).await?,
    ))
}

pub async fn retry(
    WorkspaceState(state): WorkspaceState,
    auth: Auth,
    Path((project, delivery)): Path<(Uuid, Uuid)>,
) -> Result<Json<Value>> {
    auth.project(project, "admin")?;
    state
        .store
        .for_auth(&auth)
        .retry_webhook(project, delivery)
        .await?;
    Ok(Json(json!({"queued":true})))
}
