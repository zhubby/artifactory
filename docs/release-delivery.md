<!--
[INPUT]: 版本元数据、三步构建引导、独立源码与目标、冻结交付。
[OUTPUT]: 定义版本、联合构建、平台与 ABI 选择、Control 与设备核验和正式交付。
[POS]: 项目版本工作台的产品契约；平台自身版本见 versioning.md。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->
# 项目版本交付

项目包含多个 Release。每次构建必须属于一个 Release。正式发布选择该版本的一次完整成功构建。

## 创建版本

版本严格采用 SemVer，例如 `1.2.3` 或 `1.2.3-rc.1`。版本最多 100 ASCII 字节，不接受 `v` 前缀、`+metadata`、空格或数字前导零。大小写保留，不自动改名。列表按 SemVer 排序。

同项目版本唯一，创建后不可修改。`1.2.3-rc.1` 和 `1.2.3` 是独立版本。发布 RC 后创建稳定版并重新构建，不通过改名升级。

创建时仅填写版本号和版本说明。说明允许留空，最多 16000 UTF-8 字节，按多行文本展示。各发布状态均可修订说明，已有构建和正式交付保持原内容。

Release 不保存分支、Tag、构建要求或目标合同。版本说明不充当 AI 构建指令。

## 构建与源码

每次构建独立选择分支或 Tag、构建要求、完整目标合同与参数。原生目标固定逻辑 key、主机系统、架构与应用平台。镜像目标固定组件 key 和全部 OCI 平台。同版本构建可以采用不同源码和目标。

在版本详情点击「发起构建」，依次完成「源码 → 目标 → 确认」。源码支持分支、Tag 和手动输入引用。确认时可填写自然语言要求。留空时按所选平台构建并收集可分发产物。

控制台每次构建可单独或同时勾选原生制品和 OCI 镜像。每种已勾选类型至少选择一个平台。原生制品的每个平台生成独立执行目标。OCI 镜像使用一个目标，可多选 `linux/amd64`、`linux/arm64`、`linux/riscv64`、`linux/arm/v7` 和 `linux/arm/v6`。新增平台的构建池配置见[镜像构建](image-builds.md)。

每个原生目标单独选择制品格式。选择「按项目产物」时，发布使用实际文件的后缀。显式选择时，目标合同保存后缀，规划按该格式生成制品，发布检查制品路径。确认页显示所选平台与制品格式，可为本次构建补充统一要求。

| 原生目标 | 可选格式 |
| --- | --- |
| Windows | `.msi`、`.exe`、`.zip` |
| macOS | `.pkg`、`.dmg`、`.zip` |
| Linux | `.deb`、`.rpm`、`.AppImage`、`.tar.gz` |
| Android | `.apk` |
| iOS | 真机 `.ipa`、模拟器 `.app.zip` |

Android APK 支持 `arm64-v8a` 和 `x86_64`。所选 ABI 写入目标合同和交付文件名。同一授权 Linux 或 macOS 宿主可执行两个 ABI 的构建，宿主需要对应的 Android 工具链。iOS 使用已授权的 Apple Silicon Mac。IPA 导出需要 Xcode 项目配置和节点授权的签名身份。macOS 托管签名目前校验 DMG 和 ZIP，PKG 使用项目和节点的安装包签名设置。

每步校验当前回答，最后确认才创建 Build。返回或从摘要修改时保留其他回答，修改完成后返回确认。关闭已修改的弹窗须确认放弃草稿；关闭后不保存草稿。提交期间禁止重复提交、编辑和关闭。提交失败保留回答供重试。轮询发现 Release 或项目已不可构建时保留草稿，并禁用最终提交。

创建构建时快照当前项目的仓库地址、凭据引用和绑定。后续项目设置变化不改变该构建的来源。

每次构建创建自己的 SourceTask，解析所选 ref 并固定完整 SourceManifest，包含根提交、子模块、LFS 对象和标签。同一任务的准备进程重试保留已 pin 的 OID 和标签；同一构建的规划与执行重试复用固定清单。新建构建重新解析移动分支或 Tag。解析失败、超时或取消仅影响所属构建。

每次构建执行自己的全部目标。AI 选择构建方法，服务端检查目标 key、原生平台、镜像组件与全部架构。AI 不能减少本次目标或指定正式标签。

原生环境与 BuildKit 参数均包含 `ARTIFACTORY_RELEASE_ID`、`ARTIFACTORY_RELEASE_VERSION`。平台强制写入并读回 OCI `org.opencontainers.image.version` 和 `org.opencontainers.image.revision`。

项目仍需在自己的构建脚本或 Dockerfile 中消费版本参数。本期不验证所有包格式的内部版本，不改写签名后的文件内容。

## 正式发布

版本页面显示 `pre-release` 或 `release`。发布流程使用 `draft → publishing → published`，发布失败进入 `publish_failed`。只有 `draft` 接受新构建，发布成功后显示 `release`。

发布选择一次完整成功构建，按该构建自己的源码和目标检查结果。整个版本的源码任务、规划、原生 attempt、镜像执行与执行 Pod 均已停止。发布与构建创建、重试共享 Release 锁。

项目可要求候选原生制品先通过核验。

- `identity-v1` 由 Control 流式读取私有对象，校验大小与 SHA-256。新任务和重试都无需模型或规划 Pod。升级前已排队的任务沿用原流程。
- `native-smoke-v1` 由 Pi 选择获授权且开启 ACP 的同平台设备。设备执行登记配方并返回零退出码。Control 复核回执和对象。

每个 Control 副本按 `ARTIFACTORY_ARTIFACT_VERIFY_CONCURRENCY` 限制并发，默认 4，范围 1–32。单版本每批最多排入 4 个本地核验，设备核验按顺序排队。Control 首次领取后 65 分钟内须完成。租约每 30 秒续期，失联 90 秒后其他副本可接管。核验读取与上传完成后的推广写入各自按每 MiB 1 秒另加 60 秒计算，最短 5 分钟，最长 60 分钟。设备核验仍受规划预算约束。

发布事务按所选构建、目标、制品 ID、大小、摘要和当前项目规则复核回执。设备关闭 ACP 后，发布仍按当前项目规则要求核验回执。等待或失败期间 Release 保持草稿，构建保留成功结果。可在构建产出面板重跑失败的核验。 [设备配方](operations.md#源码试跑与候选制品检查)

首次发布冻结 selected Build、源码清单、目标快照、文件 sha256、完整 OCI 图摘要和 delivery manifest。全部正式文件和镜像必须来自所选构建。冻结后不能换构建或启动新的构建；失败仅重试相同内容，不能退回草稿。

交付清单采用 `schema_version: 2`，记录所选构建的引用、提交、源码清单与目标快照。版本说明不写入冻结清单，修正文案不改变 manifest、SHA256SUMS 或镜像摘要。

构建阶段只生成 execution 隔离的候选镜像。Release 发布才推广正式仓：

```text
{workspaceUUID}/{projectUUID}/images/{component_key}:{release.version}
```

每个组件的唯一版本标签指向完整多架构 OCI Index。正式仓不提供 `latest` 或用户别名。普通 API Token 只能 pull。平台发布身份必须经过 Gateway 的租约与完整 Manifest 白名单校验。版本与根摘要永久绑定，失败或租约过期不释放绑定。

Registry 网络入口仅允许 Gateway。Manifest 在转发前完成有界读取与校验；Blob 保持流式传输。

## 下载与分发

原生交付名采用：

```text
<project_slug>-<artifact_key>-<version>-<application_platform_or_host_os>-<arch><format_suffix>
myapp-desktop-1.2.3-windows-amd64.zip
```

逻辑 key 使用小写安全字符。后缀支持 `.tar.gz`。完整名称必须安全、在版本内唯一且不超过 255 字节；冲突和超长直接拒绝，不截断。原始路径、对象 key、文件字节、sha256 和签名证据保持原身份。

下载票据绑定正式名称。GET、HEAD 与 Range 返回相同 `Content-Disposition`。版本同时提供 `<project>-<version>-release.json` 和 `<project>-<version>-SHA256SUMS`。

外仓只分发已发布版本中选定的镜像。镜像标签使用版本号。平台拒绝标签冲突并读回校验。分发状态独立于版本。外仓离开平台后的防覆盖由其不可变策略保证。
