# examples/
> L2 | Parent: ../AGENTS.md

README.md: 说明目标模板、工具链和真实验收边界。
android-gradle.yaml: 显式 Android 分类的 Gradle 原生构建配方。
ios-xcode.yaml: Darwin 宿主执行 iOS 应用的 Xcode 配方。
linux-rust.yaml: Linux 宿主执行非应用 CLI 的 Rust 配方。
macos-xcode.yaml: 显式 macOS 分类的 Xcode 原生构建配方。
windows-rust.yaml: Windows 宿主构建和签名非应用程序的 Rust 配方。
container-image.yaml: 非应用 BuildKit 分平台目标，由 Control 汇总两个 Linux 架构。
container-image-single-node.yaml: 单节点 BuildKit 推送完整双平台候选 Index，要求显式模拟授权。
image/: 保存双架构验收用 Dockerfile。

[PROTOCOL]: Update this header on change, then check AGENTS.md
