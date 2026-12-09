<!--
[INPUT]: shadcn/ui New York Neutral、Tailwind CSS 4 和控制台界面规范。
[OUTPUT]: 定义视觉令牌、布局、圆角、控件和状态。
[POS]: 设计规范、交互原型和生产组件共用的视觉基准。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->
# Artifactory 设计基准

选择与仓库 `web/components.json` 一致的 shadcn/ui New York、Neutral 和 Lucide。生产控件使用 Tailwind CSS 4 主题类。Radix 原语提供弹窗、选择和键盘行为。原型采用同一套黑白灰层级和语义令牌。[shadcn/ui 主题规范](https://ui.shadcn.com/docs/theming)

## 主题

| 语义令牌 | 使用位置 |
| --- | --- |
| `background` / `foreground` | 页面底色和主要文字 |
| `card` / `card-foreground` | 表单、摘要、设备卡片与统计容器 |
| `popover` / `popover-foreground` | 菜单、下拉、快捷导航与其他浮层 |
| `primary` / `primary-foreground` | 每个任务的主要操作 |
| `secondary` / `secondary-foreground` | 次要按钮和中性控件 |
| `muted` / `muted-foreground` | 表头、帮助说明和辅助数据 |
| `accent` / `accent-foreground` | 活动项、悬停区与选中导航 |
| `border` / `input` / `ring` | 分隔线、字段边界和键盘焦点 |
| `sidebar` / `sidebar-foreground` | 工作台导航 |
| `destructive` | 危险操作和失败反馈 |

浅色页面使用白底和近黑文字，深色页面使用近黑底和近白文字。主操作反转黑白。正文与导航均使用实体填色。浮层用轻阴影建立层级。已选状态通过底色、标记与文字权重表达。业务状态使用可见名称，配合语义色和简洁图形。

主题支持浅色、深色和跟随系统。主动切换保留当前页面、表单和读写上下文。定向适配增强对比、强制颜色和减少动态效果。

## 布局与排版

- 桌面工作台使用触边 Sidebar。Header、Breadcrumb 和正文顺次排布，细边框区分导航与内容。
- 窄屏工作台通过抽屉打开导航，页面正文保持单列。数据表在表格容器内横向滚动。
- 标题采用自然层级。主要操作位于当前页面标题右侧，窄屏移动至标题下方。全局工具留给导航、通知和个人账户。
- 以 Tailwind 4px 刻度设计间距。小控件使用 `rounded-md`，卡片和对话框使用更大的圆角。装饰留白让位于字段、表格和日志的有效空间。
- 中英文统一使用本地 MiSans。先使用系统字体，字体分片就绪后自动切换。源码、哈希、命令与日志中的拉丁字符使用本地 PT Mono。排版统一遵循[字体与尺寸规范](../../docs/design-system.md#字体与尺寸)。
- Lucide 单色图标用于导航和动作。图标按钮提供独立名称。品牌使用已有的单色 assembly A。

## 交互与状态

Button、Input、Textarea、Select、Dialog、Tabs 等基础控件以共享实现承载外观。组合框、表格、时间线、日志和设备详情在同一语义令牌下扩展业务布局。组件合同见 [组件规范](COMPONENTS.md)。

键盘焦点以中性色显示，不引起布局偏移。选择、当前页面、悬停和焦点均可辨认。浮层提供合适的初始焦点和关闭后的焦点恢复。长标题和标识遵循容器边界。触控命中区至少 44px。

加载骨架与真实内容的位置一致。首次读取、筛选无结果、空数据和读取失败分别呈现。后台刷新保留用户的选择、已读证据、滚动位置和草稿。危险操作说明对象及范围并要求确认。

生产实现与表单数据合同见 [控制台规范](../../docs/design-system.md)。原型覆盖和实现入口见 [同步矩阵](SYNCHRONIZATION.md)。
