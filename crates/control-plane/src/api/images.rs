//! [INPUT]: 依赖全局管理员会话、项目权限、执行令牌和仓库内容校验。
//! [OUTPUT]: 提供双模式镜像回执、历史分页、池配置、执行诊断及外仓分发。
//! [POS]: 人员 API 与工作 Pod API 使用独立认证边界。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::{
    auth::{AccountAuth, Auth, WorkspaceState},
    crypto,
    error::{ApiError, Result},
    images,
    state::AppState,
    store::images::UpdateImageCredential,
};
use artifactory_image_protocol::{RegistryLogin, Report};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, header},
    response::IntoResponse,
};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;
fn bearer(headers: &HeaderMap) -> Result<&str> {
    headers
        .get("authorization")
        .and_then(|h| h.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .ok_or(ApiError::Unauthorized)
}
async fn task(state: &AppState, id: Uuid, headers: &HeaderMap) -> Result<(bool, String)> {
    let token = bearer(headers)?.to_owned();
    let publisher = state
        .store
        .image_token(id, &token)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    Ok((publisher, token))
}
pub async fn report(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    headers: HeaderMap,
    Json(report): Json<Report>,
) -> Result<Json<Value>> {
    let (publisher, token) = task(&state, id, &headers).await?;
    if matches!(report, Report::Published { .. }) && !publisher
        || matches!(report, Report::Platform { .. } | Report::Built { .. }) && publisher
    {
        return Err(ApiError::Forbidden);
    }
    let e = state.store.image_execution(id).await?;
    if let Report::Published { digest } = &report
        && publisher
        && e.published_digest.as_ref() == Some(digest)
    {
        return Ok(Json(json!({"ok":true})));
    }
    if !state.store.image_live(id).await? {
        return Err(ApiError::Conflict(
            "image execution is stale or canceled".into(),
        ));
    }
    images::verify_report(&state, &e, &token, &report).await?;
    let object = if let Report::Log {
        platform,
        sequence,
        text,
    } = &report
    {
        if !(publisher && platform == "publish"
            || !publisher && crate::store::images::report_platform(&e, platform))
            || *sequence <= 0
            || text.len() > 16384
        {
            return Err(ApiError::BadRequest("invalid image log".into()));
        }
        let hash = crypto::hash(text);
        let key = format!(
            "{}/{}/image-logs/{id}/{platform}/{sequence}-{hash}",
            e.workspace_id, e.project_id
        );
        state.storage.put(&key, text.as_bytes().to_vec()).await?;
        Some((key, hash))
    } else {
        None
    };
    state
        .store
        .image_report(
            id,
            publisher,
            &report,
            object.as_ref().map(|(k, h)| (k.as_str(), h.as_str())),
        )
        .await?;
    Ok(Json(json!({"ok":true})))
}
pub async fn publication(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    headers: HeaderMap,
) -> Result<Json<Value>> {
    let (publisher, _) = task(&state, id, &headers).await?;
    if !publisher || !state.store.image_live(id).await? {
        return Err(ApiError::Forbidden);
    }
    let e = state.store.image_execution(id).await?;
    artifactory_image_protocol::index(&e.spec.platforms, &e.results)?;
    Ok(Json(
        serde_json::to_value(e.results).map_err(anyhow::Error::from)?,
    ))
}
pub async fn list(
    WorkspaceState(state): WorkspaceState,
    auth: Auth,
    Query(query): Query<crate::store::delivery_history::HistoryQuery>,
) -> Result<Json<Value>> {
    if let Some(project) = query.project_id {
        auth.project(project, "read")?;
    }
    let projects = auth
        .visible_projects()
        .unwrap_or_default()
        .into_iter()
        .filter(|p| auth.project(*p, "read").is_ok())
        .collect::<Vec<_>>();
    Ok(Json(state.store.image_catalog(&projects, query).await?))
}

#[derive(Deserialize)]
pub(super) struct BuilderDetailQuery {
    uid: Uuid,
}

pub(super) async fn builders(
    WorkspaceState(state): WorkspaceState,
    auth: Auth,
) -> Result<Json<images::builders::BuilderPage>> {
    Ok(Json(images::builders::list(&state.store, &auth).await?))
}

pub(super) async fn builder_detail(
    WorkspaceState(state): WorkspaceState,
    auth: Auth,
    Path(name): Path<String>,
    Query(query): Query<BuilderDetailQuery>,
) -> Result<Json<images::builders::BuilderDetail>> {
    Ok(Json(
        images::builders::detail(&state.store, &auth, &name, query.uid).await?,
    ))
}

pub(super) async fn builder_pools(
    State(state): State<AppState>,
    account: AccountAuth,
) -> Result<impl IntoResponse> {
    use images::pool_settings::{self, PoolSettingsPage};

    let settings = if state.store.system_administrator(account.user_id).await? {
        pool_settings::list().await?
    } else {
        PoolSettingsPage {
            can_edit: false,
            items: Vec::new(),
        }
    };
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(settings)))
}

pub(super) async fn update_builder_pool(
    State(state): State<AppState>,
    account: AccountAuth,
    Path(name): Path<String>,
    Json(input): Json<images::pool_settings::PoolUpdate>,
) -> Result<impl IntoResponse> {
    if !state.store.system_administrator(account.user_id).await? {
        return Err(ApiError::Forbidden);
    }
    let settings = images::pool_settings::update(&name, input).await?;
    if let Err(error) = state
        .audit(
            account.user_id,
            "image_builder_pool_updated",
            &name,
            json!({}),
        )
        .await
    {
        // Kubernetes 已保存配置，审计失败不能将成功写入报为可重试错误。
        tracing::error!(%error, pool = %name, "failed to audit image builder pool update");
    }
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(settings)))
}

pub async fn credentials(
    WorkspaceState(state): WorkspaceState,
    auth: Auth,
    Path(id): Path<Uuid>,
) -> Result<Json<Vec<Value>>> {
    auth.project(id, "read")?;
    Ok(Json(state.store.image_credentials(id).await?))
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Material {
    Registry { name: String, login: RegistryLogin },
    Secret { name: String, value: String },
}
pub async fn create_credential(
    WorkspaceState(state): WorkspaceState,
    auth: Auth,
    Path(project): Path<Uuid>,
    Json(material): Json<Material>,
) -> Result<Json<Value>> {
    auth.project(project, "admin")?;
    let id = Uuid::new_v4();
    let (name, registry_origin, bytes) = match material {
        Material::Registry { name, login } => {
            login.validate(state.settings.insecure_dev)?;
            (
                name,
                Some(
                    url::Url::parse(&login.endpoint)
                        .map_err(anyhow::Error::from)?
                        .origin()
                        .ascii_serialization(),
                ),
                serde_json::to_vec(&login).map_err(anyhow::Error::from)?,
            )
        }
        Material::Secret { name, value } => (name, None, value.into_bytes()),
    };
    if name.trim().is_empty() || name.len() > 100 || bytes.is_empty() || bytes.len() > 128 * 1024 {
        return Err(ApiError::BadRequest("invalid image credential".into()));
    }
    let envelope = crypto::seal_context(
        &state.settings.master_key,
        &bytes,
        format!("image-credential/{project}/{id}").as_bytes(),
    )?;
    state
        .store
        .save_image_credential(project, id, &name, registry_origin.as_deref(), &envelope)
        .await?;
    state
        .audit(
            auth.user_id,
            "image_credential.create",
            id,
            json!({"project":project,"kind":if registry_origin.is_some(){"registry"}else{"secret"}}),
        )
        .await?;
    Ok(Json(json!({"id":id})))
}
pub async fn disable_credential(
    WorkspaceState(state): WorkspaceState,
    auth: Auth,
    Path((project, credential)): Path<(Uuid, Uuid)>,
) -> Result<Json<Value>> {
    auth.project(project, "admin")?;
    state
        .store
        .disable_image_credential(project, credential)
        .await?;
    Ok(Json(json!({"ok":true})))
}

pub(super) async fn update_credential(
    WorkspaceState(state): WorkspaceState,
    auth: Auth,
    Path((project, credential)): Path<(Uuid, Uuid)>,
    Json(input): Json<UpdateImageCredential>,
) -> Result<Json<Value>> {
    auth.project(project, "admin")?;
    state
        .store
        .update_image_credential(
            project,
            credential,
            auth.user_id,
            &state.settings.master_key,
            input,
        )
        .await?;
    Ok(Json(json!({"ok":true})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Publish {
    credential_id: Option<Uuid>,
    repository: Option<String>,
}
pub async fn publish(
    WorkspaceState(state): WorkspaceState,
    auth: Auth,
    Path(id): Path<Uuid>,
    Json(input): Json<Publish>,
) -> Result<Json<Value>> {
    let e = state.store.image_execution(id).await?;
    auth.project(e.project_id, "release")?;
    if !images::enabled() {
        return Err(ApiError::Conflict(images::DISABLED_MESSAGE.into()));
    }
    if input.credential_id.is_none()
        || input
            .repository
            .as_deref()
            .is_none_or(|repo| !artifactory_image_protocol::repository(repo))
    {
        return Err(ApiError::BadRequest(
            "external distribution requires credential_id and repository".into(),
        ));
    }
    let publication = Uuid::new_v4();
    let token = crypto::token();
    state
        .store
        .request_image_publication(
            id,
            publication,
            input.credential_id,
            input.repository.as_deref(),
            &[],
            &crypto::hash(&token),
        )
        .await?;
    if let Err(error) = images::save_publication(&state, publication, &token).await {
        state.store.finish_image(publication, "failed").await?;
        return Err(error.into());
    }
    Ok(Json(json!({"id":publication})))
}
#[derive(Deserialize)]
pub struct Cursor {
    #[serde(default)]
    after: i64,
}
pub async fn logs(
    WorkspaceState(state): WorkspaceState,
    auth: Auth,
    Path(id): Path<Uuid>,
    Query(cursor): Query<Cursor>,
) -> Result<Json<Value>> {
    let e = state.store.image_execution(id).await?;
    auth.project(e.project_id, "read")?;
    let mut result = Vec::new();
    for row in state.store.image_log_keys(id, cursor.after).await? {
        let bytes = state
            .storage
            .get_log(row["object_key"].as_str().ok_or(ApiError::NotFound)?)
            .await?;
        result.push(json!({"id":row["id"],"platform":row["platform"],"sequence":row["sequence"],"text":String::from_utf8_lossy(&bytes)}));
    }
    Ok(Json(json!(result)))
}
