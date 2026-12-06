//! [INPUT]: 依赖设备 JSON 与 UUID 契约。
//! [OUTPUT]: 定义诊断与原生预检请求、证据、结果、状态和预算。
//! [POS]: 控制平面、规划协调器与 Emissary 的 ACP 业务边界。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::{
    maintenance::{Action, Receipt},
    source_trial::{SourceTrialInput, SourceTrialObservation},
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use uuid::Uuid;

pub const CAPABILITY: &str = "acp-diagnostics-v1";
pub const PREFLIGHT_CAPABILITY: &str = "acp-preflight-v1";
pub const SOURCE_TRIAL_CAPABILITY: &str = "acp-source-trial-v1";
pub const PREFLIGHT_EVIDENCE_ID: &str = "preflight-tools";
pub const MAX_PREFLIGHT_PROBES: usize = 4;
pub const INPUT_BYTES: usize = 32 * 1024;
pub const RESULT_BYTES: usize = 8 * 1024;
pub const MAX_TASK_MS: i64 = 90_000;
pub const FINALIZE_RESERVE_MS: i64 = 15_000;
pub const MAX_ADAPTERS: usize = 8;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DiagnosticKind {
    Sdk,
    Compiler,
    Packaging,
    Dependencies,
    Architecture,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct StartDiagnostic {
    pub attempt_id: Uuid,
    pub kind: DiagnosticKind,
    #[serde(default)]
    pub source_ranges: Vec<SourceRange>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SourceRange {
    pub path: String,
    pub first_line: u32,
    pub last_line: u32,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Evidence {
    pub id: String,
    pub text: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct DiagnosticResult {
    pub summary: String,
    pub evidence_ids: Vec<String>,
    pub recommendations: Vec<String>,
}

impl DiagnosticResult {
    pub fn valid_for(&self, evidence: &[Evidence]) -> bool {
        !self.summary.trim().is_empty()
            && !self.evidence_ids.is_empty()
            && self
                .evidence_ids
                .iter()
                .all(|id| evidence.iter().any(|item| item.id == *id))
            && serde_json::to_vec(self).is_ok_and(|bytes| bytes.len() <= RESULT_BYTES)
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct DiagnosticInput {
    pub kind: DiagnosticKind,
    pub evidence: Vec<Evidence>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct PreflightInput {
    pub objective: String,
    pub probes: Vec<String>,
}

impl PreflightInput {
    pub fn valid(&self) -> bool {
        !self.objective.trim().is_empty()
            && self.objective.len() <= 2048
            && (1..=MAX_PREFLIGHT_PROBES).contains(&self.probes.len())
            && self
                .probes
                .iter()
                .all(|id| crate::operations::PROBE_IDS.contains(&id.as_str()))
            && self.probes.iter().collect::<BTreeSet<_>>().len() == self.probes.len()
    }

    pub fn valid_observation(
        &self,
        reports: &BTreeMap<String, crate::operations::ProbeReport>,
    ) -> bool {
        self.valid()
            && reports.len() == self.probes.len()
            && self.probes.iter().all(|probe| reports.contains_key(probe))
            && crate::operations::OperationResult {
                probes: reports.clone(),
                ..Default::default()
            }
            .validate()
            .is_ok()
    }

    pub fn digest(&self, input: &DiagnosticInput) -> serde_json::Result<String> {
        use sha2::{Digest, Sha256};
        Ok(format!(
            "{:x}",
            Sha256::digest(serde_json::to_vec(&(input, self))?)
        ))
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DiagnosticState {
    Queued,
    Running,
    Succeeded,
    Unavailable,
    TimedOut,
    Canceled,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct DiagnosticStatus {
    pub task_id: Uuid,
    pub state: DiagnosticState,
    pub deadline_ms: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<DiagnosticResult>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preflight_observation: Option<BTreeMap<String, crate::operations::ProbeReport>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_trial_observation: Option<SourceTrialObservation>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub maintenance_observation: Option<Receipt>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(untagged, deny_unknown_fields)]
pub enum StartReply {
    Task(Box<DiagnosticStatus>),
    Unavailable { reason: String },
}

/// 当前控制面连接签发的短期诊断授权。
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct TaskGrant {
    pub task_id: Uuid,
    pub node_id: Uuid,
    pub startup_id: Uuid,
    pub control_session: Uuid,
    pub grant_id: Uuid,
    pub expires_at_ms: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct StartTask {
    pub grant: TaskGrant,
    pub adapter_id: String,
    pub source_digest: String,
    pub input_digest: String,
    pub input: DiagnosticInput,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preflight: Option<PreflightInput>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_trial: Option<SourceTrialInput>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub maintenance: Option<Action>,
}

impl StartTask {
    pub fn computed_input_digest(&self) -> serde_json::Result<String> {
        use sha2::{Digest, Sha256};
        if let Some(action) = &self.maintenance {
            return Ok(format!(
                "{:x}",
                Sha256::digest(serde_json::to_vec(&(&self.input, action))?)
            ));
        }
        if let Some(trial) = &self.source_trial {
            return Ok(format!(
                "{:x}",
                Sha256::digest(serde_json::to_vec(&(&self.input, trial))?)
            ));
        }
        match &self.preflight {
            Some(preflight) => preflight.digest(&self.input),
            None => self.input.digest(),
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct TaskUpdate {
    pub grant: TaskGrant,
    pub sequence: u64,
    pub state: DiagnosticState,
    pub reason: Option<String>,
    pub result: Option<DiagnosticResult>,
    pub cleaned_up: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preflight_observation: Option<BTreeMap<String, crate::operations::ProbeReport>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_trial_observation: Option<SourceTrialObservation>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub maintenance_observation: Option<Receipt>,
}

impl DiagnosticInput {
    pub fn digest(&self) -> serde_json::Result<String> {
        use sha2::{Digest, Sha256};
        Ok(format!("{:x}", Sha256::digest(serde_json::to_vec(self)?)))
    }
}
