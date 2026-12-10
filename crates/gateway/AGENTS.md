# gateway/
> L2 | Parent: ../../AGENTS.md

Cargo.toml: 固定 Pingora 0.9.1，启用 Rustls、接受过滤回调与 tracing 日志。使用 base64 读取仓库 JWT 到期字段。
Dockerfile: 交付独立网关运行镜像。
src/: 同进程提供四监听。公开事件使用独立并发预算与认证封套。全部监听就绪后报告健康。

[PROTOCOL]: Update this header on change, then check AGENTS.md
