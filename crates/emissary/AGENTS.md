# crates/emissary/
> L2 | Parent: ../../AGENTS.md

VERSION: 记录 Emissary 独立发布版本。
Cargo.toml: 声明独立版本、原生程序、发布工具、Prost 清单和 Windows 依赖。
build.rs: 在发行构建中登记内嵌 Pi 组件的固定资产路径。
Dockerfile: 构建使用独立版本的 Linux 节点镜像。
PORTING.md: Rust 执行节点的行为契约与验收边界。
src/: 主机识别、接口诊断缓存、mTLS 会话、有限操作、隔离执行与 OTA。
tests/: 真实进程、Git、存储与原生服务验收。

[PROTOCOL]: Update this header on change, then check AGENTS.md
