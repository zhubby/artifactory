//! [INPUT]: 依赖会话授权、ACP 协议校验与并发安全的策略存储。
//! [OUTPUT]: 提供设备 ACP 开关和工作空间及项目策略。
//! [POS]: 由管理员配置设备委派、模型来源、适配器和制品核验。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::{
    auth::{Auth, WorkspaceState},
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
    #[serde(default, rename = "enabled", skip_serializing)]
    _legacy_enabled: Option<bool>,
    model_origins: Vec<String>,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ProjectPolicy {
    #[serde(default, rename = "enabled", skip_serializing)]
    _legacy_enabled: Option<bool>,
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

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct DevicePolicy {
    enabled: bool,
}

pub(super) async fn update_device(
    WorkspaceState(state): WorkspaceState,
    auth: Auth,
    Path(id): Path<Uuid>,
    Json(policy): Json<DevicePolicy>,
) -> Result<Json<DevicePolicy>> {
    auth.session_role("admin")?;
    state.store.update_device_acp(id, policy.enabled).await?;
    Ok(Json(policy))
}

pub(super) async fn workspace(
    WorkspaceState(state): WorkspaceState,
    auth: Auth,
) -> Result<Json<Value>> {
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
    WorkspaceState(state): WorkspaceState,
    auth: Auth,
    Json(update): Json<PolicyUpdate<WorkspacePolicy>>,
) -> Result<Json<Value>> {
    auth.session_role("admin")?;
    if !update.policy.model_origins.is_empty() && !valid_model_origins(&update.policy.model_origins)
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
    WorkspaceState(state): WorkspaceState,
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
    WorkspaceState(state): WorkspaceState,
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
        .is_some_and(|rule| !crate::store::artifact_verification::valid_rule(rule))
    {
        return Err(ApiError::BadRequest(
            "invalid artifact verification rule".into(),
        ));
    }
    let priority = &update.policy.adapter_priority;
    let mut unique = HashSet::new();
    if priority.len() > MAX_ADAPTERS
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
