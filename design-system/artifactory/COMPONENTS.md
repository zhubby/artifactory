<!--
[INPUT]: New York Neutral 主题和生产共享控件。
[OUTPUT]: 定义 Artifactory 基础组件的构成、状态与选用规则。
[POS]: 主题基准与组件分册之间的共享合同。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->
# 组件规范

Artifactory 在 shadcn/ui 的结构上组合业务控件。组件共享 Neutral 语义颜色、Tailwind 圆角与间距。按钮、字段、弹层和标签由 `web/src/components/ui/` 提供。

| 组件或模式 | 使用方式 |
| --- | --- |
| Button | 单一主操作用默认样式。次要动作用 outline 或 secondary。行内工具用 ghost。危险确认用 destructive。 |
| Input / Textarea | 标签位于字段上方。说明、约束、校验结果与字段建立可访问关联。 |
| Select | 固定选项用自定义 listbox。已选值显示在触发器内，候选项显示勾选标记。 |
| Combobox | 可编辑搜索或代码引用使用建议列表。自由输入保留原有字段合同。 |
| Tabs | 在同一对象下切换等价视图。一次展示一个激活面板。使用方向键和 Home / End。 |
| Card | 组织自足的指标、表单、项目卡片和说明。共享容器使用同一底色和边界。 |
| Table | 结构化记录使用原生表格语义。重复行固定高度，列不因长值跳动。 |
| Dialog / Sheet | 创建、编辑、确认与设备查看使用合适宽度的实体浮层。固定标题和操作区。 |
| Command | 快捷导航使用按页面、项目和设置分组的结果列表。 |
| Badge / Status | 状态用可区分的图标，标签用简洁文字。图标提供可访问名称。 |
| Alert / Toast | 字段错误靠近字段，操作结果采用顶部通知。保留错误原因和重试操作。 |
| Skeleton / Progress | 骨架匹配内容位置。顶部进度只表示需要等待的前台请求。 |

- [表单、操作和选择](COMPONENTS-INPUTS.md)
- [导航、数据与证据](COMPONENTS-DATA.md)
- [浮层、系统反馈与边界状态](COMPONENTS-FEEDBACK.md)

各代表组件的验证入口见 [同步矩阵](SYNCHRONIZATION.md)。
