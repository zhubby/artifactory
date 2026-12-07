# .github/workflows/
> L2 | Parent: ../AGENTS.md

ci.yml: 验证独立发布版本、前端与服务契约、镜像链、切换及原生 OTA。
deployment-images.yml: 按源码 SHA 发布 amd64 镜像，各镜像使用所属发布线版本。
emissary-release.yml: 校验 Emissary 标签和发布输入，验证并签发六平台 Pi ACP 内置资产，发布独立双架构镜像。
release-images.yml: 校验平台标签和发布输入变更，发布双架构镜像和四个版本化 Chart。
trial-image-mirrors.yml: 保留数据库、S3、tls-edge、Registry 与 BuildKit 固定 digest。
web-image.yml: 单独发布固定源码的 Web 镜像。

emissary-native-candidate.yml: 在候选分支验证六平台原生制品、Pi 启动、服务维护与回退。

[PROTOCOL]: Update this header on change, then check AGENTS.md
