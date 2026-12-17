//! [INPUT]: 依赖工作空间 HTTP 处理器、统一鉴权和请求限制。
//! [OUTPUT]: 组合构建规划、镜像与设备池、凭据、设备操作、通知与 ACP 策略路由。
//! [POS]: 控制平面 HTTP 接口入口。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
mod acp_policy;
pub(crate) mod ai_management;
mod artifact_gateway;
mod build_logs;
mod builds;
mod dashboard;
mod emissary_updates;
mod images;
mod lifecycle;
mod management;
mod node_installation;
mod node_operations;
mod notification_channels;
mod notification_health;
mod notifications;
mod personal_tokens;
mod projects;
mod registry_guard;
mod releases;
mod signing;
mod storage_credentials;
mod telemetry;
mod terminals;
mod webhooks;
mod workspaces;

use crate::{auth, state::AppState};
use axum::{
    Router,
    extract::DefaultBodyLimit,
    routing::{delete, get, patch, post, put},
};

pub fn mount_planning(
    router: Router,
    coordinator: artifactory_planning_coordinator::server::Coordinator,
    token: String,
) -> Router {
    router.nest(
        "/internal/planning",
        artifactory_planning_coordinator::server::router(coordinator, token),
    )
}

pub fn router(state: AppState) -> Router {
    health_routes()
        .merge(terminals::routes())
        .merge(node_operations::routes())
        .route(
            "/internal/webhook-events",
            post(webhooks::receive).layer(DefaultBodyLimit::max(768 * 1024)),
        )
        .route(
            "/api/v1/projects/{id}/build-triggers",
            get(webhooks::settings).put(webhooks::update),
        )
        .route(
            "/api/v1/projects/{id}/build-triggers/preview",
            post(webhooks::preview),
        )
        .route("/api/v1/projects/{id}/events", get(webhooks::events))
        .route(
            "/api/v1/projects/{id}/events/{delivery}/retry",
            post(webhooks::retry),
        )
        .nest(
            "/api/v1",
            notifications::routes().merge(notification_channels::routes()),
        )
        .route(
            "/api/v1/workspace/notification-health",
            get(notification_health::health),
        )
        .route(
            "/api/v1/workspace/notification-metrics",
            get(notification_health::metrics),
        )
        .route(
            "/api/v1/workspaces",
            get(workspaces::list).post(workspaces::create),
        )
        .route("/api/v1/workspaces/{slug}", get(workspaces::resolve))
        .route("/api/v1/projects/by-slug/{slug}", get(projects::resolve))
        .route(
            "/api/v1/projects/by-slug/{slug}/builds/{number}",
            get(builds::resolve),
        )
        .route(
            "/api/v1/workspace",
            get(workspaces::context).patch(workspaces::rename),
        )
        .route(
            "/api/v1/workspace/lifecycle",
            get(lifecycle::workspace_impact).post(lifecycle::workspace),
        )
        .route(
            "/api/v1/workspace/acp-policy",
            get(acp_policy::workspace).patch(acp_policy::update_workspace),
        )
        .route(
            "/api/v1/projects/{id}/acp-policy",
            get(acp_policy::project).patch(acp_policy::update_project),
        )
        .route(
            "/api/v1/projects/{id}/lifecycle",
            get(lifecycle::project_impact).post(lifecycle::project),
        )
        .route("/api/v1/operations", get(lifecycle::list))
        .route("/api/v1/operations/{id}", get(lifecycle::detail))
        .route("/api/v1/operations/{id}/cancel", post(lifecycle::cancel))
        .route("/api/v1/operations/{id}/retry", post(lifecycle::retry))
        .route(
            "/api/v1/workspace/members",
            get(workspaces::members).post(workspaces::add_member),
        )
        .route(
            "/api/v1/workspace/members/{id}",
            patch(workspaces::change_member).delete(workspaces::remove_member),
        )
        .route("/api/v1/workspace/owner", post(workspaces::transfer))
        .route(
            "/api/v1/workspace/invitations",
            get(workspaces::invitations).post(workspaces::invite),
        )
        .route(
            "/api/v1/workspace/invitations/{id}",
            delete(workspaces::revoke_invite),
        )
        .route("/api/v1/invitations/{token}", get(workspaces::preview))
        .route(
            "/api/v1/invitations/{token}/accept",
            post(workspaces::accept),
        )
        .route(
            "/api/v1/projects/{id}/member-options",
            get(workspaces::member_options),
        )
        .route(
            "/api/v1/projects/{id}/members",
            get(workspaces::project_members),
        )
        .route(
            "/api/v1/projects/{id}/members/{user}",
            put(workspaces::set_project_member).delete(workspaces::remove_project_member),
        )
        .route(
            "/api/v1/projects/{id}/node-access",
            put(workspaces::node_access),
        )
        .route("/api/v1/model-options", get(ai_management::model_options))
        .route(
            "/api/v1/model-profiles",
            get(ai_management::profiles).post(ai_management::create_profile),
        )
        .route(
            "/api/v1/model-profiles/{id}",
            patch(ai_management::update_profile).delete(ai_management::delete_profile),
        )
        .route(
            "/api/v1/builds/{id}/clarifications",
            post(ai_management::clarify),
        )
        .route("/api/v1/builds/{id}/plans", get(ai_management::plans))
        .route(
            "/api/v1/builds/{id}/planning/supplements",
            post(ai_management::supplement),
        )
        .route(
            "/api/v1/builds/{id}/planning/conversations",
            get(ai_management::conversations),
        )
        .route(
            "/api/v1/builds/{id}/planning/conversations/{run}/{generation}/messages",
            get(ai_management::messages),
        )
        .route(
            "/internal/artifact-resolve",
            post(artifact_gateway::resolve),
        )
        .route(
            "/api/v1/registry/token",
            get(crate::images::registry::token),
        )
        .route("/api/v1/image-tasks/{id}/report", post(images::report))
        .route(
            "/api/v1/image-tasks/{id}/publication",
            get(images::publication),
        )
        .route("/api/v1/images", get(images::list))
        .route("/api/v1/image-builders", get(images::builders))
        .route("/api/v1/image-builders/{name}", get(images::builder_detail))
        .route("/api/v1/image-builder-pools", get(images::builder_pools))
        .route(
            "/api/v1/image-builder-pools/{name}",
            patch(images::update_builder_pool),
        )
        .route(
            "/api/v1/image-executions/{id}/publish",
            post(images::publish),
        )
        .route("/api/v1/image-executions/{id}/logs", get(images::logs))
        .route(
            "/api/v1/projects/{id}/image-credentials",
            get(images::credentials).post(images::create_credential),
        )
        .route(
            "/api/v1/projects/{id}/image-credentials/{credential}",
            delete(images::disable_credential).put(images::update_credential),
        )
        .route("/api/v1/auth/login", post(auth::login))
        .route("/api/v1/auth/config", get(auth::registration_config))
        .route("/api/v1/auth/register", post(auth::register))
        .route("/api/v1/auth/logout", post(auth::logout))
        .route("/api/v1/auth/me", get(auth::me).patch(auth::update_profile))
        .route("/api/v1/auth/password", post(auth::change_password))
        .route(
            "/api/v1/auth/tokens",
            get(personal_tokens::list).post(personal_tokens::create),
        )
        .route("/api/v1/auth/tokens/{id}", delete(personal_tokens::revoke))
        .route(
            "/api/v1/storage-credentials",
            get(storage_credentials::list).post(storage_credentials::create),
        )
        .route(
            "/api/v1/storage-credentials/{id}",
            patch(storage_credentials::update).delete(storage_credentials::disable),
        )
        .route("/api/v1/overview", get(management::overview))
        .route("/api/v1/dashboard", get(dashboard::dashboard))
        .route("/api/v1/builds/{id}/activity", get(builds::activity))
        .route(
            "/api/v1/builds/{id}/artifact-verifications/{verification}/retry",
            post(builds::retry_artifact_verification),
        )
        .route(
            "/api/v1/users",
            get(workspaces::members).post(workspaces::add_member),
        )
        .route(
            "/api/v1/pools",
            get(management::pools).post(management::create_pool),
        )
        .route(
            "/api/v1/pools/{id}",
            patch(management::rename_pool).delete(management::delete_pool),
        )
        .route(
            "/api/v1/enrollment-tokens",
            post(management::enrollment_token),
        )
        .route(
            "/api/v1/system/node-installation",
            get(node_installation::settings).patch(node_installation::update_settings),
        )
        .route(
            "/api/v1/node-installation/options",
            get(node_installation::options),
        )
        .route("/api/v1/node-installation", post(node_installation::create))
        .route(
            "/api/v1/node-installation/installer.sh",
            get(node_installation::shell_installer),
        )
        .route(
            "/api/v1/node-installation/installer.ps1",
            get(node_installation::powershell_installer),
        )
        .route("/api/v1/nodes", get(management::nodes))
        .route("/api/v1/nodes/{id}", patch(management::update_node))
        .route("/api/v1/nodes/{id}/name", patch(management::rename_node))
        .route(
            "/api/v1/nodes/{id}/acp-policy",
            patch(acp_policy::update_device),
        )
        .route(
            "/api/v1/nodes/{id}/metadata",
            get(management::node_metadata),
        )
        .route("/api/v1/nodes/{id}/telemetry", get(telemetry::latest))
        .route(
            "/api/v1/nodes/{id}/telemetry/history",
            get(telemetry::history),
        )
        .route("/api/v1/nodes/{id}/inventory", get(telemetry::inventory))
        .route(
            "/api/v1/attempts/{id}/telemetry",
            get(telemetry::build_history),
        )
        .route("/api/v1/attempts/{id}/processes", get(telemetry::processes))
        .route(
            "/api/v1/emissary-releases",
            get(emissary_updates::releases).post(emissary_updates::import),
        )
        .route("/api/v1/emissary-version", get(emissary_updates::version))
        .route(
            "/api/v1/nodes/{id}/emissary-update",
            patch(emissary_updates::node_target).post(emissary_updates::request_update),
        )
        .route(
            "/api/v1/pools/{id}/emissary-update",
            patch(emissary_updates::pool_target),
        )
        .route("/api/v1/emissary-updates", get(emissary_updates::updates))
        .route(
            "/api/v1/emissary-updates/{id}/retry",
            post(emissary_updates::retry),
        )
        .route(
            "/api/v1/emissary-updates/{id}/cancel",
            post(emissary_updates::cancel),
        )
        .route(
            "/api/v1/credentials",
            get(management::credentials).post(management::create_credential),
        )
        .route(
            "/api/v1/credentials/{id}",
            patch(management::register_credential_origin)
                .put(management::update_credential)
                .delete(management::delete_credential),
        )
        .route("/api/v1/audit", get(management::audit))
        .merge(signing_routes())
        .route(
            "/api/v1/projects",
            get(projects::list).post(projects::create),
        )
        .route(
            "/api/v1/projects/{id}",
            get(projects::detail).patch(projects::update),
        )
        .route(
            "/api/v1/projects/{id}/releases",
            get(releases::project_list).post(releases::create),
        )
        .route("/api/v1/projects/{id}/builds", get(builds::project_list))
        .route("/api/v1/projects/{id}/refs", get(projects::refs))
        .route(
            "/api/v1/projects/{id}/build-platforms",
            get(projects::build_platforms),
        )
        .route("/api/v1/builds", get(builds::list))
        .route("/api/v1/builds/{id}", get(builds::detail))
        .route("/api/v1/builds/{id}/cancel", post(builds::cancel))
        .route("/api/v1/builds/{id}/events", get(build_logs::events))
        .route("/api/v1/builds/{id}/logs", get(build_logs::history))
        .route("/api/v1/jobs/{id}/retry", post(builds::retry))
        .route("/api/v1/artifacts", get(builds::artifacts))
        .route("/api/v1/artifacts/{id}/download", get(builds::download))
        .route("/api/v1/releases", get(builds::releases))
        .route(
            "/api/v1/releases/{id}",
            get(builds::release_detail).patch(releases::update),
        )
        .route(
            "/api/v1/releases/{id}/builds",
            get(releases::builds).post(releases::create_build),
        )
        .route("/api/v1/releases/{id}/publish", post(releases::publish))
        .route("/api/v1/releases/{id}/manifest", get(releases::manifest))
        .route("/api/v1/releases/{id}/checksums", get(releases::checksums))
        .route(
            "/internal/registry-manifest-authorize",
            post(registry_guard::authorize),
        )
        .layer(DefaultBodyLimit::max(512 * 1024))
        .layer(tower_http::trace::TraceLayer::new_for_http())
        .with_state(state.clone())
        .merge(crate::planning_bridge::routes(state.clone()))
        .merge(crate::source_tasks::routes(state))
}

fn signing_routes() -> Router<AppState> {
    Router::new()
        .route(
            "/api/v1/projects/{id}/signing-preview",
            get(signing::preview),
        )
        .route(
            "/api/v1/signing/credentials",
            get(signing::credentials).post(signing::create),
        )
        .route(
            "/api/v1/signing/credentials/{id}/versions",
            post(signing::version),
        )
        .route(
            "/api/v1/signing/profiles",
            get(signing::profiles).post(signing::create_profile),
        )
        .route("/api/v1/signing/{resource}/{id}", patch(signing::enabled))
        .route(
            "/api/v1/projects/{id}/signing-defaults",
            get(signing::defaults).put(signing::set_defaults),
        )
        .layer(DefaultBodyLimit::max(3 * 1024 * 1024))
}

pub(crate) fn health_routes() -> Router<AppState> {
    Router::new().route("/readyz", get(readiness)).route(
        "/healthz",
        get(|| async { axum::Json(serde_json::json!({"status":"ok","version":crate::VERSION})) }),
    )
}

async fn readiness(
    axum::extract::State(state): axum::extract::State<AppState>,
) -> axum::http::StatusCode {
    if state.coordination.is_draining() {
        return axum::http::StatusCode::SERVICE_UNAVAILABLE;
    }
    match tokio::time::timeout(std::time::Duration::from_secs(1), state.store.ready()).await {
        Ok(Ok(_)) => axum::http::StatusCode::OK,
        _ => axum::http::StatusCode::SERVICE_UNAVAILABLE,
    }
}
