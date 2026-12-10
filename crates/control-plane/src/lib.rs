//! [INPUT]: 依赖业务、通知、源码、遥测与设备协议模块。
//! [OUTPUT]: 导出控制平面服务、统一版本与持久化接口。
//! [POS]: 各服务二进制和集成测试的公共模块边界。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
pub mod api;
pub mod auth;
pub mod coordination;
pub mod crypto;
pub mod dispatch;
pub mod error;
pub mod execution_plan;
pub mod grpc;
pub mod images;
pub mod lifecycle;
pub mod notifications;
pub mod ota;
pub mod pki;
pub mod planning;
pub mod recipe;
pub mod scheduler;
pub mod settings;
pub mod signing;
pub mod source;
pub mod source_tasks;
pub mod state;
pub mod storage;
pub mod terminals;
pub mod webhooks;

pub mod protocol {
    pub use artifactory_emissary_protocol::*;
}
pub mod planning_bridge;

pub mod store;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

mod acp;
mod acp_model;
mod build;
mod node_query;
mod planning_runtime;
