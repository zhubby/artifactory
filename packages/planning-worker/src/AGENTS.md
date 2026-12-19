# packages/planning-worker/src/
> L2 | Parent: ../AGENTS.md

planning.ts: 主体规划预览正文，按需提问并提供候选答案。按补充和固定源码复核经验，支持双模式镜像配方并提交提案。
reply-preview.ts: 限频合并正文增量，保留未完成的密钥前缀。正式消息结束时撤销预览请求。
planning.test.ts: 用模型桩验证提问选项、正文预览、跨段脱敏和丢包恢复。覆盖补充、经验、模型配置、预算、原生预检、诊断与制品核验。
model-configuration.ts: 按协议与显式配置构造请求字段，隔离名称和端点推断。
pod-main.ts: 获取 Kubernetes Planning coordinator 租约；用退出码区分未确认中断和终态。
pod-main.test.ts: 验证终态确认、提案恢复、审计幂等和响应字节上限。
source-tools.ts: 提供只读 checkout 分页搜索、范围读取与诊断源码片段。
source-tools.test.ts: 验证行范围、零命中与单文件搜索续页，拒绝不安全路径和文件。
node-mcp.ts: 暴露授权节点查询、原生委派工具与任务作用域。
node-mcp.test.ts: 验证 MCP 授权、预检、固定源码片段、工单重试、维护受理与诊断截止时间。
transport/: 封装规划协调器 HTTP 租约、ACP 工单轮询与持久提案。

[PROTOCOL]: Update this header on change, then check AGENTS.md
