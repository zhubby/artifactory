# crates/control-plane/tests/database/
> L2 | Parent: ../AGENTS.md

fixture.rs: 初始化新数据库，提供版本元数据、创建时固定要求和目标的构建、固定源码夹具。
personal_token_authorization.rs: 验证个人令牌实时角色、仓库兑换和遗留令牌升级吊销。
dashboard.rs: 验证概览工作空间与项目授权、撤权后的统计及非法参数拒绝。
delivery_history.rs: 验证三类交付目录跨百条分页、同刻排序、授权范围与旧版数组合同。
audit.rs: 验证审计分页、名称和历史资源投影、筛选及工作空间隔离。
build_activity.rs: 验证构建过程的权限、源码历史、ACP 摘要与秘密字段隔离。
build_triggers.rs: 验证 Webhook 限额、保留期、权限围栏和幂等构建。
release_contract.rs: 验证版本元数据、平台授权查询和原生构建设备准入。
planning_basics.rs: 验证模型兼容配置持久化、密钥脱敏、注册和规划状态边界。
account_settings.rs: 验证个人设置和项目资源权限。
personal_token_management.rs: 验证个人访问令牌归属、一次性显示、输入校验和幂等吊销。
ota_versions.rs: 验证独立 Emissary 目标、池并发、历史标签与重试围栏。
ota_manual.rs: 验证手动授权、池并发、续签冻结资产、进度序号和权限围栏。
node_installation.rs: 验证全局设备地址、Emissary 目标安装、签名与跨工作空间拒绝。
build_logs.rs: 验证日志分页、过滤、终态流恢复与个人令牌撤权断流。
device_load.rs: 验证三个控制平面的设备群连接、续租和调度预算。
acp_capabilities.rs: 验证 ACP 能力协商、实测预检投影、会话围栏、健康时效和项目授权。
acp_policy.rs: 验证设备 ACP 开关、工作空间隔离、工单撤权和策略兼容写入。
node_metadata.rs: 验证启动、心跳确认的会话绑定、重连保留名称及节点查询范围。
node_identity.rs: 验证 Android ARM64 注册、识别与虚拟化摘要、设备改名、任务租约、平台与吊销筛选、列表预算。
node_pools.rs: 验证池写入权限、注册锁序、审计、目录计数及吊销记录的删除保护。
node_placement.rs: 验证候选准入、目标资源查询、资源时钟和设备槽位。
node_tools.rs: 验证内嵌 Coordinator 前缀、服务鉴权及真实 MCP SDK 节点工具。
readable_routes.rs: 以显式授权设备创建构建，验证 slug 路由、随机撞号恢复和对象权限。
registration.rs: 验证账号生命周期、项目权限和网关对象票据。
replication.rs: 验证副本锁和租约回收。
planning_bridge.rs: 验证无条件规划 outbox 与取消版本。
signing.rs: 验证真实 PKCS12、固定版本、撤权、可用性与摘要证据。
source_refs.rs: 验证受权引用任务与错误脱敏。
workspace_scope.rs: 提供工作空间 HTTP 与设备夹具，组合节点池、成员、凭据和构建权限验收。
storage_credentials.rs: 验证凭据权限、密文范围、轮换、停用和归档只读。
node_operations.rs: 验证有限操作锁后权限、旧会话拒绝、先取消与结果事务确认。
terminals.rs: 验证设备终端原子限额、原账户 Session、一次性票据和设备围栏。
terminal_lifecycle.rs: 验证工作空间终端排空、设备租约窗口、删除清扫和项目隔离。
terminal_routing.rs: 以真实 TLS 验证三副本、丢 ACK 与内部断流恢复、慢快照授权截止。
terminal_recovery.rs: 为三副本测试重取附着票据，断言内部短断不产生终态。
terminal_load.rs: 四线程量化十会话credit、RTT、心跳与资源；超限保留实际采样。
transport_certificates.rs: 为设备和终端传输验收签发独立 CA、服务与客户端证书。
workspace_scope_isolation.rs: 验证构建标识、池配置、日志归属、已回收 Pod 诊断及工作空间隔离。
workspace_scope_locks.rs: 验证权限撤销复验与设备授权外键锁顺序。
workspace_scope_regressions.rs: 验证工作空间隔离、Git 与镜像凭据编辑、引用保护及事务连接预算。
transport.rs: 组合真实 Tonic/mTLS、设备负载与制品传输回归。
workspace_lifecycle.rs: 验证构建排空、归档、凭据清理、删除隔离与恢复。

images.rs: 验证镜像准入、旧发布协议候选隔离、外仓分发及原生准入不受镜像开关影响。
image_pool_admission.rs: 验证查池不占行锁、缺池无 Job、403/503 无永久回执且同事件可重试。
image_regressions.rs: 以旧 Publisher 兼容夹具验证终态材料回收、失败摘要、发布失败分类与日志隔离和发布快照。
image_completion.rs: 验证旧 CR 兼容、Control 双模式候选汇总及失败诊断的 UID、spec 和 generation 围栏。

notification_channels.rs: 验证邮箱单次令牌、订阅重置、绑定代数与撤权取消。
notifications.rs: 验证聚合版本、账户水位、完整范围与读取权限。
notification_followup.rs: 验证取消项目关注后静默关闭已有待处理事项。
notification_events.rs: 验证真实业务触发器、异常恢复、事务回滚和健康查询。

[PROTOCOL]: Update this header on change, then check AGENTS.md
