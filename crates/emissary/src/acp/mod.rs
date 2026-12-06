//! [INPUT]: 依赖节点本机配置、ACP v1 和共享诊断类型。
//! [OUTPUT]: 导出适配器、试跑与维护配置、节点工具和制品检查入口。
//! [POS]: Runner 与适配器会话及进程隔离边界。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
mod artifact_check;
pub(crate) mod bundled_pi;
mod client;
mod isolation;
pub mod maintenance;
pub(crate) mod pi_model;
mod preflight_tools;
mod source_trial;

pub use artifact_check::run_artifact_check;
pub use client::{
    diagnose, inspect, preflight, probe, probe_with_cancel, recover_node, source_trial,
};
pub(crate) use client::{probe_preflight, verify_candidate};
pub(crate) use isolation::startup_clear;
pub use isolation::{AcpSettings, IsolationLauncher, LocalAdapter};
pub use source_trial::{SourceTrialRecipe, run_source_trial};

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdapterInfo {
    pub id: String,
    pub adapter_version: String,
    pub protocol_version: u16,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, thiserror::Error)]
#[error("ACP {0}", self.reason())]
pub enum AcpFailure {
    Canceled,
    TimedOut,
    Authentication,
    Protocol,
    InvalidResult,
    Isolation,
    Cleanup,
}

impl AcpFailure {
    pub const fn reason(self) -> &'static str {
        match self {
            Self::Canceled => "canceled",
            Self::TimedOut => "timed_out",
            Self::Authentication => "authentication_required",
            Self::Protocol => "protocol_error",
            Self::InvalidResult => "invalid_result",
            Self::Isolation => "isolation_unavailable",
            Self::Cleanup => "cleanup_pending",
        }
    }
}
