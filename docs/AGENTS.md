# docs/
> L2 | Parent: ../AGENTS.md

AGENTS.md: 定义文档入口、主题边界和成员职责。
README.md: 介绍 Artifactory 并引导读者选择入口。
SUMMARY.md: 定义 mdBook 导航顺序。
404.md: 提供文档缺页入口。
acceptance.md: 汇总实施状态和验收边界。
agent-ota-acceptance-2026-11-11.md: 记录旧 Agent OTA 验收。
ai-builds.md: 定义模型兼容、目标准入、执行失败修订、构建发布与审计阅读。
ai-builds-acceptance-2026-11-11.md: 记录零侵入 AI 构建验收。
ai-workspace-build-acceptance-2026-11-16.md: 记录固定源码的双平台真实构建、故障修复与内部发布证据。
ai-workspace-signing-acceptance-2026-11-17.md: 记录真实 Developer ID 托管签名、制品读回、材料清理及公证边界。
build-triggers.md: 定义项目 Webhook 入口、事件规则、SemVer 映射和自动构建。
api.md: 定义账户令牌、HTTP 输入、Git 凭据匹配、镜像与对象存储凭据、设备 ACP、构建过程、镜像诊断和项目权限。
artifactory-rename-2026-11-11.md: 记录产品命名迁移。
signing.md: 定义签名凭据、任务下发、原生验签与密钥轮换。
configuration.md: 定义任务执行计划的结构与限制。
design-system.md: 定义 shadcn/ui Neutral 主题、共享排版尺度、工作空间层级和真实交互合同。
direct-pod-execution-2026-11-19.md: 记录直接 Pod 编排、执行围栏、启动等待和故障依赖隔离的验证边界。
control-ha.md: 定义控制平面多副本和容量验证。
emissary-ota.md: 定义签名目标、内置 Pi 交付、手动升级和六平台启动器迁移。
emissary-native-acceptance.md: 定义专用宿主、Linux原生满盘补报、文件系统门禁及阶段读回。
frontend-experience.md: 定义导航首读、草稿、偏好、日志与连续审计阅读体验。
helm.md: 定义 Kubernetes 1.28 安装、接单排空、个人令牌切换、双库协议与工作空间命名切换。
image-builds.md: 定义镜像平台与变体、池准入、工作空间实例查询、日志与 Pod 诊断、生命周期和仓库授权。
image-builds-kubernetes-acceptance-2026-11-17.md: 记录镜像、独立 Operator、网关迁移与空闲连接验收。
image-builds-kubernetes-128-acceptance-2026-11-18.md: 记录 1.28 生命周期、正式部署与原生设备验收。
local-macmini-acceptance-2026-11-11.md: 记录本机和 Mac mini 的验收。
module-layout.md: 定义模块命名和依赖边界。
workspace-access.md: 定义工作空间选择、设备归属和账户当前角色授权。
node-placement.md: 定义节点身份与虚拟化摘要、网络诊断、ACP 注册、MCP 选路和 AI 选机。
node-installation.md: 定义设备空间归属、安装命令、签名材料和内置 Pi 交付。
notifications.md: 定义顶栏收件箱、项目星标、事务事件、渠道订阅和通知运维。
operations.md: 定义部署、迁移、备份恢复、内置 Pi 启用和自定义适配器配置。
operator-operations.md: 定义临时源码、池级出口代理、内部直连和任务收尾。
protocol.md: 定义设备会话、双向心跳保活与重连、有限操作、执行租约和 OTA 状态迁移。
registration-acceptance-2026-11-11.md: 记录用户注册的本地验收。
planning-protocol.md: 定义固定源码、规划租约、设备 ACP 委派和预检证据引用。
ephemeral-source-acceptance-2026-11-18.md: 记录临时源码验证、存储回收与正式切换。
substrate-scheduling-assessment-2026-11-12.md: 评估可选调度后端的适用边界。
tasknotes-application-acceptance-2026-11-18.md: 记录 TaskNotes 真实应用的构建、网关下载、运行证据和环境阻塞。
tasknotes-platform-fixes-2026-11-18.md: 罗列 TaskNotes 暴露的平台缺陷、修复验证与剩余能力边界。
telemetry.md: 定义时序观测、清单冲突隔离、正文外键、版本切换、私有双端口与设备mTLS。
terminals.md: 定义设备终端交互、权限、配置、输入背压、字节协议、多副本与进程回收。
toasty-acceptance-2026-11-13.md: 记录 Toasty 数据迁移验收。
versioning.md: 定义平台与 Emissary 独立升版、标签与交付检查。
release-delivery.md: 定义版本元数据、联合构建、平台与 ABI 选择、制品核验和单次不可变交付。
workspaces.md: 定义项目接入、个人令牌、凭据目录、设备配置和工作空间切换入口。
acceptance/: 保存子系统在真实环境中的验收记录。
brand/: 保存品牌规范和视觉资源。
fonts/: 保存文档构建生成的字体资产。
plans/: 保存实施方案、协议目标契约、固定源码评估与修复计划。
releases/: 保存版本交付、固定镜像与部署验收记录。
superpowers/: 保存设计说明和实现计划。
theme/: 提供 mdBook 样式与浏览器资源。

[PROTOCOL]: Update this header on change, then check AGENTS.md
