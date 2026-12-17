//! [INPUT]: 依赖工作空间鉴权、模型配置存储与规划状态。
//! [OUTPUT]: 提供模型配置、按运行回答和补充要求、受权对话。仅活动规划允许预览。
//! [POS]: AI 规划的管理入口；构建执行由独立节点负责。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::auth::WorkspaceState;
pub use crate::store::ProfileInput;
use crate::store::dto;
use crate::{
    auth::Auth,
    error::{ApiError, Result},
};
use axum::{
    Json,
    extract::{Path, Query},
};
use serde_json::{Value, json};
use uuid::Uuid;

fn validate(insecure_dev: bool, input: &ProfileInput) -> Result<()> {
    let url = url::Url::parse(&input.base_url)
        .map_err(|_| ApiError::BadRequest("invalid model endpoint".into()))?;
    if input.name.trim().is_empty()
        || input.name.len() > 100
        || input.model.is_empty()
        || input.model.len() > 200
        || ![
            "openai-completions",
            "openai-responses",
            "anthropic-messages",
        ]
        .contains(&input.api.as_str())
        || url.host_str().is_none()
        || !(url.scheme() == "https" || insecure_dev && url.scheme() == "http")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || !input.parameters.is_object()
        || input.parameters.to_string().len() > 8192
        || input.api_key.len() > 8192
        || input.api_key.contains(['\0', '\r', '\n'])
        || !(1..=100).contains(&input.max_calls)
        || !(30..=3600).contains(&input.timeout_seconds)
    {
        return Err(ApiError::BadRequest("invalid model configuration".into()));
    }
    // 参数只描述推理选项和协议能力，不能覆盖认证或端点。
    let allowed = [
        "thinking_level",
        "max_tokens",
        "context_window",
        "temperature",
        "requests_per_minute",
        "compat",
    ];
    if input
        .parameters
        .as_object()
        .unwrap()
        .keys()
        .any(|key| !allowed.contains(&key.as_str()))
    {
        return Err(ApiError::BadRequest("unsupported model parameter".into()));
    }
    for (key, value) in input.parameters.as_object().unwrap() {
        let valid = match key.as_str() {
            "thinking_level" => value.as_str().is_some_and(|level| {
                ["off", "minimal", "low", "medium", "high", "xhigh", "max"].contains(&level)
            }),
            "max_tokens" => value.as_u64().is_some_and(|n| (1..=1_000_000).contains(&n)),
            "context_window" => value
                .as_u64()
                .is_some_and(|n| (1024..=10_000_000).contains(&n)),
            "requests_per_minute" => value.as_u64().is_some_and(|n| (1..=600).contains(&n)),
            "temperature" => value.as_f64().is_some_and(|n| (0.0..=2.0).contains(&n)),
            "compat" => valid_chat_compatibility(&input.api, value),
            _ => false,
        };
        if !valid {
            return Err(ApiError::BadRequest(format!(
                "invalid model parameter: {key}"
            )));
        }
    }
    Ok(())
}

fn valid_chat_compatibility(api: &str, value: &Value) -> bool {
    api == "openai-completions"
        && value.as_object().is_some_and(|options| {
            options.iter().all(|(key, value)| {
                let Some(value) = value.as_str() else {
                    return false;
                };
                match key.as_str() {
                    "system_role" => ["system", "developer"].contains(&value),
                    "thinking_format" => {
                        ["none", "reasoning_effort", "enable_thinking", "thinking"].contains(&value)
                    }
                    "max_tokens_field" => ["max_tokens", "max_completion_tokens"].contains(&value),
                    _ => false,
                }
            })
        })
}

pub async fn profiles(
    WorkspaceState(state): WorkspaceState,
    auth: Auth,
) -> Result<Json<Vec<dto::ModelProfile>>> {
    auth.session_role("admin")?;
    Ok(Json(state.store.model_profiles().await?))
}

pub async fn model_options(
    WorkspaceState(state): WorkspaceState,
    auth: Auth,
) -> Result<Json<Vec<dto::ModelOption>>> {
    auth.session_role("viewer")?;
    Ok(Json(state.store.model_options().await?))
}
pub async fn create_profile(
    WorkspaceState(state): WorkspaceState,
    auth: Auth,
    Json(input): Json<ProfileInput>,
) -> Result<Json<Value>> {
    auth.session_role("admin")?;
    validate(state.settings.insecure_dev, &input)?;
    if input.api_key.is_empty() {
        return Err(ApiError::BadRequest("model API key is required".into()));
    }
    let id = Uuid::new_v4();
    state
        .store
        .save_model_profile(&state.settings.master_key, id, input, false)
        .await?;
    state
        .audit(auth.user_id, "model_profile_created", id, json!({}))
        .await?;
    Ok(Json(json!({"id":id})))
}
pub async fn update_profile(
    WorkspaceState(state): WorkspaceState,
    auth: Auth,
    Path(id): Path<Uuid>,
    Json(input): Json<ProfileInput>,
) -> Result<Json<Value>> {
    auth.session_role("admin")?;
    validate(state.settings.insecure_dev, &input)?;
    state
        .store
        .save_model_profile(&state.settings.master_key, id, input, true)
        .await?;
    state
        .audit(auth.user_id, "model_profile_updated", id, json!({}))
        .await?;
    Ok(Json(json!({"ok":true})))
}
pub async fn delete_profile(
    WorkspaceState(state): WorkspaceState,
    auth: Auth,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    auth.session_role("admin")?;
    state.store.delete_model_profile(id).await?;
    state
        .audit(auth.user_id, "model_profile_deleted", id, json!({}))
        .await?;
    Ok(Json(json!({"ok":true})))
}

pub async fn clarify(
    WorkspaceState(state): WorkspaceState,
    auth: Auth,
    Path(id): Path<Uuid>,
    Json(input): Json<Value>,
) -> Result<Json<Value>> {
    let answer = input
        .get("answer")
        .and_then(Value::as_str)
        .filter(|v| !v.trim().is_empty() && v.len() <= 8000)
        .ok_or_else(|| ApiError::BadRequest("answer is required".into()))?;
    let run = input
        .get("run_id")
        .map(|v| {
            v.as_str()
                .and_then(|id| Uuid::parse_str(id).ok())
                .ok_or_else(|| ApiError::BadRequest("invalid run_id".into()))
        })
        .transpose()?;
    state.store.clarify_build(id, answer, run, &auth).await?;
    state
        .audit(auth.user_id, "build_clarified", id, json!({}))
        .await?;
    Ok(Json(json!({"ok":true})))
}
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct PlanningSupplement {
    run_id: Uuid,
    message: String,
}

pub(super) async fn supplement(
    WorkspaceState(state): WorkspaceState,
    auth: Auth,
    Path(build): Path<Uuid>,
    Json(input): Json<PlanningSupplement>,
) -> Result<Json<Value>> {
    let run = state
        .store
        .supplement_planning(build, input.run_id, &input.message, &auth)
        .await?;
    Ok(Json(json!({"run_id":run})))
}

pub async fn plans(
    WorkspaceState(state): WorkspaceState,
    auth: Auth,
    Path(id): Path<Uuid>,
) -> Result<Json<dto::BuildPlans>> {
    Ok(Json(
        crate::planning_runtime::plans(&state.store, id, &auth, |run| async move {
            crate::planning_bridge::coordinator()?
                .post("/v1/get", &json!({"run_id":run}))
                .await
        })
        .await?,
    ))
}

pub async fn conversations(
    WorkspaceState(state): WorkspaceState,
    auth: Auth,
    Path(build): Path<Uuid>,
) -> Result<Json<Value>> {
    let context = state.store.conversation_context(build).await?;
    let project: Uuid = context["project_id"]
        .as_str()
        .ok_or(ApiError::NotFound)?
        .parse()
        .map_err(anyhow::Error::from)?;
    auth.project(project, "read")?;
    let mut conversations = Vec::new();
    for run in context["runs"].as_array().ok_or(ApiError::NotFound)? {
        let result: Value = crate::planning_bridge::coordinator()?
            .post(
                "/v1/conversations",
                &json!({"run_id":run["run_id"],"workspace_id":auth.workspace_id,"project_id":project}),
            )
            .await?;
        if let Some(items) = result["conversations"].as_array() {
            for item in items {
                let mut item = item.clone();
                item["purpose"] = run["purpose"].clone();
                conversations.push(item);
            }
        }
    }
    Ok(Json(json!({"conversations":conversations})))
}

#[derive(serde::Deserialize)]
pub struct MessagePage {
    after: Option<i64>,
    limit: Option<usize>,
    preview: Option<bool>,
}
pub async fn messages(
    WorkspaceState(state): WorkspaceState,
    auth: Auth,
    Path((build, run, generation)): Path<(Uuid, Uuid, i64)>,
    Query(page): Query<MessagePage>,
) -> Result<Json<Value>> {
    let context = state.store.conversation_context(build).await?;
    let project: Uuid = context["project_id"]
        .as_str()
        .ok_or(ApiError::NotFound)?
        .parse()
        .map_err(anyhow::Error::from)?;
    auth.project(project, "read")?;
    if generation < 1 {
        return Err(ApiError::NotFound);
    }
    let requested = run.to_string();
    let scope = context["runs"]
        .as_array()
        .and_then(|runs| runs.iter().find(|item| item["run_id"] == requested))
        .ok_or(ApiError::NotFound)?;
    let preview = page.preview == Some(true) && scope["preview"] == true;
    Ok(Json(
        crate::planning_bridge::coordinator()?
            .post(
                "/v1/conversation/messages",
                &json!({"run_id":run,"workspace_id":auth.workspace_id,"project_id":project,
            "generation":generation,"after":page.after.unwrap_or(0),
            "limit":page.limit.unwrap_or(50).min(100),"preview":preview}),
            )
            .await?,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn profile(api: &str, model: &str, parameters: Value) -> ProfileInput {
        serde_json::from_value(json!({
            "name": "compatible endpoint", "api": api,
            "base_url": "https://model.example/v1", "model": model,
            "parameters": parameters
        }))
        .unwrap()
    }

    #[test]
    fn chat_compatibility_accepts_explicit_capabilities_for_any_model_name() {
        for model in ["qwen4-max", "vendor/future-model", "private-model-alias"] {
            for compat in [
                json!({}),
                json!({"system_role":"system"}),
                json!({"system_role":"developer","thinking_format":"reasoning_effort","max_tokens_field":"max_completion_tokens"}),
                json!({"thinking_format":"enable_thinking","max_tokens_field":"max_tokens"}),
                json!({"thinking_format":"thinking"}),
                json!({"thinking_format":"none"}),
            ] {
                let input = profile(
                    "openai-completions",
                    model,
                    json!({"thinking_level":"medium","compat":compat}),
                );
                assert!(
                    validate(false, &input).is_ok(),
                    "{model}: {}",
                    input.parameters
                );
            }
        }
    }

    #[test]
    fn chat_compatibility_rejects_unknown_fields_types_and_values() {
        for compat in [
            Value::Null,
            json!([]),
            json!("system"),
            json!(true),
            json!({"headers":{"Authorization":"override"}}),
            json!({"api_key":"override"}),
            json!({"system_role":"user"}),
            json!({"system_role":null}),
            json!({"thinking_format":"qwen"}),
            json!({"thinking_format":false}),
            json!({"max_tokens_field":"tokens"}),
            json!({"max_tokens_field":8192}),
        ] {
            let input = profile("openai-completions", "custom", json!({"compat":compat}));
            assert!(validate(false, &input).is_err(), "{}", input.parameters);
        }
    }

    #[test]
    fn chat_compatibility_cannot_be_applied_to_other_protocols() {
        for api in ["openai-responses", "anthropic-messages"] {
            assert!(validate(false, &profile(api, "custom", json!({"compat":{}}))).is_err());
            assert!(
                validate(
                    false,
                    &profile(api, "custom", json!({"thinking_level":"medium"}))
                )
                .is_ok()
            );
        }
    }
}
