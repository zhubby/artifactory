//! [INPUT]: 依赖会话授权、ACP 协议校验与并发安全的策略存储。
//! [OUTPUT]: 提供工作空间和项目 ACP 策略的读取与更新。
//! [POS]: 配置诊断授权与模型来源的管理员 HTTP 边界。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::{
    auth::{Auth, TenantState},
    error::{ApiError, Result},
    store::acp_policy::AcpPolicyScope,
};
use artifactory_emissary_protocol::{
    acp::MAX_ADAPTERS,
    acp_capabilities::{valid_adapter_id, valid_model_origins},
};
use axum::{Json, extract::Path};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;
use uuid::Uuid;

#[derive(Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct WorkspacePolicy {
    enabled: bool,
    model_origins: Vec<String>,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ProjectPolicy {
    enabled: bool,
    adapter_priority: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    artifact_verification_rule: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct PolicyUpdate<T> {
    expected: T,
    policy: T,
}

pub(super) async fn workspace(TenantState(state): TenantState, auth: Auth) -> Result<Json<Value>> {
    auth.session_role("admin")?;
    Ok(Json(
        state
            .store
            .acp_policy(
                AcpPolicyScope::Workspace,
                &json!(WorkspacePolicy::default()),
            )
            .await?,
    ))
}

pub(super) async fn update_workspace(
    TenantState(state): TenantState,
    auth: Auth,
    Json(update): Json<PolicyUpdate<WorkspacePolicy>>,
) -> Result<Json<Value>> {
    auth.session_role("admin")?;
    if (update.policy.enabled || !update.policy.model_origins.is_empty())
        && !valid_model_origins(&update.policy.model_origins)
    {
        return Err(ApiError::BadRequest("invalid ACP model origins".into()));
    }
    Ok(Json(
        state
            .store
            .update_acp_policy(
                AcpPolicyScope::Workspace,
                &json!(WorkspacePolicy::default()),
                json!(update.expected),
                json!(update.policy),
            )
            .await?,
    ))
}

pub(super) async fn project(
    TenantState(state): TenantState,
    auth: Auth,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>> {
    auth.session_role("viewer")?;
    auth.project(id, "admin")?;
    Ok(Json(
        state
            .store
            .acp_policy(
                AcpPolicyScope::Project(id),
                &json!(ProjectPolicy::default()),
            )
            .await?,
    ))
}

pub(super) async fn update_project(
    TenantState(state): TenantState,
    auth: Auth,
    Path(id): Path<Uuid>,
    Json(update): Json<PolicyUpdate<ProjectPolicy>>,
) -> Result<Json<Value>> {
    auth.session_role("viewer")?;
    auth.project(id, "admin")?;
    if update
        .policy
        .artifact_verification_rule
        .as_deref()
        .is_some_and(|rule| {
            !update.policy.enabled || !crate::store::artifact_verification::valid_rule(rule)
        })
    {
        return Err(ApiError::BadRequest(
            "invalid artifact verification rule".into(),
        ));
    }
    let priority = &update.policy.adapter_priority;
    let mut unique = HashSet::new();
    if (update.policy.enabled && priority.is_empty())
        || priority.len() > MAX_ADAPTERS
        || !priority
            .iter()
            .all(|id| valid_adapter_id(id) && unique.insert(id))
    {
        return Err(ApiError::BadRequest("invalid ACP adapter priority".into()));
    }
    Ok(Json(
        state
            .store
            .update_acp_policy(
                AcpPolicyScope::Project(id),
                &json!(ProjectPolicy::default()),
                json!(update.expected),
                json!(update.policy),
            )
            .await?,
    ))
}
