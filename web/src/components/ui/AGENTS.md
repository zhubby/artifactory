# web/src/components/ui/
> L2 | Parent: ../AGENTS.md

成员列表
AGENTS.md: 本目录职责、成员和依赖入口。
button.tsx: 统一 shadcn/ui New York 操作尺寸与圆角、语义变体与按下反馈。
build-platform-icon.tsx: 使用本地系统标志渲染原生平台选项，由调用方提供可访问名称。
password-input.tsx: 保留密码字段语义，提供具名显隐按钮和键盘状态。
combobox.tsx: 按类别和匹配度搜索引用，仅渲染视口附近的候选，区分输入草稿与确认值。
combobox.module.css: 定义引用筛选、固定行高、浮层边界和加载骨架。
dialog.tsx: 控制弹窗嵌套层级和焦点恢复。输入法选词时按 Esc 保留弹窗。共用草稿确认，宽弹窗和向导独立滚动正文。
directory-toolbar.tsx: 共用搜索清除、焦点恢复和骨架。视图切换可用于标题区。
input.tsx: TypeScript；提供 Input、Textarea。
markdown-body.tsx: 共用只读 Markdown 正文。跳过 HTML，图片显示替代文字。
markdown-editor.tsx: 切换 Markdown 源码与正文预览。原生文本框提交源码并发出草稿变更事件。
list-toolbar.tsx: 统一单行筛选和局部滚动，查询伸缩，计数独立对齐。
select.tsx: 外层截断选中值。Radix 渲染值和等宽浮层，隐藏字段保留原生表单事件。
status.tsx: 按业务状态选择语义图标与颜色，含两种版本状态。支持标签、圆点、文字和具名图标。
switch.tsx: 提供受控开关。等待保存时保留焦点并阻止重复提交。
tabs.tsx: 保留内容节点并统一标签键盘导航。

[PROTOCOL]: Update this header on change, then check AGENTS.md
