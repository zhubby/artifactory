# webhooks/
> L2 | Parent: ../AGENTS.md

types.rs: 定义项目触发配置、网关封套和归一化事件。
providers.rs: 验证提供方签名，归一化事件并计算递送和业务身份。
matching.rs: 校验规则，组合条件并解析版本和固定源码引用。
tests.rs: 验证验签、提供方事件、条件、版本和幂等身份。
mod.rs: 连接项目入口、持久队列和触发构建消费。
worker.rs: 每秒消费最多 32 条事件，并每小时清理过期历史。

[PROTOCOL]: Update this header on change, then check AGENTS.md
