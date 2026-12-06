//! [INPUT]: 依赖节点管理员登记的资源 ID 与项目权限。
//! [OUTPUT]: 定义受管节点动作和经设备测量的回执。
//! [POS]: Control 与 Emissary 共享的排队恢复契约。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub const CAPABILITY: &str = "acp-maintenance-v1";
pub const EVIDENCE_ID: &str = "native-maintenance";
pub const METADATA_KEY: &str = "emissary.acp.maintenance.v1";
pub const MAX_RESOURCES: usize = 32;
pub const MAX_DEPENDENCY_BYTES: u64 = 256 << 20;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Action {
    ReclaimCache {
        id: String,
    },
    PrepareDependency {
        id: String,
        project_id: Uuid,
        version: String,
        sha256: String,
    },
}

impl Action {
    pub fn valid_for(&self, project: Uuid) -> bool {
        match self {
            Self::ReclaimCache { id } => valid_resource_id(id),
            Self::PrepareDependency {
                id,
                project_id,
                version,
                sha256,
            } => {
                valid_resource_id(id)
                    && !project.is_nil()
                    && *project_id == project
                    && valid_resource_id(version)
                    && crate::ota::valid_digest(sha256)
            }
        }
    }
}

pub fn valid_resource_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value.as_bytes()[0].is_ascii_lowercase()
        && value.bytes().all(|byte| {
            byte.is_ascii_lowercase() || byte.is_ascii_digit() || matches!(byte, b'-' | b'_')
        })
        && !matches!(value, "con" | "prn" | "aux" | "nul")
        && !(value.len() == 4
            && (value.starts_with("com") || value.starts_with("lpt"))
            && value.as_bytes()[3].is_ascii_digit())
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Receipt {
    ReclaimCache {
        id: String,
        before_bytes: u64,
        after_bytes: u64,
    },
    PrepareDependency {
        id: String,
        version: String,
        sha256: String,
        size_bytes: u64,
    },
}

impl Receipt {
    pub fn verifies(&self, action: &Action) -> bool {
        match (self, action) {
            (Self::ReclaimCache { id, .. }, Action::ReclaimCache { id: requested }) => {
                id == requested
            }
            (
                Self::PrepareDependency {
                    id,
                    version,
                    sha256,
                    size_bytes,
                },
                Action::PrepareDependency {
                    id: requested,
                    version: requested_version,
                    sha256: requested_digest,
                    ..
                },
            ) => {
                id == requested
                    && version == requested_version
                    && sha256 == requested_digest
                    && *size_bytes <= MAX_DEPENDENCY_BYTES
            }
            _ => false,
        }
    }
}
