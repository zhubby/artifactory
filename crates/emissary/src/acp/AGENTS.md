# crates/emissary/src/acp/
> L2 | Parent: ../AGENTS.md

mod.rs: 导出适配器、试跑与维护配置、制品检查入口和有限失败原因。
artifact_check.rs: 将固定候选制品下载到单次会话目录，核对摘要后交给隔离配方。
bundled_pi.rs: 校验并原子发布 Pi 组件，生成 Node 可识别的读取权限路径。
client.rs: 通过 ACP v1 执行诊断和委派，将本机工具回执与 Agent 回复一并校验。
isolation.rs: 校验适配器、试跑与维护配置，向启动器传入模型出口与预检端点。
maintenance.rs: 按本机资源登记回收缓存、校验依赖并保存回执，离开作用域时释放锁。
pi_model.rs: 通过限时回环入口将内置 Pi 模型请求转发至已认证的控制平面。
preflight_tools.rs: 向单次 ACP 会话提供授权工具，撤权时回收端点并等待本机执行结束。
source_trial.rs: 校验源码与配方的项目制品范围，统一进程启动与回收。

[PROTOCOL]: Update this header on change, then check AGENTS.md
