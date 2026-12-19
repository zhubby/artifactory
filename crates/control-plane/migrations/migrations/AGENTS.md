# crates/control-plane/migrations/migrations/
> L2 | Parent: ../AGENTS.md

0000_baseline.sql: 创建租户、源码任务、镜像候选及两类 CR UID 绑定；保存 Release 版本说明、构建独立来源与目标、交付冻结和发布租约；仅安装到新数据库。
0001_image_failure_kind.sql: 为镜像失败追加有界分类；历史未分类结果保持空值。
0002_notifications.sql: 创建事务事件、含首次接收版本的收件箱、账户水位和当前授权函数。

0003_notification_channels.sql: 创建邮件地址绑定、Webhook 密文与带租约的外部投递队列。
0004_notification_producers.sql: 同事务生成业务事件，扫描异常、关闭失效项目签名告警并清除删除快照。
0005_dashboard_indexes.sql: 追加构建项目创建和完成时间索引，支持概览窗口与近期活动。
0006_source_progress.sql: 兼容追加有界源码阶段记录，不伪造历史进度。
0007_terminals.sql: 追加设备终端会话、一次性附着票据和实例目录；不持久化终端字节。
0008_source_preparation.sql: 标记新版源码协议，保存规划准备摘要和有界事件。
0009_node_installation.sql: 保存系统管理员配置的设备公开连接地址。

0010_node_operations.sql: 保存有限操作、单节点准入锁、结果摘要与有界保留。
0011_image_platforms.sql: 扩展镜像任务约束，保留 RISC-V 和两种 ARM 变体。
0013_node_acp.sql: 保存诊断策略及绑定原节点的 ACP 工单和回执。
0014_native_preflight.sql: 为 ACP 工单增加原生预检目标和工具观测，复用节点槽位。
0015_native_delegation.sql: 保存试跑和维护回执，关联复用同一维护工单的规划请求。
0016_artifact_verification.sql: 按构建、目标及摘要登记候选制品核验和证据。
0017_device_acp_policy.sql: 为原生设备追加默认关闭的 ACP 开关。
0018_credential_source_origin.sql: 保存可空的 Git 来源并固定登记后的值。
0019_acp_model_budget.sql: 保存节点探测频率和 ACP 工单推理预算。
0020_edit_git_credential.sql: 要求凭据来源或认证方式变化与密文替换同事务写入。
0022_storage_credentials.sql: 保存工作空间对象存储凭据，并约束停用时清空密文。
0023_random_tenant_slugs.sql: 为非 ASCII 名称和无法生成可读 slug 的名称分配五位随机字符串。避开在用和已删除的 slug。
0024_personal_access_tokens.sql: 建立账户级令牌表。按账户和创建时间索引列表。
0025_revoke_legacy_api_tokens.sql: 在同一迁移内吊销遗留令牌并禁止重新启用。
0026_webhook_build_triggers.sql: 保存项目触发配置、接收限额、历史保留和构建幂等结果。
0027_workspace_vocabulary.sql: 原位改名工作空间表、列及权限函数。迁移审计和通知中的名称。
0028_control_verification.sql: 隔离 Control 核验和规划消息。索引待领取的本地核验。
0029_execution_history.sql: 为原生尝试和镜像构建增加按任务、时间、ID 检索的索引。

0030_image_build_modes.sql: 保留旧执行的 Publisher 行为，为新构建追加 Control 汇总标记、持久租约与 multi 心跳身份。

[PROTOCOL]: Update this header on change, then check AGENTS.md
