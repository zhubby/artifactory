//! [INPUT]: 依赖本机管理员配置、私有目录和节点进程监督。
//! [OUTPUT]: 校验本机适配器、试跑与维护配置，传入会话网络范围并保留未清理目录。
//! [POS]: ACP 会话的工作目录、进程树和出站策略边界。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{AcpFailure, SourceTrialRecipe, maintenance};
use crate::{config::private_dir, process};
use anyhow::{Result, ensure};
use artifactory_emissary_protocol::{
    acp::MAX_ADAPTERS,
    acp_capabilities::{MAX_MODEL_ORIGINS, valid_adapter_id, valid_model_origins},
};
use process_wrap::tokio::ChildWrapper;
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tempfile::TempDir;
use tokio::{process::Command, time::timeout};
use url::Url;

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct AcpSettings {
    pub adapters: BTreeMap<String, LocalAdapter>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub source_trials: BTreeMap<String, SourceTrialRecipe>,
    #[serde(skip_serializing_if = "maintenance::Settings::is_empty")]
    pub maintenance: maintenance::Settings,
}

impl AcpSettings {
    pub(crate) fn is_disabled(&self) -> bool {
        self.adapters.is_empty() && self.source_trials.is_empty() && self.maintenance.is_empty()
    }

    pub(crate) fn validate(&self) -> Result<()> {
        ensure!(self.adapters.len() <= MAX_ADAPTERS, "too many ACP adapters");
        for (id, adapter) in &self.adapters {
            ensure!(*id == adapter.id, "ACP adapter ID differs from the map key");
            adapter.validate()?;
        }
        SourceTrialRecipe::validate_all(&self.source_trials)?;
        self.maintenance.validate()
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LocalAdapter {
    pub id: String,
    pub executable: PathBuf,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    pub model_endpoints: Vec<Url>,
    pub isolation: IsolationLauncher,
    #[serde(default)]
    pub preflight_mcp: bool,
    #[serde(skip)]
    pub bundled_pi: Option<PathBuf>,
    #[serde(skip)]
    pub model_scope: Option<super::pi_model::Scope>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct IsolationLauncher {
    pub executable: PathBuf,
    #[serde(default)]
    pub args: Vec<String>,
}

impl LocalAdapter {
    pub(crate) fn model_origins(&self) -> Vec<String> {
        self.model_endpoints
            .iter()
            .map(|endpoint| endpoint.origin().ascii_serialization())
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect()
    }

    fn validate(&self) -> Result<()> {
        ensure!(valid_adapter_id(&self.id), "invalid ACP adapter ID");
        ensure!(
            self.executable.is_absolute() && self.isolation.executable.is_absolute(),
            "ACP adapter and isolation launcher require absolute executable paths"
        );
        ensure!(
            !self.model_endpoints.is_empty()
                && self.model_endpoints.len() <= MAX_MODEL_ORIGINS
                && self
                    .model_endpoints
                    .iter()
                    .all(|endpoint| endpoint.scheme() == "https"
                        && endpoint.host().is_some()
                        && endpoint.username().is_empty()
                        && endpoint.password().is_none()
                        && endpoint.query().is_none()
                        && endpoint.fragment().is_none()),
            "ACP requires one to eight HTTPS model endpoints without credentials"
        );
        ensure!(
            valid_model_origins(&self.model_origins()),
            "invalid ACP model origin"
        );
        ensure!(
            self.env.keys().all(|key| !key.is_empty()
                && !key.contains(['=', '\0'])
                && !key.to_ascii_uppercase().starts_with("ARTIFACTORY_")),
            "invalid ACP environment name"
        );
        Ok(())
    }
}

pub(super) struct IsolatedChild {
    pub(super) child: Box<dyn ChildWrapper>,
    pub(super) cwd: PathBuf,
    directory: TempDir,
    #[cfg(unix)]
    session: process::Session,
}

pub(crate) fn startup_clear(root: &Path) -> Result<bool> {
    let sessions = root.join("acp-sessions");
    match fs::read_dir(sessions) {
        Ok(mut entries) => Ok(entries.next().transpose()?.is_none()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(true),
        Err(error) => Err(error.into()),
    }
}

impl IsolatedChild {
    pub(super) async fn spawn(
        root: &Path,
        adapter: &LocalAdapter,
        tool_endpoint: Option<&str>,
        model: Option<&super::pi_model::Bridge>,
    ) -> Result<Self, AcpFailure> {
        adapter.validate().map_err(|_| AcpFailure::Isolation)?;

        let sessions = root.join("acp-sessions");
        private_dir(&sessions).map_err(|_| AcpFailure::Isolation)?;
        let mut directory = tempfile::Builder::new()
            .prefix("session-")
            .tempdir_in(&sessions)
            .map_err(|_| AcpFailure::Isolation)?;
        let workspace = directory.path().join("workspace");
        private_dir(&workspace).map_err(|_| AcpFailure::Isolation)?;
        let cwd = workspace
            .canonicalize()
            .map_err(|_| AcpFailure::Isolation)?;

        // 在启动之前持久保存目录条目。确认进程退出后才能删除。
        #[cfg(unix)]
        fs::File::open(&sessions)
            .and_then(|parent| parent.sync_all())
            .and_then(|()| fs::File::open(root)?.sync_all())
            .map_err(|_| AcpFailure::Isolation)?;
        directory.disable_cleanup(true);
        // 启动器先约束进程的文件系统、子进程和出站访问，再启动适配器。
        let mut command = if let Some(bundle) = &adapter.bundled_pi {
            let mut command = Command::new(&adapter.executable);
            command
                .arg("--permission")
                .arg(format!("--allow-fs-read={}", bundle.join("*").display()));
            command.args(&adapter.args);
            command
        } else {
            let mut command = Command::new(&adapter.isolation.executable);
            command
                .args(&adapter.isolation.args)
                .arg("--workspace")
                .arg(&cwd);
            for endpoint in &adapter.model_endpoints {
                command.arg("--model-endpoint").arg(endpoint.as_str());
            }
            if let Some(endpoint) = tool_endpoint {
                command.arg("--preflight-mcp").arg(endpoint);
            }
            command
                .arg("--adapter")
                .arg(&adapter.executable)
                .args(&adapter.args);
            command
        };
        command
            .current_dir(&cwd)
            .env_clear()
            .envs(&adapter.env)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        if let Some(model) = model {
            command.envs(model.environment());
        }
        if adapter.bundled_pi.is_some()
            && let Some(endpoint) = tool_endpoint
        {
            command.env("ARTIFACTORY_PI_MCP_URL", endpoint);
            if model.is_none() {
                command.env("ARTIFACTORY_PI_PREFLIGHT_PROBE", "1");
            }
        }
        let child = match process::spawn_worker(command) {
            Ok(child) => child,
            #[cfg(unix)]
            Err(_) => {
                directory.close().map_err(|_| AcpFailure::Cleanup)?;
                return Err(AcpFailure::Isolation);
            }
            #[cfg(windows)]
            Err(_) => return Err(AcpFailure::Cleanup),
        };
        #[cfg(unix)]
        let mut child = child;
        #[cfg(unix)]
        let session = match child.id() {
            Some(pid) => process::Session::capture_terminal(pid).await,
            None => Err(anyhow::anyhow!("ACP child has no identity")),
        };
        #[cfg(unix)]
        let session = match session {
            Ok(session) => session,
            Err(_) => {
                let _ = child.start_kill();
                let _ = timeout(Duration::from_secs(5), child.wait()).await;
                // 缺少会话身份时不能证明后代已经退出。
                return Err(AcpFailure::Cleanup);
            }
        };

        Ok(Self {
            child,
            cwd,
            directory,
            #[cfg(unix)]
            session,
        })
    }

    pub(super) async fn close(mut self) -> Result<(), AcpFailure> {
        // 不提前 wait，保留 Unix 会话首进程的 PID，直到后代全部退出。
        #[cfg(unix)]
        let stopped = self.session.terminate().await.is_ok();
        #[cfg(windows)]
        let stopped = self.child.start_kill().is_ok();
        if !stopped
            || !matches!(
                timeout(Duration::from_secs(5), self.child.wait()).await,
                Ok(Ok(_))
            )
        {
            return Err(AcpFailure::Cleanup);
        }
        self.directory.close().map_err(|_| AcpFailure::Cleanup)
    }
}
