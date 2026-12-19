<!--
[INPUT]: 原生配方、AI 执行计划和签名校验。
[OUTPUT]: 定义目标分类、镜像构建模式、宿主与任务步骤约束。
[POS]: 执行计划字段的配置入口。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->
# 执行配方 v1 与历史配置

所有新构建使用 [零侵入 AI 构建](ai-builds.md)：平台保存目标和说明，Pi 生成 `ExecutionPlan v1`，其 `recipe` 复用下述校验规则。无需在原仓库创建配置文件。以下 YAML 仅用于理解内部配方和迁移前历史记录，不是新构建入口。

历史构建保留仓库根目录 `artifactory.yaml`（最大 256 KiB）的原始 YAML、解析快照、参数和所选目标。已解析历史任务重试使用原计划和提交，不重新解析移动分支。

编辑器 schema：`schemas/artifactory.v1.schema.json`。真正的跨字段限制以 `Recipe::parse` 为准：阶段必须按 build → sign → verify 排序；签名必须同时配置授权引用、sign 阶段和 verify 阶段；步骤超时不能大于目标超时。未知字段和 schema 版本被拒绝。

```yaml
version: 1
parameters:
  CHANNEL: preview
release:
  enabled: true
targets:
  linux-amd64:
    os: linux
    arch: amd64
    application_platform: null
    executor: native
    labels: {zone: internal}
    capabilities: [cargo]
    timeout_seconds: 7200
    steps:
      - name: build
        run: cargo build --release --locked && mkdir -p dist && cp target/release/myapp dist/myapp
      - name: verify
        phase: verify
        run: ./dist/myapp --version
    artifacts: [dist/myapp]
```

## 字段与语义

- `os` 是 **Emissary 宿主**，只接受 `linux`、`darwin`、`windows`；Android/iOS 是应用目标名，不是新的 Emissary OS。
- `arch` 为宿主 `amd64` / `arm64`。需要特定产物架构时由节点标签、能力和项目命令明确约束，不能从宿主架构推断制品兼容性。
- `application_platform` 显式描述应用平台：`macos`、`ios`、`android`、`linux`、`windows`。CLI、库、服务端和 OCI 镜像使用 `null`。AI 计划的每个目标必须填写；独立配方省略时按非应用处理。平台不根据宿主、目标名称或扩展名推断应用类别。iOS 使用 `ios` 和 `os: darwin`，不套用 macOS 默认签名。
- `executor` 支持 `native` 和 `buildkit`。`buildkit` 目标必须包含 `image`，使用 Dockerfile 和 BuilderPool，不填写原生 steps/artifacts、设备标签或签名字段。完整双架构示例见 [集群镜像构建](image-builds.md#目标与凭据)。
- `image.build_mode` 支持 `distributed` 和 `single_node`，省略时使用分平台构建。`single_node` 使用一个 BuildKit 推送完整多架构 Index，跨宿主架构执行还须设置 `image.allow_emulation: true` 并由构建池允许相应模拟平台。
- `capabilities` 是工具版本 / 帮助命令可执行性探测的约束，失败的占位程序不进入能力集合；仍不证明 SDK 完整、授权有效或真实构建成功。默认额外要求 Git 和每一步所用 shell 可用。
- Unix 默认 `bash`，Windows 默认 `powershell`；允许显式 `sh`、`bash`、`pwsh`、`powershell`。工具链需要预装，Emissary 不自动安装。
- `labels` 必须精确匹配管理员设置的节点标签。项目可用节点池由控制平面项目授权确定，执行计划不能扩大授权。
- `parameters` 为非敏感字符串默认值，名称匹配 `[A-Z][A-Z0-9_]{0,63}`，值最大 4096 字节，传入 `ARTIFACTORY_PARAM_<NAME>`。API 不能传入未声明参数。
- 内置环境包括 `ARTIFACTORY_COMMIT_SHA`、`ARTIFACTORY_BUILD_ID`、`ARTIFACTORY_TARGET`。不得把密码、Token、签名私钥放进参数或打印到日志。
- 目标默认 7200 秒，最大 86400 秒；步骤默认 3600 秒。缩短目标超时时必须同步指定更短的步骤超时。
- 步骤顺序执行；错误停止该目标。不同目标独立调度，不支持任意 DAG、步骤条件或 Actions `uses:`。

## 制品

`artifacts` 是相对于本次 checkout 的 doublestar glob；每一条都必须至少匹配一个文件。拒绝绝对路径、`.` / `..` 路径段、反斜杠、冒号、符号链接及非普通文件；工作区按 attempt 分开。目录需要先打包；不收集 `.git`。

单个文件大小范围 1 byte 到 20 GiB。Emissary 用同一打开描述符计算摘要并上传；服务端再次检查字节数与 SHA-256，把验证过的字节写到只读下载的独立 final key。旧 staging PUT 地址不能覆盖已发布内容。临时校验文件使用控制平面数据目录，需要足够磁盘空间。

原生制品不提供内容去重或构建缓存。镜像构建缓存只在本次 Pod 有效，不跨任务共享。镜像 blob 位于独立 Bucket。当前不自动回收对象；运维不能随意清除已被 Release 引用的对象。

## 签名与发布

`signing_profiles` 只包含引用名。本机方案需要项目授权、节点授权及本机 Emissary 的 `signing_profiles` 匹配；本机方案的私钥不上传控制平面。托管方案从项目默认方案固定版本，并在同一节点临时领取。托管材料的环境变量仅在 sign 步骤注入。本机方案保留 sign / verify 注入行为，但**同账号可信宿主执行不构成秘密沙箱**。

本版每个所选目标都视为必需目标。所有目标、步骤、签名 / 校验和制品登记成功后，该构建才具备正式发布条件。`release.enabled` 在历史配方中是仓库许可。正式发布由 API 的显式请求及调用者 release 权限控制，模型不能开启发布。

版本号创建后不可修改，同项目版本唯一。版本说明在各发布状态均可编辑。正式发布冻结一次完整构建的交付内容，后续只允许重试相同内容。构建结果与发布结果分离；执行重试只允许草稿 Release，并需要 build 权限。

`examples/` 是需要按真实项目、SDK、证书与分发方式适配的模板，不代表五种目标已经通过设备或商店验收。

## Control 多副本

连接数、制品校验并发、调度批量、排空、独立 Source 和统一 OTA 配置见 [Control 多副本配置](control-ha.md#存储和连接预算)。这些预算按每进程计算；Helm 的 `values-ha.yaml` 包含三副本示例。

托管方案支持加密上传与按任务临时下发。
配置和安全边界参见[应用签名](signing.md)。
