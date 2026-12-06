//! [INPUT]: 依赖共享源码校验和凭据引用。
//! [OUTPUT]: 导出仓库校验及项目凭据引用。引用支持服务器匹配和已有仓库关联。
//! [POS]: 控制平面源码配置边界，不读取仓库文件。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
pub use artifactory_source_checkout::GitCredential;
pub use artifactory_source_checkout::validate_repository;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct CredentialBinding {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repository_url: Option<String>,
    pub credential_id: Uuid,
}
