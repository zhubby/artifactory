# image-operator/src/
> L2 | Parent: ../AGENTS.md

api.rs: 定义工作空间绑定、双构建模式、Control 汇总交接、角色预算、Pod 台账与诊断归档。
resources.rs: 按平台或 multi 命名 Pod。单节点模式验证全部目标能力并固定宿主架构，注入角色预算与池代理。
controller.rs: 协调分平台或单节点构建，交接 Control 汇总。兼容旧 CR 和外仓 Publisher，保存创建意图、停机证据和诊断。
pod_diagnostics.rs: 按 Pod UID 合并容器状态与关键事件。事件读取失败时保留已观察的诊断。
diagnostics.rs: 复用共享脱敏器清除任务秘密、代理凭据与诊断 URL，限制日志和摘要长度。
build_failure.rs: 转发脱敏 buildctl 标准错误，只从有界末尾求解诊断识别执行失败与外部故障。
leadership.rs: 使用独立 Lease 保护 Image 控制器写入。
buildkit.rs: 在容器 PID namespace 监督 rootless 进程树；只经有界协议交付失败诊断。
lifecycle.rs: 定义有界 Unix 帧，区分 readiness 前后 EOF，Runner 独占连接并确认收尾。
worker.rs: 单节点即使仅一目标也固定输出 Index。执行单平台或多平台 buildctl，验证原始 Index 与版本标签。确认 BuildKit 收尾后回报单平台或完整结果。
transport.rs: 提供任务令牌认证回执，先写脱敏错误日志，再写摘要与正式失败类型。
publisher.rs: 使用 OCI 客户端与 /work 临时卷复制镜像图，以共享脱敏器保护失败报告。
lib.rs: 隔离默认业务模块与最小本地协议构建。
main.rs: 启动独立 Image Operator。
bin/: 提供 CRD、Runner、Publisher 和 BuildKit 监督入口。

resource_tests.rs: 验证双模式宿主能力、旧 CR 兼容、1.28 资源、公开 CA 投影与凭据隔离。

[PROTOCOL]: Update this header on change, then check AGENTS.md
