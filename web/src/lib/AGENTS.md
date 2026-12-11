# web/src/lib/
> L2 | Parent: ../AGENTS.md

api.ts: 发送账户、工作空间与 CSRF 请求。远端读取按响应顺序更新数据，保护已应用的本地写入。会话失效时跳转登录。
build-state.ts: 定义日志事件类型与构建终态判断。
build-activity.ts: 定义原生委派回执，按制品身份跟踪核验等待。依据本代源码记录、规划状态及当前任务投影构建阶段。
build-timeline.ts: 按运行、代次、尝试、步骤和 ACP 工单配对正时长区间。将制品核验记录投影至产出泳道。
planning-audit.ts: 合并完整分片，按调用与提案身份关联结果，隔离平台提示并保留原文。
planning-audit-history.ts: 按会话分页及补读终态审计消息，按记录时间合并同一构建的动作。
dashboard-types.ts: 定义完整窗口、成功率、周转中位数、自然日序列和近期构建活动契约。
errors.ts: 转换本地化错误并判定轮询错误等价。
events.ts: 订阅构建事件，维护游标并在 complete 后停止重连。
idempotency.ts: 使用 HTTP 可用的随机源生成 UUID v4，请求重试复用表单键。
notify.ts: 隔离提示来源，统一四类操作通知，单次恢复跨整页跳转的成功文案。
node-identity.ts: 兼容新身份与旧诊断主机名，生成去重硬件摘要；不发送额外请求。
node-installation.ts: 定义 Emissary 目标版本安装材料，转义命令并清理环境凭证。
preferences.ts: 定义语言、主题类型与存储键，动画没有持久化开关。
progress.ts: 保存前台并发计数，向请求和导航提供幂等结束函数及订阅入口。
repository-refs.ts: 查询项目引用，取消过期请求并隔离迟到响应。
build-platforms.ts: 查询项目授权原生平台，优先在线默认并隔离项目迟到响应。
releases.ts: 校验与比较 SemVer。将发布流程状态映射到两种版本状态。
emissary-version.ts: 规范化设备历史标签与构建元数据，比较 Emissary 目标版本。
build-targets.ts: 校验构建目标合同，汇总宿主、Android APK ABI、制品格式与 OCI 平台。
build-trigger-types.ts: 定义项目 Webhook 入口、四类事件规则、版本策略、预览与触发结果合同。
build-trigger-copy.ts: 提供项目构建触发配置、规则条件和事件结果的中英文文案。
routes.ts: 校验业务与项目触发设置地址。交付目录切换项目时保留栏目。邮箱返回限制确认页和单个令牌。
workspace.tsx: 提供工作空间作用域和请求头，以 Next 导航状态连接顶部进度并保留未保存保护。
node-operation-types.ts: 定义有限操作、白名单探测结果和清单交付分页契约。
types.ts: 定义个人令牌、凭据、构建平台、设备摘要、交付、审计分页、镜像日志关联、构建池和 Pod 诊断类型。
unsaved.tsx: 拦截应用链接、程序导航和同文档历史遍历。通过站内对话框保护未保存编辑。
utils.ts: 格式化日期、摘要和制品大小。
workspace-navigation.ts: 为侧栏、设置正文和命令面板提供版本、交付和设置路由。

notification-types.ts: 声明账户收件箱、完整授权范围、修订、偏好与外部投递合同。
notification-copy.ts: 共享通知中心、关注星标、Webhook 事件与投递的中英文文案。

terminal-types.ts: 定义设备终端能力、会话与浏览器字节消息。
terminal.ts: 复核票据入口，提供消费 ACK、原页面重连和离开清理。

[PROTOCOL]: Update this header on change, then check AGENTS.md
