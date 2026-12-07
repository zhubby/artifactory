# crates/source-checkout/tests/
> L2 | Parent: ../AGENTS.md

upstream.rs: 验证引用剥离与移动、缺失冻结标签补取、Git 与 LFS 限速拉取和索引完整性。
manifest.rs: 验证摘要、路径和凭据来源边界。
diagnostics.rs: 验证真实进程的安全分类、大 stderr 和超时回收。
ssh.rs: 隔离 sshd 仅信任夹具工作树及 Git 目录，验证固定提交、候选密钥及主机信任失败。
sshd.Dockerfile: 提供 SSH 回归的隔离 Linux daemon，不配置宿主 sshd。

[PROTOCOL]: Update this header on change, then check AGENTS.md
