//! [INPUT]: 依赖固定源码、候选制品、失败尝试标识与 SHA-256。
//! [OUTPUT]: 定义试跑配方、项目制品范围、修订绑定与退出证据。
//! [POS]: Control 与 Emissary 共同验证试跑规范的边界。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::{acp, acp_capabilities::valid_adapter_id, nodes::MetadataSnapshot, ota::valid_digest};
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use uuid::Uuid;

pub const SOURCE_TRIAL_EVIDENCE_ID: &str = "source-trial";
pub const METADATA_KEY: &str = "emissary.acp.source_trials.v1";
pub const ARTIFACT_CAPABILITY: &str = "acp-artifact-smoke-v2";
pub const ARTIFACT_RECIPES_KEY: &str = "emissary.acp.artifact_smoke.v2";
pub const LEGACY_ARTIFACT_RECIPES_KEY: &str = "emissary.acp.artifact_smoke.v1";
pub const MAX_RECIPES: usize = 16;

/// 节点仅公开配方 ID 和摘要。
pub fn recipes_from_startup(
    snapshot: &MetadataSnapshot,
) -> Result<Option<BTreeMap<String, String>>> {
    let Some(value) = recipe_metadata(snapshot, acp::SOURCE_TRIAL_CAPABILITY, METADATA_KEY)? else {
        return Ok(None);
    };
    let recipes: BTreeMap<String, String> = serde_json::from_value(value.clone())?;
    ensure!(
        valid_recipes(&recipes, |digest| valid_digest(digest)),
        "invalid ACP source trial recipes"
    );
    Ok(Some(recipes))
}

pub fn artifact_recipes_from_startup(
    snapshot: &MetadataSnapshot,
) -> Result<Option<BTreeMap<String, ArtifactRecipe>>> {
    let Some(value) = recipe_metadata(snapshot, ARTIFACT_CAPABILITY, ARTIFACT_RECIPES_KEY)? else {
        return Ok(None);
    };
    let recipes: BTreeMap<String, ArtifactRecipe> = serde_json::from_value(value.clone())?;
    ensure!(
        valid_recipes(&recipes, |recipe| valid_digest(&recipe.sha256)
            && recipe.scope.valid()),
        "invalid ACP artifact smoke recipes"
    );
    Ok(Some(recipes))
}

fn recipe_metadata<'a>(
    snapshot: &'a MetadataSnapshot,
    capability: &str,
    key: &str,
) -> Result<Option<&'a serde_json::Value>> {
    let advertised = snapshot.capabilities.iter().any(|flag| flag == capability);
    let recipes = snapshot.metadata.get(key);
    ensure!(
        advertised == recipes.is_some()
            && (!advertised
                || snapshot
                    .capabilities
                    .iter()
                    .any(|flag| flag == acp::PREFLIGHT_CAPABILITY)),
        "invalid ACP source trial registration"
    );
    Ok(recipes)
}

fn valid_recipes<T>(recipes: &BTreeMap<String, T>, valid: impl Fn(&T) -> bool) -> bool {
    (1..=MAX_RECIPES).contains(&recipes.len())
        && recipes
            .iter()
            .all(|(id, recipe)| valid_adapter_id(id) && valid(recipe))
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ArtifactRecipe {
    pub sha256: String,
    pub scope: ArtifactRecipeScope,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ArtifactRecipeScope {
    pub project_id: Uuid,
    pub path: String,
}

impl ArtifactRecipeScope {
    pub fn valid(&self) -> bool {
        !self.project_id.is_nil()
            && self.path.len() <= 2048
            && !self.path.contains(['\\', '\0', '\n', '\r', ':'])
            && self
                .path
                .split('/')
                .all(|part| !matches!(part, "" | "." | ".."))
    }
}

/// 设备管理员登记的试跑规范。
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SourceTrialInput {
    pub recipe: String,
    pub recipe_sha256: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revision: Option<TrialRevision>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artifact: Option<TrialArtifact>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct TrialArtifact {
    pub artifact_id: Uuid,
    pub sha256: String,
    pub size: u64,
    pub scope: ArtifactRecipeScope,
}

/// 控制面固定的失败尝试与候选修订。
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct TrialRevision {
    pub attempt_id: Uuid,
    pub base_plan_sha256: String,
    pub candidate_plan_sha256: String,
    pub step_sha256: String,
}

/// 由节点托管工具生成的试跑退出事实。
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SourceTrialObservation {
    pub source_digest: String,
    pub specification_digest: String,
    pub exit_code: Option<i32>,
}

impl SourceTrialInput {
    pub fn valid(&self) -> bool {
        valid_adapter_id(&self.recipe)
            && valid_digest(&self.recipe_sha256)
            && self.artifact.as_ref().is_none_or(|artifact| {
                self.revision.is_none()
                    && !artifact.artifact_id.is_nil()
                    && valid_digest(&artifact.sha256)
                    && (1..=20 << 30).contains(&artifact.size)
                    && artifact.scope.valid()
            })
            && self.revision.as_ref().is_none_or(|revision| {
                !revision.attempt_id.is_nil()
                    && valid_digest(&revision.base_plan_sha256)
                    && valid_digest(&revision.candidate_plan_sha256)
                    && valid_digest(&revision.step_sha256)
            })
    }

    pub fn digest(&self) -> serde_json::Result<String> {
        Ok(format!("{:x}", Sha256::digest(serde_json::to_vec(self)?)))
    }

    pub fn verifies(&self, source_digest: &str, observation: &SourceTrialObservation) -> bool {
        self.valid()
            && valid_digest(source_digest)
            && observation.source_digest == source_digest
            && self
                .digest()
                .is_ok_and(|digest| digest == observation.specification_digest)
    }
}
