//! [INPUT]: 依赖管理员登记的隔离配方、固定源码与工单授权。
//! [OUTPUT]: 校验配方范围，执行隔离试跑并返回绑定规范的退出证据。
//! [POS]: 托管 MCP 工具的源码、进程以及临时凭据边界。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{AcpFailure, IsolationLauncher};
use crate::{config::Config, process, source};
use anyhow::{Result, ensure};
use artifactory_emissary_protocol::{
    acp_capabilities::valid_adapter_id,
    source_trial::{ArtifactRecipeScope, MAX_RECIPES, SourceTrialInput, SourceTrialObservation},
};
use artifactory_execution_support::process::{CleanupFailed, wait_scoped};
use artifactory_source_checkout::PrepareResponse;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    process::{ExitStatus, Stdio},
    time::Duration,
};
use tokio::process::Command;
use tokio_util::sync::CancellationToken;

const MAX_ARGS: usize = 32;
const MAX_ARG_BYTES: usize = 1024;
const MAX_TRIAL_SECONDS: u32 = 30;

/// 管理员固定本机命令与隔离启动器，适配器只调用已签发的配方。
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SourceTrialRecipe {
    pub executable: PathBuf,
    pub args: Vec<String>,
    pub isolation: IsolationLauncher,
    pub timeout_seconds: u32,
    /// 修订试跑时，使用受管脚本解释器，以最后一个参数承载固定的构建步骤文本。
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub revision_step: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artifact_smoke: Option<ArtifactRecipeScope>,
}

impl SourceTrialRecipe {
    pub(crate) fn validate_all(recipes: &BTreeMap<String, Self>) -> Result<()> {
        ensure!(
            recipes.len() <= MAX_RECIPES,
            "too many ACP source trial recipes"
        );
        for (id, recipe) in recipes {
            ensure!(valid_adapter_id(id), "invalid ACP source trial recipe ID");
            ensure!(
                recipe
                    .artifact_smoke
                    .as_ref()
                    .is_none_or(|scope| !recipe.revision_step && scope.valid()),
                "invalid ACP artifact recipe scope"
            );
            ensure!(
                recipe.executable.is_absolute() && recipe.isolation.executable.is_absolute(),
                "ACP source trial requires absolute executable paths"
            );
            ensure!(
                (1..=MAX_TRIAL_SECONDS).contains(&recipe.timeout_seconds),
                "invalid ACP source trial timeout"
            );
            ensure!(
                [&recipe.args, &recipe.isolation.args]
                    .into_iter()
                    .all(|args| {
                        args.len() <= MAX_ARGS
                            && args
                                .iter()
                                .all(|arg| arg.len() <= MAX_ARG_BYTES && !arg.contains('\0'))
                    }),
                "invalid ACP source trial arguments"
            );
        }
        Ok(())
    }

    pub(crate) fn digest(&self) -> serde_json::Result<String> {
        Ok(hex::encode(Sha256::digest(serde_json::to_vec(self)?)))
    }

    pub(super) async fn run(
        &self,
        base: &Path,
        workspace: &Path,
        artifact: Option<&Path>,
        cancel: &CancellationToken,
    ) -> Result<ExitStatus, AcpFailure> {
        if cancel.is_cancelled() {
            return Err(AcpFailure::Canceled);
        }
        let mut env = source::build_environment();
        env.retain(|name, _| {
            !name
                .to_string_lossy()
                .to_ascii_lowercase()
                .ends_with("_proxy")
        });
        source::isolate_environment(base, &mut env).map_err(|_| AcpFailure::Isolation)?;
        let mut command = Command::new(&self.isolation.executable);
        command
            .args(&self.isolation.args)
            .arg("--workspace")
            .arg(base)
            .arg("--source")
            .arg(workspace)
            .arg("--")
            .arg(&self.executable)
            .args(&self.args)
            .current_dir(workspace)
            .env_clear()
            .envs(env)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        if let Some(artifact) = artifact {
            command.env("ARTIFACTORY_CANDIDATE_ARTIFACT", artifact);
        }
        let mut child = process::spawn(command).map_err(|_| AcpFailure::Isolation)?;
        wait_scoped(
            &mut *child,
            cancel,
            Duration::from_secs(self.timeout_seconds.into()),
        )
        .await
        .map_err(|error| {
            if error.is::<CleanupFailed>() {
                AcpFailure::Cleanup
            } else if cancel.is_cancelled() {
                AcpFailure::Canceled
            } else {
                AcpFailure::TimedOut
            }
        })
    }
}

pub async fn run_source_trial(
    cfg: &Config,
    request: &SourceTrialInput,
    mut material: PrepareResponse,
    source_digest: &str,
    cancel: &CancellationToken,
) -> Result<SourceTrialObservation, AcpFailure> {
    let recipe = cfg
        .acp
        .source_trials
        .get(&request.recipe)
        .filter(|recipe| recipe.artifact_smoke.is_none() && request.artifact.is_none())
        .filter(|recipe| {
            recipe
                .digest()
                .is_ok_and(|digest| digest == request.recipe_sha256)
        })
        .filter(|recipe| {
            request.revision.as_ref().is_none_or(|revision| {
                recipe.revision_step
                    && recipe.args.last().is_some_and(|step| {
                        hex::encode(Sha256::digest(step.as_bytes())) == revision.step_sha256
                    })
            })
        })
        .ok_or(AcpFailure::InvalidResult)?;
    let manifest = material
        .manifest
        .take()
        .filter(|manifest| {
            manifest.id == material.source_id
                && manifest.digest == source_digest
                && manifest.validate().is_ok()
        })
        .ok_or(AcpFailure::InvalidResult)?;
    if !request.valid() {
        return Err(AcpFailure::InvalidResult);
    }
    if cancel.is_cancelled() {
        return Err(AcpFailure::Canceled);
    }

    let root = cfg.root.join("acp-sessions");
    crate::config::private_dir(&root).map_err(|_| AcpFailure::Isolation)?;
    let root = root.canonicalize().map_err(|_| AcpFailure::Isolation)?;
    let mut base = tempfile::Builder::new()
        .prefix("source-trial-")
        .tempdir_in(&root)
        .map_err(|_| AcpFailure::Isolation)?;
    base.disable_cleanup(true);
    let workspace = base.path().join("source");
    let auth = base.path().join("source-auth");
    let status = async {
        let checkout = source::checkout_engine(cfg, auth.clone())
            .checkout(&manifest, &material.credentials, &workspace, cancel)
            .await;
        drop(material);
        if auth.exists() {
            crate::cleanup::remove_dir_all(&auth).map_err(|_| AcpFailure::Cleanup)?;
        }
        checkout.map_err(|_| {
            if cancel.is_cancelled() {
                AcpFailure::Canceled
            } else {
                AcpFailure::InvalidResult
            }
        })?;
        let status = recipe.run(base.path(), &workspace, None, cancel).await?;
        source::checkout_engine(cfg, base.path().join("verify-auth"))
            .verify(&manifest, &workspace, cancel)
            .await
            .map_err(|_| AcpFailure::InvalidResult)?;
        Ok(status)
    }
    .await;
    if matches!(status, Err(AcpFailure::Cleanup)) {
        return Err(AcpFailure::Cleanup);
    }
    crate::cleanup::remove_dir_all(base.path()).map_err(|_| AcpFailure::Cleanup)?;
    Ok(SourceTrialObservation {
        source_digest: source_digest.into(),
        specification_digest: request.digest().map_err(|_| AcpFailure::InvalidResult)?,
        exit_code: status?.code(),
    })
}
