# images/
> L2 | Parent: ../AGENTS.md

mod.rs: 校验启动配置，导出池配置、执行契约比较、调度与实例观察，重试调度客户端。
builders.rs: 按授权读取构建标识、双模式、池配置和执行日志入口。按 UID 台账校验已归档的单平台或多平台 Pod 诊断。
pool_settings.rs: 投影池配置，校验资源预算，按资源版本更新并发与预算。
pools.rs: 提供统一池资源地址，冻结独立默认池。事务外查询，区分缺池与读取故障。
pool_tests.rs: 验证默认与显式池、404 与故障类型、超时和原生无集群依赖。
dispatch.rs: 派发双模式 CR，兼容两个新增 CRD 默认字段，复核 UID、代次和停机证据，以持久租约验证候选 Index。
tasks.rs: 校验固定源码与凭据快照，仅交付 ID 和摘要；复核逐平台报告和原始完整多平台 Index。
registry.rs: 按账户当前权限签发正式仓库拉取令牌。按执行授权签发构建与发布凭据。校验 RSA 配对与 RFC 7638 kid。
release.rs: 按各 CR 终态协议复核物理停机，再以发布租约推广并读回完整镜像图。

[PROTOCOL]: Update this header on change, then check AGENTS.md
