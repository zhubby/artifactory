# packages/planning-worker/src/
> L2 | Parent: ../AGENTS.md

planning.ts: 固定构建目标，委派节点任务，提交计划与制品核验提案。
planning.test.ts: 验证模型配置、预算、应用分类、凭据脱敏、原生预检、诊断回退与制品核验。
model-configuration.ts: 按协议与显式配置构造请求字段，隔离名称和端点推断。
pod-main.ts: 获取 Kubernetes Planning coordinator 租约；用退出码区分未确认中断和终态。
pod-main.test.ts: 验证终态确认、提案恢复、审计幂等和响应字节上限。
source-tools.ts: 提供只读 checkout 分页搜索、范围读取与诊断源码片段。
source-tools.test.ts: 验证行范围、零命中与单文件搜索续页，拒绝不安全路径和文件。
node-mcp.ts: 暴露授权节点查询、原生委派工具与任务作用域。
node-mcp.test.ts: 验证 MCP 授权、预检、固定源码片段、工单重试、维护受理与诊断截止时间。
transport/: 封装规划协调器 HTTP 租约、ACP 工单轮询与持久提案。

[PROTOCOL]: Update this header on change, then check AGENTS.md
