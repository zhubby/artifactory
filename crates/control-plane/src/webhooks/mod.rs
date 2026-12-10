//! [INPUT]: 依赖项目规则、提供方封套、持久队列与构建事务。
//! [OUTPUT]: 提供 webhook 验签接收、事件预览与后台构建消费。
//! [POS]: 项目构建触发的应用层，连接 HTTP 接口与存储。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
pub mod matching;
pub mod providers;
pub mod types;
pub mod worker;

#[cfg(test)]
mod tests;

/// Start the durable event consumer for this Control replica.
pub fn start(state: crate::state::AppState) {
    tokio::spawn(worker::run(state));
}
