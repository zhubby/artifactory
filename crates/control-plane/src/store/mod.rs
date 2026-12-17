//! [INPUT]: 依赖 Toasty 连接、工作空间作用域和业务存储。
//! [OUTPUT]: 组合交付历史、本地核验、ACP 策略、设备地址、安装凭证、对象存储凭据及迁移。
//! [POS]: 业务服务与数据库的统一入口。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
//! Persistence operations for the control plane.
use artifactory_database::{params, sql};

pub(crate) mod acp;
mod acp_candidates;
mod acp_maintenance;
pub(crate) mod acp_model;
pub(crate) mod acp_policy;
pub(crate) mod artifact_verification;
pub(crate) mod audit;
mod auth;
mod identity_verification;
pub mod lifecycle;
mod lifecycle_cleanup;
pub mod terminals;
mod workspace_scope;
pub use workspace_scope::{NodeAccess, NodeAccessMode};
mod build_activity;
mod dashboard;
pub(crate) mod delivery_history;
pub mod dto;
mod management;
pub(crate) use management::{UpdateCredential, encrypted_git_credential, git_credential_origin};
mod models;
mod node_installation;
pub mod node_operations;
pub mod notifications;
mod personal_tokens;
pub(crate) use personal_tokens::PersonalTokenIdentity;
mod build_trigger_execution;
pub(crate) use build_trigger_execution::same_repository as same_webhook_repository;
mod build_triggers;
mod planning_management;
mod projects;
mod signing;
mod signing_execution;
mod source_preparation;
mod source_progress;
pub(crate) mod storage_credentials;
mod webhook_deliveries;
pub use signing_execution::SigningAccess;

pub use auth::LoginAccount;
pub use projects::{ProjectInput, ProjectSource};

/// Shared control-plane persistence; transport code calls business operations.
#[derive(Clone)]
pub struct ControlStore {
    pool: toasty::Db,
    scope: Option<crate::auth::Auth>,
}

impl ControlStore {
    /// 通知后台任务复用现有连接预算。
    pub(crate) fn notification_db(&self) -> toasty::Db {
        self.pool.clone()
    }

    pub fn new(pool: toasty::Db) -> Self {
        Self { pool, scope: None }
    }

    pub async fn audit(
        &self,
        actor: String,
        action: &str,
        resource: String,
        details: serde_json::Value,
    ) -> anyhow::Result<()> {
        models::AuditEvent::create()
            .workspace_id(self.scope.as_ref().map(|s| s.workspace_id))
            .actor(actor)
            .action(action)
            .resource_id(resource)
            .details(toasty::Json((details).clone()))
            .exec(&mut self.pool.clone())
            .await?;
        Ok(())
    }
}

pub(crate) use management::NodeListFilters;
pub use management::NodeUpdate;
pub use planning_management::ProfileInput;

mod ota_management;
pub use ota_management::Target;

mod builds;
pub mod images;
pub use builds::{ArtifactDownload, LogChunk};

mod failures;
pub(crate) mod registry_guard;
mod release_publication;
mod releases;
mod scheduling;
pub use releases::{ReleaseBuildInput, ReleaseInput, ReleaseUpdate};

mod executions;
pub(crate) use executions::{
    ArtifactDeclaration, EventReceipt, ExecutionEvent, LogCommit, NodeEnrollment,
};

mod lookups;
mod ota;
#[cfg(test)]
mod ota_import_tests;

mod planning;
pub(crate) use planning::SubmissionContext;

mod planning_bridge;
pub(crate) use planning_bridge::PlanningEventCommit;

mod node_metadata;
mod node_queries;
mod placements;
mod replication;
pub(crate) mod sources;
pub(crate) use executions::SessionUpdate;

impl ControlStore {
    pub async fn connect(url: &str) -> anyhow::Result<Self> {
        Self::connect_with_capacity(url, 20).await
    }

    /// Connect with the per-process database budget used by this replica.
    ///
    /// # Errors
    /// Returns connection, TimescaleDB or migration errors.
    pub async fn connect_with_capacity(url: &str, capacity: u32) -> anyhow::Result<Self> {
        let pool = artifactory_database::connect(
            url,
            models(),
            artifactory_database::PoolSettings::new(capacity as usize)
                .timeout(std::time::Duration::from_secs(5)),
        )
        .await?;
        artifactory_database::require_timescale(&pool).await?;
        artifactory_database::migrate(&pool, &MIGRATIONS).await?;
        Ok(Self::new(pool))
    }
    pub async fn users_empty(&self) -> anyhow::Result<bool> {
        let count: i64 = sql::scalar(
            &mut self.pool.clone(),
            "SELECT count(*) FROM users",
            params![],
        )
        .await?;
        Ok(count == 0)
    }
    pub async fn bootstrap_admin(&self, username: String, hash: String) -> anyhow::Result<()> {
        models::User::upsert_by_username(username.clone())
            .id(uuid::Uuid::new_v4())
            .password_hash(hash)
            .role("admin")
            .or_ignore()
            .exec(&mut self.pool.clone())
            .await?;
        self.bootstrap_workspace(username).await?;
        Ok(())
    }
}

mod errors;

#[cfg(test)]
mod execution_fences;
#[cfg(test)]
mod performance;
#[cfg(test)]
mod releases_tests;
#[cfg(test)]
mod sources_tests;

pub static MIGRATIONS: toasty::migration::MigrationSet = toasty::embed_migrations!("migrations");

pub fn models() -> toasty::schema::app::ModelSet {
    models::registry()
}
