# crates/emissary/src/runner/
> L2 | Parent: ../AGENTS.md

acp_health.rs: 检查遗留会话与必需的内置 Pi 握手，发布实测能力并共享单节点执行槽。
acp_tasks.rs: 校验 ACP 工单身份和输入，监督短租约、撤销和进程回收。
acp_task_tests.rs: 验证 ACP 命令协商、租约续期和回收围栏。
operations.rs: 分离状态和执行授权，先取消投递不执行；关闭等待真实清理和耐久终态。
operations_tests.rs: 验证重连授权、先取消、维护真实计数和关闭清理；Unix日志围栏不进入Windows编译。
command_gate.rs: 记录当前连接的心跳、诊断与预检能力确认，校验 ACP 命令会话并累计显式通知计数。
connection_health.rs: 监督已协商的心跳确认，记录单调超时、当前会话、重连次数和延迟。
tests.rs: 验证组合心跳、ACP 遗留会话、终端拒收、租约与 OTA 排空。
ota_cache.rs: 后台读取启动器文件与维护标记，缓存进度并记录活动，租约路径不执行文件I/O。
state.rs: 维护构建租约、事件重放、连接诊断、ACP 心跳与 OTA 重连围栏。
worker.rs: 监督构建子进程、租约管道与事件，完成源码会话回收。

[PROTOCOL]: Update this header on change, then check AGENTS.md
