<!--
[INPUT]: 部署选定的 Emissary 版本、节点 mTLS、签名清单和固定启动器。
[OUTPUT]: 定义固定目标升级、Pi 组件交付、信任和失败恢复。
[POS]: 原生节点升级的发布与运维契约。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->
# Emissary OTA 升级

Emissary 在 `crates/emissary/VERSION` 维护自己的发布版本。
升级和首次安装使用部署选定的 Emissary 目标版本。
默认目标为 `0.2.5`，即拆分时已发布的签名版本。
部署管理员可用 `ARTIFACTORY_EMISSARY_TARGET_VERSION` 指定目标。
Helm 使用 `controlPlane.emissaryTargetVersion`，所有 Control 副本使用相同的目标。
目标使用稳定 SemVer，例如 `0.2.5`。
节点通过已有 mTLS 出站连接接收升级命令，使用私有 S3 的短期签名地址下载。
普通升级不需要 SSH 或管理员密码。
升级由工作空间管理员在控制台发起。
目标高于节点版本时显示可用升级，不自动创建更新或排空节点。
发行导入、节点上线和池恢复均不代表升级授权。

节点已达到目标或运行更高版本时，拒绝发起升级。
历史 `v`、`emissary-v` 前缀和合法构建元数据不改变 Emissary 版本的优先级。
例如 `0.2.0+terminal.abc` 与 `0.2.0` 具有相同优先级。
升级使用当前工作空间中匹配目标版本的签名发行。
缺少该发行或出现多个标签歧义时，不创建更新、不排空节点。
版本目录的导入时间不参与目标选择。

## 从控制台发起升级

打开工作空间设置的「Emissary」。使用「版本」标签检查目标版本或导入签名包。
通过「节点池升级策略」调整并发与暂停状态，通过「升级执行记录」查看结果。

在节点详情的运维分区查看节点当前版本和 Emissary 目标版本。
确认对应签名发行已就绪、节点在线且 OTA 启动器已启用。
管理员点击「升级至目标版本」，确认后创建一次持久化更新。
控制平面冻结目标发行，并通过现有 mTLS 连接下发命令。
节点完成验签、等待在途构建结束、激活和健康确认。
候选版本失败时，启动器恢复原版本并上报结果。

目标发行包含 Pi ACP 时，同一次 Emissary OTA 将内置 Pi 交付到现有设备。候选运行程序在服务账户的数据目录按组件摘要校验并准备 Pi。准备失败触发候选版本回滚，原运行程序使用自己的组件版本。升级沿用设备身份与原生服务。工作空间管理员在设备详情开启 ACP 并完成模型就绪检查后，设备可接收委派。 [内置 Pi 配置](operations.md#内置-pi)

同一节点重复提交当前目标时，返回原未完成更新。
服务端使用部署选定的 Emissary 目标版本。
确认请求携带当时的 Emissary 目标版本和发行 ID，作为目标前置条件。
服务端目标已变化时拒绝请求，要求重新确认。
节点离线、已吊销、证书过期或缺少 OTA 支持时拒绝发起。
节点池暂停或并发额度已满时，先恢复策略或等待其他更新完成。
新安装命令自动初始化启动器，但不授权后续升级。
已有旧节点缺少远程初始化协议，须先完成一次启动器准备。

## 发布与信任配置

`.github/workflows/emissary-release.yml` 在 Linux、macOS 和 Windows 的 amd64 与 arm64 原生 runner 上构建发行，并用 NDK 交叉构建 Android ARM64。
七个平台均内置固定版本的 Pi SDK、适配器和 Node.js。
发布 job 签名七个平台的大小、SHA-256、版本、Git commit 和协议范围。
单资产上限为 128 MiB。签名覆盖清单原始字节。
控制平面继续接受完整的旧六平台签名发行。
协议主版本仍为 1。

在受保护的 GitHub `emissary-release` Environment 中设置 `EMISSARY_RELEASE_SIGNING_SEED`，值为独立 Ed25519 私钥的 32 字节 seed 的 base64。只允许发布 job 读取该 Secret。推送 `emissary-v*` Git 标签，或手动执行工作流并选择一个已存在的 Git 标签。工作流不覆盖已有 Release。

部署管理员通过 `ARTIFACTORY_EMISSARY_RELEASE_SOURCE` 指定发行配置文件。
未设置时读取 `${ARTIFACTORY_DATA_DIR}/emissary-releases.json`。
Helm 的 `controlPlane.releaseSourceConfigMap` 将同一公开信任配置挂载到全部副本。
文件示例：

```json
{
  "repository": "owner/artifactory",
  "api_base": "https://api.github.com",
  "public_keys": ["BASE64_ED25519_PUBLIC_KEY"]
}
```

私有仓库可为控制平面提供 `ARTIFACTORY_EMISSARY_GITHUB_TOKEN`。`api_base` 也可指向预先配置的 GitHub Enterprise API；生产环境要求 HTTPS。浏览器提交的字段只有版本标签，不能指定任意下载 URL。下载地址由固定仓库和 GitHub asset ID 构造，重定向限制为配置的 API 主机和 GitHub HTTPS 下载主机。

版本导入校验签名、平台集合、协议、大小及每个资产的完整 SHA-256。平台集合允许完整的旧六平台或当前七平台。全部校验成功后才建立版本目录记录。对象按 manifest 摘要存储。版本号内容不可覆盖，同内容重复导入返回原 ID。未配置验签公钥时拒绝导入。测试密钥必须独立于正式发布密钥。

## 一次性安装固定启动器

新安装使用 Rust Emissary、全新的 `emissary.json` 和注册身份。管理员为专用普通服务账户准备 SDK、PATH、签名环境和二进制后，以该账户初始化 OTA，再安装和启动原生服务：

Windows 的 MSVC 构建还需要与 Emissary 架构匹配的 Microsoft Visual C++ v14 运行库。
从 Microsoft 获取 [amd64](https://aka.ms/vs/17/release/vc_redist.x64.exe) 或
[arm64](https://aka.ms/vs/17/release/vc_redist.arm64.exe) 安装包，校验 Microsoft
Authenticode 签名后由管理员安装。缺少 `VCRUNTIME140.dll` 时，程序可能以
`0xc0000135` 退出且没有命令行输出。运行库属于一次性主机准备，未包含在 OTA 资产中。

准备完成后执行：

```sh
artifactory-emissary ota-init --config /path/to/emissary.json --public-keys BASE64_ED25519_PUBLIC_KEY
artifactory-emissary service --action start --config /path/to/emissary.json
```

`ota-init` 拒绝覆盖已有 OTA 配置。它在配置旁创建独立的 `ota.json`，将初始运行程序复制到服务账户管理的版本目录。设备配置严格解析 `emissary.json`，拒绝未知字段和重复字段。

```json
{
  "directory": "/path/to/managed-root/ota",
  "public_keys": ["BASE64_ED25519_PUBLIC_KEY"]
}
```

`run` 和 `service-run` 检测 OTA 配置后启动固定 supervisor；没有 OTA 配置时直接运行 Emissary。版本目录、升级记录和邮箱仅供服务账户访问。Windows 需给该账户授予目录的继承修改权限，保留证书和服务配置原有私有 DACL。固定服务 EXE 不参与 OTA，避免覆盖运行中的 Windows EXE。不要以 root / LocalSystem 运行构建。

## 运行与恢复

控制平面使用节点事务锁协调升级与任务分配，`ota_draining` 独立于管理员 `draining`。
每个节点最多一个未完成升级。
节点与池的历史版本覆盖不再改变目标。
每池默认同时一个升级，失败或回滚会暂停后续升级。
节点离线时拒绝创建更新；重连后仍需管理员发起。
已接受的更新断线后，按原执行记录恢复命令发送。
运行程序提交邮箱遇到锁或磁盘故障时保持运行。
内存只保留一个待提交请求，每秒重试。
新generation替换旧请求，同代cancel优先于apply。
缓存未知或维护围栏存在时，等待准入恢复后再提交。
提交成功前不报告已接受，锁竞争不覆盖原邮箱。
控制平面滚动升级期间，已开始的更新继续使用原冻结清单。
新更新使用接收请求的服务实例所配置的 Emissary 目标版本。

阶段为：等待接收 → 下载校验 → 排空 → 启动确认 → 成功。下载在启动器后台进行，不阻塞 Emissary 心跳。排空要求任务终态得到控制平面确认、Worker 退出、所有日志得到确认；Worker 的产物登记先于任务终态。旧运行程序先通过已认证心跳报告即将激活，取得控制平面确认后才允许启动器切换，因此候选程序无法连接时也保留可见的激活阶段。不会为了升级取消构建。

候选运行程序必须在 120 秒内以原证书重连，报告目标版本，并取得同一连接连续三次心跳确认，才能原子提交当前版本。重连会重置确认计数。启动失败、确认前退出或超时会恢复原版本；节点成功报告完成前，控制平面持续阻止新任务。升级命令带持久化单调序号，重复和迟到命令不重启已完成操作。

内置 Pi 的模型就绪检查独立于候选运行程序的心跳确认。ACP 关闭、模型未授权或暂时不可达时，设备仍按上述条件确认升级。

`state.json` 原子持久化当前、候选、上一版本及升级结果。启动器重启发现未完成激活会恢复原版本；下载或排空期间被中断会报告失败并保留原版本，不自动循环重试。Windows 使用 Job Object 清理候选进程树；原生服务仍负责自动启动及启动器故障重启。

原生服务停止或重启时，启动器关闭私有控制管道通知运行程序退出，运行程序等待 Worker 清理构建进程树和工作目录，并保留当前 mTLS 连接最多 5 秒等待任务终态和日志确认；启动器等待 8 秒后仍未退出才强制结束。Linux systemd 使用 `KillMode=mixed`，先通知主服务，超时再清理整个服务控制组。macOS 安装器设置 launchd `ExitTimeOut=15`，避免系统默认的较短期限提前结束启动器、留下不响应退出的候选。运行程序仅响应进程停止信号，网络连接断开产生的 `SIGPIPE` 不会触发退出。此退出路径独立于升级排空流程。

取消排队升级立即恢复调度；已送达节点的取消要等待启动器确认。
已经进入激活的操作继续完成或回滚，界面显示最终结果。
取消不会修改原来的管理员排空状态。
失败、回滚和取消的同一目标不会自动循环重试。
管理员只能重试仍匹配当前 Emissary 目标版本的失败更新。
节点已是当前版本时，拒绝重复重试。
候选失败时，启动器仍自动恢复上一运行版本。

`spool/` 中存在未确认日志时保持排空，不能通过删除日志绕过。可检查节点磁盘、证书期限、连接状态与产物存储后恢复传输。固定启动器自身、SDK 和系统工具链不属于运行程序 OTA；启动器更换使用独立管理员维护入口。证书也不会自动续签。

## 下载观察与固定启动器维护

实际父启动器使用实例握手报告空间、进度、GC和Range能力。
运行程序版本不代表固定启动器具备这些能力。
旧启动器缺少握手时显示未知进度，不能推算百分比。
Control确认 `emissary-ota-observability-v2` 后接收扩展观察。
节点详情中的 `emissary_ota_status.observability` 保存最近有效观察。
进度绑定更新、generation、资产摘要和单调序号。
排空分别报告Worker、日志记录/字节、终态待确认、终端和有限操作。
90秒无进展显示停滞，不能据此强制激活或删除队列。

新启动器先校验同摘要缓存，再读取目标文件系统空间。
需要余量为 `remaining + max(64MiB, ceil(size/10))`。
GC保护current、previous、candidate和活动下载。
它额外保留最近使用的两个已验证资产，缓存上限512MiB。
未知文件、链接和无法确定保护集合的状态拒绝清扫。
Range只延续当前一次下载，300秒总期限包括重试与续签。
进程重启仍按原恢复规则失败或回滚，不自动跨进程续传。
过期票据通过原节点mTLS续签，不能更改冻结发行或资产。
文件系统报告余量不保证后续写入成功。
APFS实测在仍报告数MiB余量时返回ENOSPC。
磁盘满也会阻止失败状态或进度的原子落盘。
保留进度只代表最近一次成功保存的观察，不能推断成功。
下载结果保存失败或下载保护释放失败时，启动器保持当前运行程序。
它每秒重试，结果耐久保存并释放保护后才继续排空与激活。
满盘期间不能保证写下终态；空间恢复后再保存结果。
排空确认后，启动器先耐久保存激活意图，再停止当前运行程序。
存储锁或激活意图保存失败时，保持当前程序并每秒重试。
候选取得三次健康确认后，成功状态保存失败也保持候选运行。
启动器保留已取得的确认并每秒重试，耐久保存后才提交版本指向。
提交重试期间读到新会话时，重新要求该会话的三次独立确认。
该确认不跨启动器重启保留；重启仍遵循原激活中断恢复规则。
候选退出、启动失败或健康超时时，先恢复原current，再保存恢复终态。
恢复终态保存失败时保持原程序，并暂停后续更新直到保存成功。
新请求先耐久保存接受状态，再删除同一邮箱请求。
接受状态保存失败时保留原状态、邮箱与当前程序，每秒重试。
接受后清理旧下载或邮箱失败时，保持当前程序并重试清理。
取消已接受后不重启原下载；提交与消费共用私有request.lock。
交接重试保留不同请求，邮箱锁故障不阻止已有候选健康确认。
运行程序写入健康确认或排空标记失败时保持运行。
保存成功前不消费该心跳确认，后续有效确认继续尝试。
重连先耐久清空旧会话健康确认，保存失败每秒重试。
会话围栏保存成功后才建立新连接，不能复用旧会话确认。

管理员从固定签名发行取得同平台候选、manifest和signature。
先在受信环境验签并取得候选SHA-256，再执行安装脚本维护模式：

```sh
sh installer.sh --maintain-launcher \
  --installed-binary /path/to/fixed/artifactory-emissary \
  --candidate /path/to/signed/artifactory-emissary \
  --candidate-sha256 SIGNED_ASSET_SHA256 \
  --manifest /path/to/emissary-manifest.json \
  --signature /path/to/emissary-manifest.sig \
  --config /path/to/emissary.json
```

Windows安装脚本使用 `-MaintainLauncher` 和对应同名参数。
旧安装缺少新鲜活动记录时，先由管理员正常停止服务，附加 `--service-stopped`。
维护工具再次使用既有公钥验签，拒绝活动OTA和未结束操作。
固定启动器维护保留未确认日志和清单；运行程序OTA仍要求业务排空。
脚本先固定管理员私有副本，再校验该副本摘要并执行。
维护与中断恢复共用独占锁，拒绝并发替换。
维护围栏使用随机标识。运行时关闭新准入后确认同一标识。
新鲜空闲确认后保存原EXE、权限、配置和状态备份。
替换不改服务账户、启动模式、UUID、证书、版本指针或队列。
新启动器与原身份健康确认失败时恢复原EXE。
文件替换后同步失败也恢复原EXE。
停止或恢复结果不确定时保留围栏、恢复日志和备份。

中断恢复要求先停止服务，再执行：

```sh
artifactory-emissary launcher-rollback --config /path/to/emissary.json \
  --installed-binary /path/to/fixed/artifactory-emissary \
  --backup /path/to/launcher-backup-UUID
```

备份在心跳确认后继续保留。
管理员分别验收遥测、构建及一次显式OTA后再清理备份。
本地事务测试不替代Windows x64、macOS arm64、Linux arm64原生服务验收。

### 从六平台启动器迁移到七平台

只支持六平台清单的固定启动器会在下载前拒绝七平台清单，并报告 `incompatible release manifest`。运行程序版本与固定启动器版本可在节点详情分别查看。

1. 从目标签名发行获取该节点平台的二进制、原始清单和签名。用已有发行公钥验证清单签名，再核对候选文件大小与 SHA-256。
2. 通过固定启动器维护入口运行已校验的候选程序。它使用既有公钥验证七平台清单。维护按原服务定义启动旧运行程序，并等待同一节点身份重新上线。
3. 在节点详情确认启动器版本已更新。若节点池已自动暂停，进入工作空间「配置 → Emissary → 节点池升级策略」恢复该节点池，再对验证节点发起一次 OTA。运行程序报告目标版本且升级成功后，再处理其余节点。

## 管理接口

均位于 `/api/v1`。查询要求会话 viewer，写入要求管理员会话、`x-artifactory-csrf: 1` 和与 `ARTIFACTORY_PUBLIC_URL` 一致的 Origin。项目 Token 无权访问管理接口。目标、策略、导入、重试、取消和终态均有审计。

| 方法与路径 | 请求 / 行为 |
| --- | --- |
| `GET /emissary-releases` | 已导入版本目录 |
| `GET /emissary-version` | Emissary 目标版本（沿用 `product_version` 字段）、唯一匹配发行及 ready / missing / ambiguous 状态 |
| `POST /emissary-releases` | `{"tag":"emissary-v0.2.0"}` |
| `POST /nodes/{id}/emissary-update` | `{"product_version":"0.2.0","release_id":"当前发行 UUID"}` 以 `product_version` 确认 Emissary 目标后发起升级；返回 `{"id":"更新 UUID"}`，重复请求返回原执行 ID |
| `PATCH /nodes/{id}/emissary-update` | 兼容历史目标配置，不创建更新；UUID 只接受唯一同版本发行 |
| `PATCH /pools/{id}/emissary-update` | `{"release_id":null,"concurrency":1,"paused":false}`；修改并发与暂停，不发起升级 |
| `GET /emissary-updates` | 最近 500 条执行记录 |
| `POST /emissary-updates/{id}/retry` | 管理员重试终态失败 / 回滚 / 取消记录，复验节点与池准入，生成新执行 ID |
| `POST /emissary-updates/{id}/cancel` | 取消尚未进入激活的执行 |

节点页显示节点当前版本、Emissary 目标版本、启动器和升级状态。
设置页提供签名发行导入、池并发 / 暂停策略与历史操作。
界面区分同版本、等待发行、版本歧义和缺少 OTA 支持。
有可用升级时等待管理员操作，不执行自动升级。
目标不再提供任意历史版本下拉。
未初始化 OTA 的 Emissary 显示“需要安装 OTA 支持”。

## 验证边界

设备终端 Worker 计入 OTA 排空条件。实际 downloading、draining、activating 阶段拒绝新终端并取消已有终端；取消、下载失败与回退后允许显式创建新终端。终端关闭与真实进程回收完成后才计为零；已关闭会话不恢复。见[设备终端](terminals.md)。

`cargo test -p artifactory-emissary --all-targets` 覆盖签名、下载中断、generation、排空和真实子进程经 mTLS 确认的升级 / 回滚。PostgreSQL 测试覆盖节点锁竞争、池限流 / 暂停、权限、过期会话、吊销和证书期限。CI 覆盖 Darwin、Windows、Linux 的 arm64 / amd64 原生服务，以及 Android ARM64 交叉构建。

原生服务门禁在隔离账户中执行启动器维护、签名runtime OTA及两种回退。
它比较节点身份、证书、有效待确认队列、OTA指向、服务账户和权限。
runtime OTA区分不同资产下载与相同资产重新激活，均不冒充跨版本验收。
夹具没有启用Telemetry接收端，队列保留不代表维护后业务入库。
`emissary-release.yml` 把最终发行二进制传入此门禁，成功后才上传发行资产。
`ARTIFACTORY_NATIVE_BINARY` 指定同平台候选，要求其摘要不同于已安装测试二进制。
`ARTIFACTORY_NATIVE_EVIDENCE_DIR` 保存脱敏阶段JSON。
失败阶段保留`passed=false`，中断不补写成功阶段。
门禁会创建账户和替换服务，只能显式启用于一次性runner或专用测试宿主。
三平台操作步骤与阶段读回见[原生服务演进验收](emissary-native-acceptance.md)。
普通本地测试不执行此门禁；工作流定义不代表实际运行通过。

测试 loopback peer 不替代真实控制平面、对象存储或原生服务安装验收；历史 Go Mac mini 记录不作为 Rust Emissary 的运行证据。各 OS 服务、Xcode / SDK 和正式发行签名需分别验收。
