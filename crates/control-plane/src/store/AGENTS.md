# crates/control-plane/src/store/
> L2 | Parent: ../AGENTS.md

mod.rs: 组合持久化接口、工作空间作用域和迁移。
acp.rs: 锁定原生工单授权及设备会话，共用节点槽位，持久化工单和清理回执。
acp_candidates.rs: 按设备 ACP 开关筛选原生工单候选。根提交固定后可声明预检目标，派发要求源码清单。维护首次准入复核本轮版本，续期复核已绑定目标。
acp_maintenance.rs: 合并同项目同设备会话的维护请求，独立复核每个请求的排队目标。
acp_model.rs: 在当前设备会话下继承启用的工作空间默认模型，校验配置版本并预留探测或工单推理预算。
acp_model_tests.rs: 验证默认模型继承、设备会话隔离、撤权、探测冷却和并发工单模型预算。
acp_preflight_tests.rs: 验证预检工单的准入、复用、实测回执与计划采信。
acp_fence_tests.rs: 验证等待撤权事务后的工单准入、续期与清理回执。
acp_policy.rs: 在管理员授权事务内修改设备 ACP 开关或范围策略，关闭设备时取消未结束工单。
notifications/: 按当前授权读取账户收件箱，投影聚合版本并保护已读水位。
auth.rs: 查询登录账户并维护认证状态。
personal_tokens.rs: 保存账户令牌摘要。签发 Registry 凭据时持共享行锁。创建和首次吊销同时写入审计和通知。
audit.rs: 校验工作空间管理员权限及审计分页筛选参数，兼容旧版数组响应。
audit.sql: 按工作空间解析审计资源与操作者名称，同一读取时刻返回完整筛选选项和分页。
dto.rs: 定义节点池记录数与可见数、凭据来源、源码准备、验签证据和审计分页投影。
dashboard.rs: 校验统计参数，按当前工作空间和可见项目读取完整窗口概览。
dashboard.sql: 以窄投影和统一读取时刻计算自然日、状态摘要与近期构建活动。
dashboard_tests.rs: 验证全量构建、状态分母、归档活动、空范围与夏令时边界。
errors.rs: 转换数据库约束为业务错误。
models.rs: 定义 Toasty 私有 CRUD 投影。
management.rs: 按授权聚合节点池计数和设备虚拟化摘要。设备分页前筛选平台和吊销状态。同一事务写入凭据变更及审计。
node_operations.rs: 锁后复核管理员与设备会话，持久化有限操作和摘要结果。
node_installation.rs: 保存系统设备地址，按真实账户角色授权，原子签发安装凭证和审计。
projects.rs: 在工作空间锁内校验并写入项目配置和多选源码凭据。
signing.rs: 写入凭据版本、默认方案并投影方案当前可用性。
signing_execution.rs: 锁定当前授权并执行材料领取及最终证据登记。
workspace_scope.rs: 同次读取工作空间和项目角色。锁定写入权限并校验资源范围。
lifecycle.rs: 围栏工作空间准入，排空终端租约并维护归档、删除与 Release 清单。
lifecycle_cleanup.rs: 等待终端回收窗口，先清除触发结果，再清除构建和工作空间密文。
storage_credentials.rs: 封存对象存储密钥，在工作空间锁内保存元数据、停用密钥和审计写入。
builds.rs: 查询构建与制品，锁定构建后记录取消时刻并重试失败任务。
executions.rs: 围栏节点会话，记录 ACP 健康、执行事件和不可变制品。
scheduling.rs: 读取固定计划，汇总构建并按主体规划状态发起有限修订。
failures.rs: 统一最新失败诊断；镜像按构建源码和目标计划排除旧执行。
releases.rs: 创建版本元数据和构建，向自动触发提供事务内创建边界。
build_triggers.rs: 在项目授权锁内保存触发配置和不可变修订。
webhook_deliveries.rs: 限制接收量，处理租约并保留历史幂等身份。
build_trigger_execution.rs: 复核配置与权限，原子取得版本并创建构建和触发结果。
release_publication.rs: 冻结交付清单、含 APK ABI 的正式文件名和 OCI 摘要白名单。
artifact_verification.rs: 登记制品核验，复核项目、制品路径、配方范围和发布回执。
artifact_verification_tests.rs: 验证制品验证排队、重试和发布事务采信的回执。
planning.rs: 读取固定规划上下文与执行日志，按锁后时钟保存计划终态。
planning_management.rs: 写入模型方案，从主体规划继承澄清上下文，查询对话。
placements.rs: 保存候选和重选轮次，投影冻结资源门槛及当前授权内的维护回执。
replication.rs: 协调副本归属、升级候选和持久化唤醒。持节点锁复验维护后的构建卷采样。
planning_bridge.rs: 围栏规划代次，投影 ACP 资格并核验计划采信的证据。
sources.rs: 固定 CR UID 与根提交。下发凭据时复核同一版本的来源和密文。
source_preparation.rs: 原子绑定清单，单调保存 Pod 摘要，补齐乱序和迟到历史。
source_preparation_tests.rs: 验证清单接纳、首次预检门槛、乱序重放、迟到历史与锁等待取消围栏。
sources_tests.rs: 验证执行围栏、事务幂等、源码取消与多选凭据范围。
source_progress_tests.rs: 验证阶段重放、执行围栏、安全诊断和独立源码准备摘要。
source_progress.rs: 在现有源码锁与执行围栏内幂等追加有界阶段记录。
build_activity.rs: 按当前工作空间读取有界构建过程，不读取秘密数据。
build_activity.sql: 合并源码、规划与各类 ACP 工单回执。独立投影源码准备摘要，保留 ready 证据。
releases_tests.rs: 验证版本元数据、设备授权、源码隔离、交付围栏和 APK 命名。
lookups.rs: 读取调度、构建和授权对象。
node_metadata.rs: 记录启动元数据并提供 ACP 预检能力摘要。
terminals.rs: 原子登记设备终端、Session 票据和实例租约，审计真实账户与字节计数。
node_queries.rs: 查询已授权的原生平台和设备。按 ACP 开关投影选路，按当前制品公开核验配方。
ota.rs: 串行导入发行，只派发已接受升级并保留冻结清单和健康回执。
ota_renewal.rs: 在节点锁内复验当前会话、取消和原资产，续签不变更目标。
ota_management.rs: 按真实管理员会话接受手动升级，约束 Emissary 目标版本、重试、并发和取消。
ota_import_tests.rs: 验证预授权发行导入和手动升级接受共用工作空间互斥锁。
performance.rs: 验证存储查询预算和响应规模。
execution_fences.rs: 以真实事件、心跳与取消事务验证节点锁等待及权限租约拒绝。

images.rs: 保存镜像执行、隔离候选和结果回执。按项目和 CR UID 读取构建标识与执行状态。项目锁保护凭据轮换。
registry_guard.rs: 领取递增发布租约，按冻结仓库、版本和摘要图授权正式 Manifest。

planning_bridge_tests.rs: 在隔离 PostgreSQL 验证 outbox、ACP 准入和证据围栏。
image_revision_tests.rs: 验证镜像修订日志、辅助运行隔离、成功制品保留和修订预算。
planning_runtime_tests.rs: 以隔离数据库验证提案前用量、权限、终态优先与查询降级。

[PROTOCOL]: Update this header on change, then check AGENTS.md
