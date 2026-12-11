# crates/emissary-protocol/src/
> L2 | Parent: ../AGENTS.md

lib.rs: 组合节点 JSON 契约并保留生成 RPC 的根导出。
acp.rs: 固定失败诊断和原生预检的证据、任务状态及字节预算。
acp_capabilities.rs: 校验适配器目录、实测预检名单、试跑配方、模型来源和会话健康。
commands.rs: 固定目录与执行器策略，校验心跳确认与 ACP 工单信封并分类拒收。
inventory.rs: 校验独立清单观察，固定内容指纹、原始字节交付摘要和旧批次迁移身份。
maintenance.rs: 固定登记资源、依赖版本、项目范围与节点维护回执。
operations.rs: 固定只读操作目录、工作空间身份、截止和结果摘要。
ota.rs: 定义有界真实升级进度、启动器能力和排空计数，不授予执行权限。
nodes.rs: 定义原生平台、清单冲突诊断、名称校验、心跳预算和解码、启动快照与有序选机边界。
signing.rs: 定义材料、公开身份、版本绑定和验签证据。
source_trial.rs: 校验配方摘要与项目制品范围，固定试跑规范、失败修订和退出证据。
telemetry.rs: 定义有界采样批次和清单；禁止秘密字段进入传输。
telemetry_negotiation.rs: 协商遥测格式交集，固定摘要ACK和有限拒收原因。
terminal.rs: 分离终端结构与期限校验，定义设备能力、窗口和独立流预算。

[PROTOCOL]: Update this header on change, then check AGENTS.md
