# oci-registry-client/src/
> L2 | Parent: ../AGENTS.md

lib.rs: 向 Control 与 Publisher 导出共享 OCI 仓库客户端。
auth.rs: 解析 Registry Bearer 挑战并限制凭据发送目标。
client.rs: 有界读取 Manifest，并通过临时文件校验和传输 Blob。
graph.rs: 保留原始 Index 摘要并校验完整平台集合、变体、Release 标签和 Manifest 图，按摘要复制。
graph_tests.rs: 通过本机 OCI 服务及显式环境指定的真实 BuildKit 输出验证原始 Index、额外与缺失平台、图顺序、ARM 变体和损坏拒绝。

[PROTOCOL]: Update this header on change, then check AGENTS.md
