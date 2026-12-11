# crates/emissary/src/operations/
> L2 | Parent: ../AGENTS.md

mod.rs: 复核认证身份与截止，串行准入和取消，关闭等待执行任务及耐久终态。
journal.rs: 原子记录接受与终态。重开时将历史工作空间字段写为当前格式，未完成操作转为 interrupted。
executor.rs: 调用固定工具探测并通过耐久回调创建独立清单观察。
tests.rs: 验证日志迁移、重启不重跑、取消清理与关闭存储失败保留恢复。

[PROTOCOL]: Update this header on change, then check AGENTS.md
