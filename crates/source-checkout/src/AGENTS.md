# crates/source-checkout/src/
> L2 | Parent: ../AGENTS.md

lib.rs: 导出清单、临时检出、凭据来源校验和仓库引用查询。
manifest.rs: 定义唯一源码清单、临时材料、摘要与凭据来源校验。
git.rs: 为每个上游操作按作用域尝试候选凭据。按 pack 或 LFS 进度计算空闲时限。
checkout.rs: 分阶段拉取最终仓库、冻结祖先标签、下载 LFS，传递同源父仓库并用独立索引验证只读源码。
refs.rs: 查询上游引用；列表保留 annotated tag 对象，构建解析固定同次广告的剥离提交。
diagnostics.rs: 从有界 stderr 生成脱敏失败分类，并标记可更换凭据的访问失败。
progress.rs: 定义引用解析与规划准备阶段、进度序号和安全失败诊断。

[PROTOCOL]: Update this header on change, then check AGENTS.md
