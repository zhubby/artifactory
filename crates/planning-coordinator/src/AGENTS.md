# crates/planning-coordinator/src/
> L2 | Parent: ../AGENTS.md

lib.rs: 导出服务、生命周期和持久运行存储。
server.rs: 使用独立数据库构建运行时；认证 Operator 上报和源码准备。
server/: 校验准备 RPC 的投影令牌与完整执行身份。
lifecycle.rs: 固定 deadline、累计调用预算和 generation。
store.rs: 原子保存运行意图与提案，按 JSON 值复核历史重试，按规划目的分流节点授权。
store/: 定义数据库模型、ACP 工单授权、脱敏失败终态和完成消息审计。

[PROTOCOL]: Update this header on change, then check AGENTS.md
