# web/tests/ui/
> L2 | Parent: ../AGENTS.md

acp-policy.spec.ts: 验证设备继承平台默认模型、项目智能体顺序和发布核验。检查侧栏移除 ACP 入口。
artifact-verification.spec.ts: 验证同摘要制品分别核验，以及轮询、重试、成功回执和行内时间线证据。

acp-diagnostics.spec.ts: 验证时间线的智能委派事件耗时、实测回执和 320px 键盘交互。
ai-builds.spec.ts: 验证应用与宿主分类、规划、具名消息、澄清和切回审计标签的终态补读。
accessibility.spec.ts: 验证工作空间目录、业务页面与覆盖面板的 WCAG 自动检查。
browser-audit.spec.ts: 验证 Git 授权弹窗草稿、历史遍历、通知设置及 Webhook 删除使用站内确认。覆盖退出重试。
build-source-edge.spec.ts: 验证万级引用搜索与虚拟滚动、键盘定位、显式确认和读取重试。
build-history.spec.ts: 验证显式执行标签的终态静态日志、分页锚点、尾部事件与发布状态轮询。
build-detail-design.spec.ts: 验证元信息、Markdown 摘要、执行步骤、原生和镜像目标、计划身份、草稿与双语无障碍。
build-execution-states.spec.ts: 验证无设备尝试的镜像执行、混合目标切换和无任务、无计划的终态说明。
build-process.spec.ts: 验证本代就绪、阶段详情切换、错误弹窗、区间比例、时间条证据、比例图缩放与共享请求。
build-guide.spec.ts: 验证三步构建、交付目标、320px 确认按钮完整显示、草稿和失败重试。
build-device-targets.spec.ts: 验证授权平台多选、制品格式、Android APK ABI 和读取重试。
build-triggers.spec.ts: 验证四类事件与版本策略草稿、只写密钥、修订冲突、预览、事件重试、构建导航、首读和双语窄屏。
build-wizard.spec.ts: 验证版本状态筛选、行内构建入口、构建合同、发布重试和权限。
console-visual.spec.ts: 验证多语言布局、响应式标题、状态与日志字号、MiSans 中英文加载和个人设置。
dashboard.spec.ts: 验证聚合、默认 7 天及区间切换、请求隔离、空态与双语主题无障碍。用键盘检查每天的完整状态计数。
emissary-ota.spec.ts: 验证 Emissary 横向标签与键盘切换、目标版本、手动升级提示、历史空态和权限。
emissary-manual-update.spec.ts: 验证管理员确认发起、条件围栏、状态变化、失败恢复和多视口无障碍。
errors.spec.ts: 验证本地化错误与构建要求超限时的草稿保留。
dropdown-controls.spec.ts: 验证首读门控、明暗主题与普通表单弹层齐宽对齐、焦点、必填空值、字段事件、重置及长列表边界。
select-helpers.ts: 通过可见触发器和选项执行共享下拉选择。
filter-layout.spec.ts: 验证目录筛选断点、长文本下的交付表格行高与对齐、下拉焦点。
workspace-audit.spec.ts: 验证审计名称、列序、组合筛选、分页、详情及窄屏布局。
fixtures.ts: 提供审计分页、Release、构建目标、节点池计数、镜像构建器、节点安装、设备平台与概览 HTTP 夹具。
personal-tokens.spec.ts: 验证账户令牌创建、复制、明文清除、吊销重试与个人菜单焦点恢复。
image-builders.spec.ts: 验证镜像构建器分页、构建池配置、Pod 回收后的平台日志和诊断、错误恢复。
interaction-visual.spec.ts: 验证导航焦点与短屏滚动。项目向导验证 Git 凭据和 Markdown 预览、草稿恢复及源码提交。
lifecycle-controls.spec.ts: 验证 HTTP 操作入口、幂等键、隐藏操作历史、范围恢复与终态停止轮询。
loading-progress.spec.ts: 验证前台并发结束、失败释放、工作空间解析取消、轮询静默与未保存导航保护。
loading-motion.spec.ts: 采样骨架与进度条动画帧，验证系统减少动态效果、快速请求防闪及 SSE 静默。
images.spec.ts: 验证正式镜像分发、候选只读、工作空间凭据项目切换、弹窗秘密清空、完整引用和增量日志阅读。
monochrome-workspace.spec.ts: 验证快捷导航、平台切换时保留目标要求、草稿保护与日志状态。
model-compatibility.spec.ts: 验证模型名称及接口下拉的 API 品牌标志、兼容配置回显、协议切换与密钥留空保存。
planning-feedback.spec.ts: 验证主体规划的实时与已确认统计、终态优先、旧审计身份和镜像确认说明。
planning-audit.spec.ts: 验证连续审计顺序、跨会话调用隔离、分页、搜索、摘要截断和阅读状态。
planning-audit-data.spec.ts: 验证调用和提案身份、完整分片、原文保留与预算提示分类。
motion.spec.ts: 验证默认动效、系统减少动态适配、历史开关忽略及偏好界面无动效控制。
node-evolution.spec.ts: 验证控制连接的离线状态、心跳确认与零值，双语窄屏队列进展、持久清单冲突、永久拒收、采样裁剪、队列和磁盘未知与零值、OTA 门禁与环状进度、请求恢复、取消确认和结果权限。
node-details.spec.ts: 验证设备详情、接口流量图、工具探测和智能委派开关。覆盖保存失败、设备吊销与智能体角标。
terminal.spec.ts: 验证新标签直连、品牌、焦点与滚动、会话重开、字节 ACK、重连、清屏及粘贴。
node-detail-design.spec.ts: 验证设备摘要、图形设备型号、分钟趋势配色、断点、范围、重试和窄屏布局。
node-identification.spec.ts: 验证身份、虚拟化标题标识、重名短 ID、重命名权限、草稿、UTF8、Unicode 空白与窄屏溢出。
notifications.spec.ts: 验证浮层文档布局、顶栏访问、字段校验、弹窗焦点、计时暂停及交互期间的来源隔离与轮询恢复。
node-pagination.spec.ts: 验证列表默认值、平台与吊销筛选分页及结构化元数据。
node-pools.spec.ts: 验证双视图、设备计数、删除保护、搜索、管理写入和双语窄屏无障碍。
node-installation.spec.ts: 验证固定目标安装、Android ARM64 命令、过期、秘密清理和系统地址权限。
node-installation-commands.spec.ts: 隔离执行 Shell 与 PowerShell，验证传参、摘要、进程策略与 CA 保留。
peripheral-visual.spec.ts: 验证认证顶栏账户不遮挡说明、邀请页、项目目录空态和错误页的视觉边界。
design-system.spec.ts: 验证工作台顶部分割线、项目双视图、分页、目录对齐和窄屏布局。
neutral-theme.spec.ts: 验证明暗主题与实体浮层，并覆盖关闭与焦点恢复。
preferences.spec.ts: 验证语言与主题持久化、登录草稿、笔记本控件对齐。
readable-routes.spec.ts: 验证项目深链接、作用域切换与停用的访问令牌页面返回 404。
registration.spec.ts: 验证注册交互。
signing.spec.ts: 验证新增签名弹窗导入与清空秘密、异步默认选择、不可用方案和验签状态。
skeleton-loading.spec.ts: 比对目录骨架与真实行高、交付表格列和概览布局。验证失败退出与日志分页保留。
workspace-chooser.spec.ts: 验证匿名首页、失效会话跳转、目录首读布局、创建幂等和读取重试。
workspace-isolation.spec.ts: 验证工作空间隔离、项目权限、接入向导的默认节点池及成员和邀请弹窗。
workspace-hierarchy.spec.ts: 验证项目导航、目录、节点入口、设置权限及长凭据弹窗。

navigation-actions.spec.ts: 验证正文动作、账户就绪后的全局工具顺序、320px边界和星标失败恢复。
navigation-followup.spec.ts: 验证大厅品牌区对齐、账户菜单层级、跨断点焦点与草稿、星标重试及骨架截图。
navigation-readiness.spec.ts: 验证权限首读骨架、范围隔离、失败重试与已就绪导航保留。
settings-first-read.spec.ts: 验证设置首读、Git 凭据地址与密钥编辑、凭据标签与授权，以及 Emissary 轮询草稿。
storage-credentials.spec.ts: 验证对象存储凭据展示、弹窗新增、轮换、停用与权限。

notification-center.spec.ts: 验证通知抽屉、账户请求、已读、邮箱确认及 Webhook 事件多选。

notification-followup.spec.ts: 验证顶栏抽屉、完整范围、实时阅读窗口、渠道偏好、邮箱返回与 WCAG AA。

[PROTOCOL]: Update this header on change, then check AGENTS.md
