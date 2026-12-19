# control-plane/src/
> L2 | Parent: ../AGENTS.md

api/: 提供按工作空间和项目鉴权的 HTTP 接口。
acp.rs: 复核规划授权，派发原生工单并校验回执。Control 持有已受理的维护租约。
acp_model.rs: 校验已授权设备与工单，通过当前工作空间默认模型转发推理流。
installation/: 校验固定版本首次安装。Android 使用用户目录。维护入口保留设备身份。
auth.rs: 区分账户会话和个人令牌，按工作空间核对当前角色并隔离首次管理员密码策略。
build.rs: 校验严格 SemVer，从文件名推断后缀并生成含 Android APK ABI 的安全交付名称。
coordination.rs: 协调副本内连接归属、持久化唤醒和复用的出站客户端。
crypto.rs: 加密私有凭据并计算认证摘要。
dispatch.rs: 复验当前连接授权，重放构建命令与有限操作。
error.rs: 将业务失败转换为 HTTP 错误。
execution_plan.rs: 要求显式应用分类，校验并密封 AI 执行计划。
grpc.rs: 校验注册平台，认证设备会话，协商能力，确认心跳并复核工单和事件。
grpc_capabilities.rs: 验证启动 ACP 目录和当前心跳，构造含心跳确认能力的设备能力确认。
grpc_tests.rs: 验证完整 hello 的组合预算、心跳能力协商、重连与超额拒绝。
lib.rs: 导出控制平面模块、统一版本与协议。
lifecycle.rs: 按游标执行工作空间清理并清扫镜像日志前缀。
main.rs: 首次创建默认管理员，启动 HTTP、gRPC、规划运行时、通知和后台协调。
node_query.rs: 按项目查询节点资源、ACP 就绪状态与本次核验适用的配方。
notifications/: 投影事务事件，隔离邮件与 Webhook 投递，扫描持久异常。
ota.rs: 读取部署发行配置，验证新旧签名清单并派发固定升级包。
ota_report.rs: 校验真实进度与冻结资产，拒绝迟到序号并投影排空停滞。
ota_renewal.rs: 用原节点mTLS认证续签原冻结资产，不接受任意对象路径。
pki.rs: 创建服务和设备证书。
planning.rs: 按冻结镜像默认池补全计划，复验执行宿主、应用平台和 APK ABI。
planning_runtime.rs: 为最新活动运行投影用量与当前 Pod 源码准备白名单，隔离旧代与上游不可用。
recipe.rs: 校验应用分类、执行宿主和 Android APK ABI。
planning_bridge.rs: 传递获准意图、材料与 ACP 工单。按当前候选制品绑定核验配方。
scheduler.rs: 分配构建任务，独立调度本地核验并验证停止后的交付推广。
signing/: 提供托管材料加密、导入和默认签名约束。
settings.rs: 读取启动配置、独立 Emissary 目标与密钥路径。
source.rs: 复用共享仓库校验，定义直接选择和已有仓库凭据引用。
source_tasks.rs: 固定 CR UID，兼容 CRD 默认字段并按单平台或多平台 Pod 身份授权材料、阶段进度与结果。
source_tasks_tests.rs: 验证绑定令牌、直接 CR 归属、CRD 默认兼容、双模式源码身份和授权响应。
state.rs: 组合存储、配置和进程内连接状态。
storage.rs: 按对象大小限制 S3 核验读取和推广写入时长，签发绑定方法、对象与交付文件名的网关票据。
terminals/: 提供设备终端会话、真实就绪转发、输出窗口和内部认证流。
webhooks/: 验签、归一化并消费项目构建触发事件。
store/: 持久化业务状态、租约、权限和任务事件。

images/: 协调固定源码镜像执行、授权实例观测与仓库认证。

[PROTOCOL]: Update this header on change, then check AGENTS.md
