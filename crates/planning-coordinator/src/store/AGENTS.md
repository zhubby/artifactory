# crates/planning-coordinator/src/store/
> L2 | Parent: ../AGENTS.md

model_requests.rs: 原子预留模型预算，拒绝重放调用。
rows.rs: 统一运行行投影与事务锁。
preparation.rs: 冻结 tags 和清单候选，等待跨库绑定，围栏本代本地就绪与进度重放。
models.rs: 声明 Coordinator 私有数据模型。
conversations.rs: 按字节预算分页。仅末页读取有效正文预览，正式记录和终态同步清除预览。
diagnostics.rs: 核对节点任务阶段、源码、制品和租约，签发 ACP 工单授权并校验核验提案。
execution_failures.rs: 校验完整 Pod 身份；对中断执行预算围栏，对终态写 outbox。
worker_reports.rs: 保存有序用量与会话，脱敏失败原因。预览校验租约、前序事件和递增序号。

[PROTOCOL]: Update this header on change, then check AGENTS.md
