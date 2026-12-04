# crates/emissary/src/acp/
> L2 | Parent: ../AGENTS.md

mod.rs: 导出适配器配置和有限失败原因。
client.rs: 通过 ACP v1 验证版本和认证，执行限时诊断并校验证据。
isolation.rs: 通过本机启动器隔离会话，持久保留退出未确认的工作目录。

[PROTOCOL]: Update this header on change, then check AGENTS.md
