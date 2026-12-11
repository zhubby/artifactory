# web/src/components/
> L2 | Parent: ../AGENTS.md

account.tsx: 检查受保护路由与持会话 Cookie 的首页访问。管理单实例账户菜单和个人安全入口。
acp-policy-settings.tsx: 展示项目智能体优先级与制品核验策略。在弹窗编辑并检测并发修改。
audit-workspace.tsx: 展示工作空间审计操作、操作者、资源与时间。调用服务端组合筛选和分页，在弹窗保留完整标识。
ai-settings.tsx: 模型名称前显示 API 类型对应的品牌标志。编辑弹窗复用标志，并提供连接、预算和兼容字段。
auth-shell.tsx: 登录、注册和邀请共用居中表单卡片及顶栏账户插槽。
brand-mark.tsx: 渲染 Artifactory 品牌标记。
build-artifact-verification.tsx: 展示候选制品核验回执，按当前项目权限与规则重试。
build-detail.tsx: 统一构建页头和七个标签。执行步骤筛选日志，目标卡片显示提交时的要求。
build-process.tsx: 根据实际阶段呈现源码、规划、任务进度与交付结果。阻塞原因仅随执行阶段展示。
build-timeline.tsx: 以比例图呈现有实际耗时的区间与并发。选中时间条查看证据，保留缩放。
build-log-history.tsx: 首读显示日志骨架，按 attempt 和步骤分页，追加旧日志时保留输出与阅读锚点。
build-planning.tsx: 展示 Markdown 计划摘要、主体规划状态与用量。保留历史选择与澄清草稿。
build-plan-target.tsx: 结构化呈现原生顺序步骤与 OCI 参数，标明沿用成功的来源修订。
planning-conversations.tsx: 在同一阅读区筛选连续审计动作。分页和筛选保留所选证据。
planning-audit-content.tsx: 渲染动作证据和所属会话的技术信息。复制已保存原文。
build-table.tsx: 以可键盘滚动的表格展示构建归属、源码、目标和状态。首读复用同一表头和行高。
build-wizard.tsx: 三步选择源码与平台，确认时补充自然语言要求并创建构建。
build-target-picker.tsx: 默认勾选可用的原生和 OCI 类型。按实际选中的平台生成目标，保留各组草稿。
build-triggers.tsx: 在项目设置展示与保存 Webhook 入口及规则。修订冲突保留草稿。
build-trigger-rule.tsx: 编辑事件动作、匹配条件、版本策略和完整构建模板。事件与版本策略分别保留草稿。
build-trigger-preview.tsx: 以归一化事件预览已保存规则。显示匹配原因、创建或复用版本和源码引用。
webhook-events.tsx: 静默轮询接收记录，展示规则原因与版本构建链接，按权限重新排队。
common.tsx: 提供骨架、标题动作和共享状态入口。制品表分开显示验签、公证及证书信息。
command-palette.tsx: 分组搜索授权页面、项目和设置。关闭后将焦点交给版本创建弹窗。
projects-workspace.tsx: 对授权项目先筛选排序再分页。列表与卡片共用当前页。首读骨架复用双视图断点。
console.tsx: 隔离项目状态。提供原生制品、镜像和版本目录。终端独立页复用控制台品牌。
dashboard.tsx: 默认读取近 7 天的完整窗口指标与近期构建活动。首读与图表分包加载复用真实布局。
dashboard-charts.tsx: 用 Recharts 呈现构建结果堆叠柱和成功周转曲线。构建提示按日期读取完整状态计数，与图例共用顺序。
emissary-ota.tsx: 展示节点安装、版本、节点池策略与升级历史。在弹窗导入版本和修改策略。
node-installation-settings.tsx: 展示公开设备地址。系统管理员在弹窗修改地址。
node-enrollment-dialog.tsx: 按部署指定的 Emissary 版本，展示对应平台安装命令、单用凭证与过期状态。
forms.tsx: 提供项目接入、项目授权、设备调度配置表单和一次性明文弹窗。
project-credentials.tsx: 分标签展示 Git 授权和镜像凭据。Git 行显示来源地址，新增与授权多选使用弹窗。
project-general.tsx: 展示项目标识、仓库、模型和构建说明。复用项目表单弹窗修改。
project-resources.tsx: 显示设备和签名授权。复用项目表单在弹窗中修改授权。
credential-dialog.tsx: 新增与编辑 HTTPS 和 SSH 凭据。编辑只回显公开元数据。
lifecycle.tsx: 分别等待影响与当前操作，使用 HTTP 幂等键提交归档、恢复与删除。
node-card.tsx: 展示平台图标、身份、硬件、状态和槽位。标题共用智能体与虚拟化角标，点击名称打开详情。
node-detail-dialog.tsx: 组合设备身份、详情标签与遥测。概览和工具链共用 ACP 元数据请求。标题显示智能体与虚拟化角标。
node-acp.tsx: 展示智能委派与智能体状态。工具链提供有权限的页内开关。
node-overview.tsx: 展示设备摘要、ACP 状态、接口与标签，按需展开硬件和连接信息。
node-resources.tsx: 展示资源采样与接口累计流量。按需加载分钟趋势，按设备 ID 查找图形设备型号。
node-resource-trends.tsx: 读取分钟历史，以统一中性色曲线呈现 CPU 和已用内存，保留缺失断点。
node-tools.tsx: 组合智能委派分区、工具能力、工具探测表格和签名配置。工具版本完整换行，路径按需展开。隐藏 ACP 能力标识。
node-operations.tsx: 展示连接、遥测、升级和调度配置。在弹窗修改设备配置或确认吊销。吊销成功通知目录。终端入口打开新标签。
finite-node-operations.tsx: 按当前管理员权限发起有限探测，保留幂等请求、取消和分页结果。
node-telemetry-status.tsx: 从心跳缓存解释队列进展、持久清单冲突、永久拒收、采样裁剪、磁盘占用与未知值。
emissary-update-progress.tsx: 用环状进度显示实际下载比例，旁列阶段和字节数。展示排空计数。
node-network-addresses.tsx: 在设备摘要后按接口对齐 IPv4/IPv6、采样时间和截断状态。
node-rename.tsx: 提供具名图标入口，只提交名称，按 Unicode White_Space 裁剪后校验 UTF8 与控制字符，保护草稿和焦点。
node-detail-parts.tsx: 提供分区、带状态附件的折叠区、对齐字段、时间与重试。
node-metadata.tsx: 按需读取元数据，直接展示普通值，复杂值与快照信息折叠，保留刷新快照。智能委派元数据由专用分区呈现。
nodes-workspace.tsx: 分页展示未吊销节点。按池与有效平台组合筛选。保存 ACP 开关并同步已确认状态。
node-pools-workspace.tsx: 按名称或 ID 搜索节点池。显示可见设备数，按设备记录总数保护删除。
image-builders-workspace.tsx: 按项目、构建编号和目标搜索并分页。按资源 UID 查看池配置、平台日志、实时 Pod 和留存诊断。
notifications.tsx: 顶部居中显示通知，避开手机顶栏与抽屉导航，桥接校验和弹窗焦点。
preferences-controls.tsx: 为认证页与个人设置提供带行内图标的语言和主题下拉。
providers.tsx: 组合账户、语言、主题、顶部进度和全局通知。传递首页会话检查条件。
release-detail.tsx: 展示两种版本状态。打开三步构建向导，轮询保留草稿和发布候选。
release-form.tsx: 在弹窗创建版本和编辑说明。共用底部操作和草稿保护。
release-table.tsx: 版本和首读骨架共用表格列。操作列按权限与发布状态打开构建向导。说明在独立行展开。
personal-token-settings.tsx: 通过账户 API 列出、创建和吊销个人令牌。明文只在创建后的弹窗显示。
settings.tsx: 列出工作空间 Git 凭据与来源地址。通过弹窗新增、编辑与删除凭据。
signing-settings.tsx: 展示签名凭据、方案、状态与项目预览。在弹窗导入、创建、变更状态或修改默认方案。
space-switcher.tsx: 提供可搜索的工作空间与项目切换菜单。工作空间选项显示名称和角色，项目选项显示名称。两个菜单均标记当前选项。
workspace-chooser.tsx: 确认会话后从根路径跳转到工作空间目录。首读骨架复用页头、搜索栏和工作空间行的布局。目录提供搜索、整行项目入口与幂等创建。
top-progress.tsx: 根据并发前台计数延迟显示顶部细进度条，最后请求结束后淡出。
workspace-members.tsx: 展示成员角色与邀请历史。在弹窗修改工作空间或项目角色、添加成员和生成邀请。
workspace-management.tsx: 按权限分派工作空间、项目触发和集成设置。
workspace-navigation.tsx: 显示工作空间图标和名称，分组展示业务与设置入口。高亮当前页。
workspace-skeletons.tsx: 复用标题、版本与构建详情、设备趋势的布局类，提供首读骨架。
ui/: 提供统一基础控件。

header-tools.tsx: 工作区、工作空间入口与通知页共用文档、通知和账户工具。
image-builds.tsx: 构建执行、镜像构建器和版本交付共用镜像日志阅读器。制品标签显示候选引用。
image-catalog.tsx: 镜像目录共用首读表格。展示所属版本、来源构建和可复制拉取引用。
image-credentials.tsx: 工作空间按项目展示镜像凭据和 BuildKit Secret。项目共用列表与新增、编辑和停用弹窗。
storage-credentials.tsx: 展示工作空间的 S3 兼容连接。新增、编辑、轮换与停用凭据使用弹窗。

notification-provider.tsx: 在账户边界维护单 SSE 连接，合并失效并静默补读摘要。
notification-center.tsx: 铃铛与独立页面共用抽屉和未读数。后台重验保留阅读位置。退出设置时确认草稿。
notification-settings.tsx: 配置站内偏好、邮箱订阅及项目名称旁的关注星标，保存失败保留既有状态。
notification-webhooks.tsx: 展示端点与投递状态。在弹窗新增、编辑和确认删除端点。

terminal-workspace.tsx: 提供新标签直连、聚光终端面板、显式重开和粘贴确认。
terminal-spotlight.tsx: 提供终端和公开首页共用的 React Bits 边缘聚光。按动效偏好跟随指针。
terminal-view.tsx: 按需加载 xterm，等待等宽字体后测量列宽。同步主题和滚动滑块，反馈字节消费，关闭时清屏。

[PROTOCOL]: Update this header on change, then check AGENTS.md
