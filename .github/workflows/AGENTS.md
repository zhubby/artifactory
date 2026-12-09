# .github/workflows/
> L2 | Parent: ../AGENTS.md

ci.yml: 验证独立发布版本、前端与服务契约、镜像链、原生 OTA 和 Android ARM64 交叉构建。
deployment-images.yml: 按源码 SHA 发布 amd64 镜像，各镜像使用所属发布线版本。
emissary-release.yml: 验收并签发七平台 Pi ACP 内置资产。Linux 镜像在原生运行器构建，按摘要发布。
release-images.yml: 校验平台标签和发布输入变更，发布双架构镜像和四个版本化 Chart。
trial-image-mirrors.yml: 保留数据库、S3、tls-edge、Registry 与 BuildKit 固定 digest。
web-image.yml: 单独发布固定源码的 Web 镜像。

[PROTOCOL]: Update this header on change, then check AGENTS.md
