# api/
> L2 | Parent: ../AGENTS.md

mod.rs: 组合平台健康版本、构建规划、Emissary 手动升级、镜像构建池、工作空间凭据及 ACP 路由。
acp_policy.rs: 授权设备 ACP 开关，校验工作空间模型来源、项目适配器和制品核验规则。
ai_management.rs: 校验模型兼容性和对话权限。接收按运行回答与补充。只转发活动规划的正文预览请求。
builds.rs: 校验构建权限，提供构建和制品历史分页、过程与下载。
dashboard.rs: 校验概览范围与会话权限，返回完整窗口的工作空间和项目统计。
releases.rs: 提供版本元数据、说明编辑、独立构建创建和交付清单。
build_logs.rs: 提供日志静态分页与终态排空后结束的 SSE。
emissary_updates.rs: 提供独立 Emissary 目标、手动升级、签名目录与升级策略接口。
lifecycle.rs: 提供工作空间生命周期任务接口。
management.rs: 提供节点池管理、设备分页筛选和改名、Git 凭据创建、编辑、来源登记及审计分页筛选。
personal_tokens.rs: 通过账户 Session 创建、查询和吊销个人访问令牌。创建响应一次性显示明文。
node_operations.rs: 只向当前工作空间管理员提供有限操作创建、分页、读取和取消。
node_installation.rs: 配置系统设备地址，固定目标版本的可信发行，生成有界安装材料与脚本。
projects.rs: 提供项目配置、授权原生平台与源码引用查询接口。
signing.rs: 提供工作空间凭据、签名方案和项目默认设置。
storage_credentials.rs: 向工作空间管理员提供对象存储凭据目录、创建、编辑与停用。
telemetry.rs: 提供设备与构建时序查询接口。
workspaces.rs: 提供工作空间、成员与项目授权接口。
terminals.rs: 校验设备终端票据和同源 WebSocket，以关闭码区分撤权、终态和内部短断。

images.rs: 向系统管理员提供池编辑，按项目授权分页读取镜像，接收双模式构建回执并提供日志、镜像凭据和分发。

artifact_gateway.rs: 将加密票据转换为网关内部对象 URL 与固定交付文件名。
registry_guard.rs: 复核网关身份、仓库 JWT 与冻结租约，授权单次正式 Manifest。
webhooks.rs: 提供网关认证接收和项目级触发配置、预览与历史。

notification_channels.rs: 提供个人邮件验证、退订与管理员 Webhook 诊断接口。
notifications.rs: 提供账户收件箱、完整筛选范围、版本安全已读和 SSE 失效信号。
notification_health.rs: 提供工作空间管理员健康摘要和无身份标签的 Prometheus 指标。

[PROTOCOL]: Update this header on change, then check AGENTS.md
