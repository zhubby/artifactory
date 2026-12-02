# crates/source-checkout/src/
> L2 | Parent: ../AGENTS.md

lib.rs: 导出清单、临时检出和仓库引用查询。
manifest.rs: 定义唯一源码清单、临时材料和摘要验证。
git.rs: 隔离 Git 环境与临时凭据。按 pack 增长或 LFS 下载进度计算空闲时限，取消或超时后回收进程树。
checkout.rs: 分阶段拉取最终仓库、冻结祖先标签、下载 LFS，用独立索引验证只读源码。
refs.rs: 查询上游引用；列表保留 annotated tag 对象，构建解析固定同次广告的剥离提交。
diagnostics.rs: 从有界 stderr 生成不含凭据的固定失败分类。
progress.rs: 定义引用解析与规划准备阶段、进度序号和安全失败诊断。

[PROTOCOL]: Update this header on change, then check AGENTS.md
