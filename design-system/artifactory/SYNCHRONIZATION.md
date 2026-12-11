<!--
[INPUT]: 生产路由、共享控件、shadcn/ui 主题与本地交互原型。
[OUTPUT]: 映射场景、样式来源和验证合同。
[POS]: 连接真实控制台、产品蓝图与交互原型。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->
# 原型与生产实现同步矩阵

生产视觉基准使用 shadcn/ui New York Neutral。工作对象的范围、状态、权限与数据由生产契约定义。原型复用主题并以浏览器内的样例状态演示交互。

## 场景和实现

| 场景 | 生产实现 | 原型入口 | 共同要求 |
| --- | --- | --- | --- |
| 登录、注册、接受邀请 | App Router 认证页面与 `auth-shell.tsx` | `#login`、`#register`、`#join` | 标题、标签、字段、提交与错误提示使用统一顺序 |
| 工作空间大厅 | `workspace-chooser.tsx` | `#workspaces` | 搜索空间，进入所选空间的项目目录 |
| 工作台 | `console.tsx`、`workspace-navigation.tsx` | `#overview`、`#projects` | 贴边侧栏、面包屑和授权导航 |
| 项目交付 | `console.tsx`、`release-table.tsx`、`release-detail.tsx` | 项目版本、构建与制品 | 表格列稳定，操作可达，长数据局部滚动 |
| 构建详情 | `build-detail.tsx`、`planning-conversations.tsx` | `#build/1048` | 读取过程、日志、计划和证据 |
| 节点与节点池 | 设备目录、`node-detail-dialog.tsx` | `#nodes`、`#node/studio`、`#pools` | 设备身份、状态、资源与操作保持可区分 |
| 设置 | 工作空间、项目和账户的设置组件 | `#settings/general`、项目设置 | 同一范围内选择栏目、编辑字段与保存 |
| 通知和快捷导航 | `notification-center.tsx`、`command-palette.tsx` | 通知入口与快捷搜索 | 选项、焦点、键盘和深链使用共享规则 |

原型操作与入口清单见 [设计系统 README](README.md)。业务路径和权限见 [产品蓝图](PRODUCT.md)。

原型在版本列表和项目概览中使用新建版本弹窗。发起构建依次选择源码、交付目标和补充构建要求。构建详情原型提供时间线，已有样例的目标资料通过执行与计划展示。

## 样式来源

- `web/src/styles/tokens.css` 定义明暗语义令牌、状态、尺寸和字体。
- `web/src/styles/theme.css` 将语义令牌映射到 Tailwind CSS 4 工具类。
- `web/src/app/globals.css` 加载主题和页面样式。
- `web/src/components/ui/` 提供跨页面复用的基础控件。
- `design-system/artifactory/prototype/` 提供代表场景和可操作示例。
- 原型的 `theme.css` 直接导入生产色彩令牌和 Tailwind 映射。

## 验证

生产验收覆盖布局、主题、长文本、键盘活跃项和 Dialog 焦点恢复。设备抽屉、选择器与通知菜单检查小屏边界。骨架、错误、空态、后台刷新、表单草稿和角色约束按现有测试确认。

原型验收覆盖所示场景、主题、导航和基本交互。真实构建、发布、通知投递、设备连接及权限验证依据控制台与 API 的测试或部署现场回执。
