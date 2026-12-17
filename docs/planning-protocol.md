<!--
[INPUT]: 固定源码身份、设备 ACP 策略、Worker 报告和规划协调器事务。
[OUTPUT]: 定义跨构建经验、提问选项、规划补充与预览、准备、预算、设备 ACP 委派、预检证据和制品核验边界。
[POS]: 控制平面内嵌的规划协调器协议入口。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->
# 规划协调器与临时源码协议 v2

控制平面只保存固定源码清单。每个源码任务、规划 Pod、镜像 Pod 和原生执行任务直接访问 Git 上游。任务目录不作为后续任务的输入。平台持久化完成的 AI 对话、模型预算、计划、构建日志和制品。

## 跨构建经验

初次规划时，Control 按本次目标顺序检索历史。每个目标各取最近一次成功执行，最多 32 个目标。历史构建必须在本次创建前结束。工作空间、项目、仓库、Git 引用与完整目标要求必须一致。其他目标的构建次数不影响匹配。

计划、当前执行和源码清单必须一致。原生目标要求最新成功尝试已有制品。镜像目标要求最新构建执行成功且已有镜像。经验描述执行结果，正式发布仍单独核验。

`build_experience` 提供历史构建号、目标、提交是否一致、修订次数和失败分类。原生步骤只取前 12 步中成功执行且命中工具白名单的阶段与工具名。历史命令、参数、日志、凭据和对话不进入摘要。Pi 重新检查当前源码、授权和节点能力。无匹配或查询失败时省略经验。

## 状态归属

| 数据 | 写入方 | 存储 |
| --- | --- | --- |
| Build、源码任务、固定源码清单、计划接纳、设备执行、制品 | control-plane | 业务 PostgreSQL |
| 运行队列、有效 Pod、累计调用、原 deadline、持久提案 | Control 内的规划协调器 | 规划协调器 PostgreSQL |
| 按 run/generation 排序的完成对话、系统提示、工具调用与结果 | Control 内的规划协调器 | 规划协调器 PostgreSQL |
| Git checkout、Git/LFS 下载目录、认证 HOME | source-preparer / 原生执行进程 | 单任务临时目录 |
| PlanningPool、PlanningRun、SourceTask、ImageBuild | Operator | Kubernetes API |

业务数据库和规划协调器数据库分别初始化。规划协调器使用独立连接池，通过业务 API 获取控制平面的授权与数据。源码清单只保存仓库地址、commit、冻结 tag 对象、LFS OID 与大小。凭据通过凭据引用传入；密钥不进入 URL、CRD 和审计消息。制品和内建 OCI 仓库继续使用独立对象存储。

## 源码任务

构建先进入 `resolving`。控制平面在 `source_tasks` 创建 `resolve` 任务。Operator 直接创建使用 `emptyDir` 的临时 Pod。source-preparer 通过投射令牌和实际 Pod 身份领取仓库地址及短期凭据。Control 核对 Pod→SourceTask 的完整 owner 身份与执行台账，不通过标签授权。

首次解析引用后，任务向控制平面提交 commit 对应的 `pinned_ref_oid`。annotated tag 使用同次上游引用广告中的剥离 commit。轻量 `resolve` 只固定根提交，不 fetch、checkout、解析子模块或下载 LFS。成功事务保存 commit、创建唯一 initial 规划运行，Build 保持 `resolving`。重复提交只返回已提交结果，不再发放凭据。

规划 Pod 的 init 在最终 `/workspace/source` 目录检出根仓库和嵌套子模块。每个仓库保留完整历史，并通过 `/v1/prepare/pin` 首次冻结祖先 tag 对象。init 校正本地 tag 集合后下载并验证 LFS，生成排序后的 `SourceManifest`。清单摘要为 `sha256(serde_json::to_vec(repositories))`。源码目录不在不同 Pod 之间复用。

Git 和 LFS 拉取按空闲时间计时。可观察到下载进度时重置 120 秒空闲窗口。连续无进展达到时限时终止传输并回收 Git 进程树。对象拉取仍受所在任务的期限约束。

init 通过 `/v1/prepare/commit` 提交唯一清单候选。Coordinator 同事务保存候选与 `source_ready` outbox。Control 在同一业务事务保存不可变清单、绑定 Build、切换为 `planning` 并保存回执。Coordinator 收到匹配 ID 和 digest 的接受回执后标记绑定。init 对相同清单重试确认，不重新下载源码。候选与冻结 tags 跨 generation 保留。

绑定完成后，init 验证工作树并调用 `/v1/prepare/ready`。该证据绑定完整 run、generation、Pod UID、Pod 名和 namespace。Worker acquire 同时要求清单已绑定和当前 Pod 本地就绪。新 generation 重新检出同一清单并重新登记就绪；旧 Pod 的证据不能授权新 Pod。首次 acquire 才启动模型 deadline。resolve 总期限为 900 秒；每代 provisioning 最多 900 秒，最多三代。

`/v1/prepare/progress` 保存有序、可重放的阶段记录，`/v1/prepare/fail` 只接受固定诊断枚举。准备阶段包含 fetch、submodules、LFS、verify、manifest 和 ready。阶段不逐文件上报，每个运行最多保存 256 条。Control 从持久事件展示过程，协议 2 不通过 commit、清单或规划记录的存在推断本地就绪。Agent 标签的操作记录保留审计详情。

引用选择使用独立 `refs` 任务。接口只等待引用元数据，不创建 Build，也不保留 Git checkout。任务结束后删除 Pod 和临时卷。

## Kubernetes 规划

PlanningRun 的七个规格字段保持不可变。CEL 逐字段比较身份。可空的清单 ID 与摘要先比较存在性，再比较值。Kubernetes 1.28 将 null 视为字段缺失；禁止对含空值的整个 spec 使用对象相等，否则元数据与 finalizer 更新也会被拒绝。

1. 规划协调器根据 pool/project 容量准入运行，返回 `run_id`、`generation`、`source_required` 与可选源码身份。
2. Planning Operator 先持久化执行意图，再直接创建 Pod，登记实际 Pod UID、Pod 名和 namespace。
3. source-preparer init container 调用规划协调器 `/v1/prepare`，在同一 `emptyDir` 完成源码发现、清单绑定和本地就绪。认证材料仅位于 init 可见的内存卷。
4. 主 Worker 只读挂载源码和清单元数据。Worker acquire 成功后启动模型 deadline。
5. Pi 通过本地只读工具读取源码。节点能力和失败日志经规划协调器访问控制平面。所有模型请求经过规划协调器预算代理。
6. 任务终态后 Operator 删除 Pod，确认停止并保存证据后移除 finalizer。Pod 丢失时，Operator 报告完整旧执行身份，由规划协调器撤权并决定新 generation。

placement 运行只读节点元数据，不准备源码。源码准备不 acquire 模型租约，不启动模型 deadline。执行登记尚未完成时 `/v1/prepare` 返回 409，preparer 有界重试。Kubernetes API 的 404、409、429、5xx 和网络故障返回 503。无效投射令牌和错误执行身份返回 403。

Worker 在系统提示中声明当前任务的调用上限和时限。每轮工具返回后，Worker 提示剩余调用次数和秒数。剩余三次调用时，提示使用已有证据提交计划或提出必要澄清，并保留校验修正机会。placement 只提示节点查询和分配提交。提示不增加模型预算，不替代协调器的原子预算校验。

`read_file` 支持从零起的行 `offset` 和正数行 `limit`，范围读取默认 200 行。`search_source` 支持文件或目录 `path`，每页最多读取 16 MiB 并返回 200 条匹配。截断页返回不透明的 `next_offset`；后续按同一 `query/path` 传入 `offset` 续读。截断页零命中不能证明文本不存在。文件读取仍拒绝大于 128 KiB 的文件、符号链接、二进制和目录穿越。

preparer 配置：

```text
ARTIFACTORY_SOURCE_PREPARE_URL=<planning-url>/v1/prepare
ARTIFACTORY_SOURCE_IDENTITY={"run_id":"...","generation":1}
ARTIFACTORY_SOURCE_ROOT=/workspace/source
ARTIFACTORY_SOURCE_AUTH_ROOT=/run/source-auth
ARTIFACTORY_SOURCE_METADATA=/workspace/source-manifest.json
ARTIFACTORY_POD_TOKEN=<projected token path>
POD_UID / POD_NAME / POD_NAMESPACE
ARTIFACTORY_SERVICE_CA=<optional CA path>
```

`POST /v1/prepare` 输入为 `identity`、`pod` 和 `bootstrap_token`。规划协调器对 audience `artifactory-planning` 执行 TokenReview，核对 SA `artifactory-planning-worker` 以及完整 Pod 身份，再向控制平面 `/internal/planning/source-material` 请求材料。控制平面和规划协调器在材料读取后再次核验 generation、Pod 和准备状态。等待期间发生取消或执行替换时，旧 Pod 无法领取材料。材料返回 `PrepareResponse`；主 Worker 不接触上游凭据。

## 规划协调器接口

Control 在 `/internal/planning` 挂载以下 HTTP 路由。Operator、Worker 与 init container 的基址为 `https://artifactory-gateway-internal:8445/internal/planning`。

`planning-coordinator` 是 Control 内嵌库，不创建独立 Deployment。配置 `ARTIFACTORY_PLANNING_URL` 启用协调器；该值是上述网关基址，`ARTIFACTORY_PLANNING_DATABASE_URL` 指向独立规划数据库。Control、Operator 共享 `ARTIFACTORY_SERVICE_TOKEN`，Control 另使用 `ARTIFACTORY_SERVICE_KEY` 密封规划凭据，并通过 `ARTIFACTORY_CONTROL_URL` 访问业务接口。

| 身份 | 当前名称 |
| --- | --- |
| Kubernetes API | `planning.artifactory.dev/v1alpha1` |
| CRD kind | `PlanningPool`、`PlanningRun`、`SourceTask` |
| 规划 ServiceAccount | `artifactory-planning-worker` |
| 投射令牌 audience | `artifactory-planning` |
| Operator Lease | `artifactory-planning-operator` |
| 池字段 | `PlanningPool.spec.coordinatorUrl` |

Control 的 `/internal/planning/event`、`/internal/planning/tool` 和 `/internal/planning/source-material` 是业务授权桥；下表的 `/v1/*` 属于协调器。两者共享内部网关入口，分别验证服务身份、任务租约或投射令牌。

| 路径 | 身份 | 作用 |
| --- | --- | --- |
| `/v1/intent` | 控制平面服务身份 | 不可变意图或高版本取消 tombstone |
| `/v1/queue` | Operator 服务身份 | 原子准入并返回有效运行 descriptor |
| `/v1/get`、`/v1/register` | Operator 服务身份 | 读取运行和登记 Pod |
| `/v1/execution-failed` | Operator 服务身份 | 以完整执行身份提交 init、Worker 或 Pod 终止 |
| `/v1/execution-lost` | Operator 服务身份 | 以完整执行身份撤销丢失 Pod，或结束被删除的 CR |
| `/v1/prepare` | Kubernetes 投射令牌 | 给 init 提供固定源码材料 |
| `/v1/acquire` | Kubernetes 投射令牌 | 获取 run grant 并启动首次模型 deadline |
| `/v1/heartbeat`、`/v1/report` | run grant | 续租、累计 usage、生成中正文、完成消息审计和安全终态错误 |
| `/model/{run}/{generation}/{uid}/v1/...` | run grant | 原子预留预算并代理模型 SSE |
| `/v1/tool`、`/v1/proposal` | run grant | 转发查询、诊断与预检，保存提案并读取原回执 |
| `/v1/conversations` | 服务身份及 run/workspace/project | 列出 generation 会话摘要 |
| `/v1/conversation/messages` | 服务身份及 run/workspace/project/generation | 按 sequence 增量分页读取消息 |

Operator 使用服务令牌读取和登记执行。内部网关使用 TLS，客户端仅在显式开发模式下接受明文 HTTP。共享客户端禁止重定向。源码清单上限为 4 MiB；服务 JSON 请求和响应上限为 8 MiB。完成消息超过单事件大小时按 Unicode 安全分片，并使用稳定事件 UUID 顺序持久化。

故障回报包含 `execution` 和固定枚举 `reason`。
`execution` 必须匹配 run、generation、Pod UID、Pod 名与 namespace。
`reason` 仅包含源码退出码、Worker 退出码或 Pod 失败类别。
容器日志和 Kubernetes message 不进入该回报。
规划协调器在同一事务中清除 grant 并结束会话。Worker 已领取租约但无法确认结果时，以退出码 `75` 回报中断。规划协调器在原预算和截止时间内排队下一 generation。其他故障或预算耗尽进入失败终态并写入 outbox。
控制平面消费 outbox 后结束业务构建。
重复回报不重复写入事件，旧身份被拒绝。
已提交提案继续由原回执决定结果，Pod 退出不能覆盖已接受结果。

Worker 通过 `/v1/report` 的 `kind=failed` 和 `payload.error` 提交终态原因。Worker 先将认证失败、调用预算和规划截止时间转换为安全分类。规划协调器保留该原因，替换模型密钥、运行租约及其 JSON 转义值，将控制字符转换为空格，再按 UTF-8 边界限制为 2000 字节。空白或非字符串错误使用 `Pi planning failed`。清理后的错误与失败状态在同一事务写入 outbox，控制平面将其保存为构建和规划运行的错误，构建页面显示该原因。

Worker 失败报告必须通过当前租约、generation 和事件顺序校验。取消、已有终态和待接受提案不能被失败报告覆盖。已提交提案仍由其持久回执决定结果。

每个提案和失败 outbox 事件携带协调器保存的 `generation`、累计 `calls` 和 `usage` 快照。模型代理在发送请求前原子预留次数。供应商返回 4xx 或结果未知时，该次数仍被消耗。控制平面将累计统计投影到规划运行，供 `/api/v1/builds/{id}/plans` 和构建页面读取。待澄清、成功、失败和被拒绝提案都保留已消耗的调用统计。

统计仅更新活动运行。控制平面拒绝低于已接收 generation 的事件，累计次数和有效数字用量不能回退。重复回执不累加次数，取消和已有终态不接收新的统计。提案验证失败不回滚已保存的调用统计。

提案前的实时统计由受权 `/v1/get` 查询补齐。该查询返回协调器保存的 `usage`。公开 plans 接口只为最新 queued 或 leased 业务运行附加白名单 runtime。该摘要含 status、generation、calls、数值 usage 和本代源码准备证据。租约、grant、intent、凭据与源码清单不进入公开投影。业务已确认字段不被覆盖。两秒内无法读取有效摘要时，接口附加 `runtime_unavailable: true`，并保留业务查询的成功结果。取消、终态和 needs_input 运行不读取实时摘要。

丢失回报包含 `run_id`、`generation`、`execution` 和 `reason`。`reason=pod_missing` 用于 Pod 消失或开始删除，要求完整执行身份与规划协调器登记完全一致；事务撤销 grant，结束旧会话，并在预算允许时重新排队到下一 generation。重试最多三个 generation，累计调用与原 deadline 不重置。`reason=resource_deleted` 结束被删除 CR 对应的活动任务；仅规划协调器尚未登记执行时允许 execution 为空。已有终态和持久提案不被覆盖。成功恢复后，重复旧 generation 回报被 fencing 拒绝；Operator 重新读取当前运行状态。旧 Pod 必须停止并完成清理后，Operator 才创建新 generation 的 Pod。未知旧 Pod 的停止证据仍由 Operator 保存，不能据此释放实际执行容量。

## 对话与故障恢复

原生失败修订含可诊断 attempt 时，Pi 可调用 `diagnose_native_build`。
Worker 从固定 checkout 读取最多四段源码，每段最多 40 行。
Worker 将源码摘要与片段加入 `acp_start_diagnostic`。
开始请求丢失响应时，Worker 重试同一请求 ID。

Worker 通过 `acp_get_diagnostic` 轮询任务 ID。
两个调用均经过 `/v1/tool`。
规划协调器验证当前代次、Pod UID、令牌和时限。
开始诊断还要求源码摘要匹配，并至少保留一次模型调用。
控制平面接收服务认证的诊断授权，并复核运行、设备权限和设备 ACP 开关。

诊断最多等待 90 秒，为计划提交保留 15 秒。
节点不可用时，Pi 继续读取构建日志和固定源码。
诊断结果提供建议与证据 ID。
Pi 通过 `submit_plan` 提交修订，现有校验决定是否接纳。
Pi 可用提案的 `diagnostic_evidence` 记录采纳的任务 ID 与证据 ID。
控制平面验证构建、源码、规划运行、代次和诊断结果中的证据 ID。
接纳计划时，同一事务保存该引用。

完成的 system、user、assistant、tool 调用和 tool result 消息按 generation 保存。凭据精确值脱敏，代码片段保留。消息不写入可恢复执行状态。浏览器经项目读取权限校验后访问：

```text
GET /api/v1/builds/{build}/planning/conversations
GET /api/v1/builds/{build}/planning/conversations/{run}/{generation}/messages?after=0&limit=50
```

会话摘要包含 Pod、模型、源码摘要、开始和结束时间及状态。消息分页按条数和 1 MiB 响应预算截断。AI 审计按时间合并同一构建的消息，按需分页读取并增量轮询活动会话。

### 生成中正文

主体规划的 Worker 只合并 `text_delta`，忽略思考块和工具参数。
每次预览最多 16 KiB，间隔至少 350 毫秒，同时最多一个请求。
上报前遮盖任务密钥，暂存与密钥前缀重合的尾段。
预览使用 `kind=preview`，携带正文 `text` 和前序消息 ID `after_event`。
预览丢失时继续推理。完成消息沿用原确认与重试流程。

规划库迁移 `2026121401` 创建独立的 UNLOGGED 表。
每代只保留一份预览。协调器核对租约、前序事件和递增序号。
正式记录、终态和取消在同一事务中清除预览。
预览不消耗消息序号，不参与审计、提案和任务恢复。
跨副本读取使用同一规划库。数据库异常重启后允许丢弃预览。

只有主体规划仍活动时，控制平面才转发 `preview=true`。
末页游标匹配、租约有效、预览未满 10 秒且响应预算充足时，
返回 `preview` 对象。其 `revision` 用于同轮更新，`text` 是累积正文。
预览缺失时仅显示已确认消息。旧客户端继续使用原分页响应。

### 运行中断与恢复

Pod 丢失后旧会话标记 `interrupted`。新 generation 重新读取同一固定源码并开启新会话，不重放历史对话。累计调用预算和原 deadline 保留。旧 Pod grant 因 generation fencing 失效。未知模型响应仍消费已预留次数。持久提案和回执独立恢复，防止确认丢失引起重复推理或重复接纳。

审计仅承诺已被 Worker 完成并成功提交的消息。进程在消息完成前被杀时，未完成流式片段不作为完成消息补造。提案提交与最终结果由规划协调器事务写入审计，终态后无需 Worker 补写才能还原结果。

## 提问和回答

缺少必要输入时，Worker 用 `request_input` 提交一个 `question`。
有明确依据时，模型可附带 `choices`。开放问题省略此字段。
候选答案不得要求用户提供密钥或更改固定源码、目标和策略。
Control 校验 2 至 4 个互不相同的单行答案。
去除两端空白后，每项须有 1 至 48 个 Unicode 码点。
校验失败时，Control 只保留问题和提问运行 ID。

Control 在草稿版本和构建锁内核对回答的 `run_id`。
新运行的上下文只追加原问题与已发送的回答。
候选答案留在原始提案中，未选项不作为用户要求。

## 主动补充要求

Worker 在启动时读取本轮输入。补充要求会创建新运行。
Control 锁定草稿版本和构建，按用户看到的运行 ID 取消旧轮次。
同一事务追加上下文、创建新运行并写入审计。
触发器按序投递取消与创建意图。旧轮次的迟到提案失效。
审计事件 `planning_supplemented` 只记录前后运行 ID。

新运行继承规划目的、模型配置和失败目标，沿用已固定的源码与目标。
模型调用次数和截止时间按新运行计算。旧运行的用量记录保留。
构建快照的 `planning_context.clarifications` 按顺序保存问答和补充要求。
补充条目包含 `kind=supplement`、正文 `answer` 和新运行 `run_id`。
Worker 从 `project_context.clarifications` 读取这些条目。
补充要求与源码、目标或平台策略冲突时，提示模型请求澄清。

## 原生工具链预检

初次规划的 `acp_preflight.targets` 列出允许预检的原生目标。Pi 通过节点 MCP 查询获授权设备。设备返回 `execution_path: "acp"` 且 `acp.preflight_ready: true` 时，Pi 可委派预检。设备返回 `execution_path: "mcp"` 时，Pi 使用既有设备查询工具。 [设备选路](node-placement.md#acp-能力注册)

两阶段源码准备固定根提交后即可声明预检目标。工单派发要求完整源码清单已绑定。

1. Pi 调用 `preflight_native_node`，提供 `node_id`、`target`、`objective` 和 `probes`。目标说明至多 2048 字节。探针使用有限操作目录中的 1 至 4 个不同 ID。
2. Worker 在 `acp_start_preflight` 中绑定固定源码摘要。协调器验证当前运行代次、Pod UID、租约、目标和预算。Control 复核设备 ACP 开关、设备平台、项目授权、会话和可用适配器。
3. Emissary 在 ACP 会话中注册经认证的本机 MCP 工具。节点 Agent 调用 `probe_tool`，Emissary 采集实测工具状态和版本。成功回执须覆盖工单指定的探针，并引用 `preflight-tools`。
4. 开始响应丢失时，Worker 用同一请求 ID 重试。收到工单 ID 后，通过 `acp_get_diagnostic` 轮询。等待最多 90 秒，并为 Pi 提交计划预留 15 秒。
5. Pi 采信预检结果时，在 `submit_plan` 的可选 `preflight_task_ids` 字段引用 1 至 4 个不同工单。Control 校验已成功工单、固定源码、目标、同一规划运行与代次，以及设备当前授权和 ACP 开关。接纳时在同一事务保存引用。

`succeeded` 表示预检工单完成。`preflight_observation` 返回探针测得的状态、时间和可取得的版本。Pi 用观测决定构建步骤。

## 源码试跑、排队恢复与制品验证

Pi 向已开启 ACP 的授权设备提交源码试跑、受管维护和制品实测。Control 按工单类型复核设备就绪、目标、已登记的操作和项目规则。 [设备选路](node-placement.md#acp-能力注册)

- `trial_native_source` 使用设备登记的配方 ID 和摘要。Emissary 通过 mTLS 获取固定源码并执行隔离试跑。修订试跑绑定原失败 attempt、候选计划和其中一个构建步骤。Pi 在 `submit_plan.source_trial_task_ids` 引用退出码为零的回执。修订须提交同一候选计划。
- `recover_native_node` 接受当前目标的节点和一项已登记动作。Control 接纳后最多执行 90 秒。Worker 将排队或执行状态返回 Pi，后续选机通过 `placement_task.maintenance_tasks` 读取本构建的回执。同一项目中，设备会话和动作一致的在途请求可合并执行。各请求的可见性按所属构建复核。正式构建按冻结的资源门槛重新准入。
- 使用 `native-smoke-v1` 时，Pi 通过 `verify_native_artifact` 委派当前候选制品。Emissary 通过 mTLS 取得短期下载票据，核对大小和 SHA-256 后执行登记配方。Pi 在 `submit_artifact_verification` 提供 `artifact_id` 和通过的 `task_id`。Control 复核规划代次、设备授权和退出码。新建和重试的 `identity-v1` 由 Control 直接核验。此类任务不生成规划消息，不占模型预算，也不进入 AI 对话。升级前已创建的 Pi 任务可继续提交 `artifact_id`。 [发布核验](release-delivery.md#正式发布)

## 初始化与清理

业务数据库初始化基线为 `2026112101`，规划数据库基线为 `2026111901`。两库分别初始化。源码准备 v2 在两库追加 `2026112501`，升级前关闭新任务准入、排空既有任务并备份两库。迁移后先验证新协议，再恢复接单；不能直接回滚旧镜像。已识别业务基线应用追加迁移 `2026112201`，历史镜像失败分类保持空值。未知旧迁移身份被拒绝，不自动重置。Telemetry 只读授权连接同样验证完整业务迁移集合。

两库各追加 `2026121101` 统一工作空间命名。规划库保留项目绑定和运行归属，历史规划上下文在解密读取时转换字段。 [工作空间命名切换](helm.md#工作空间命名切换)

不提供旧 API 路由、CRD group/kind、环境变量或 Helm values 别名。新 Operator 不接管旧 CR 或旧 Pod，旧 Lease 与新 Lease 不构成共同选主。新旧实例必须使用各自的数据库、资源名称和命名空间，不能将旧任务或旧授权接入新实例。

程序和安装脚本不删除旧 Deployment、CRD、Pod、PVC、数据库、对象或密钥。管理员另行备份并退役旧实例；先停止新任务，排空或取消在途任务，确认进程停止和上传票据失效，再按旧实例的资源清单操作。保留旧对象不等于迁入新业务列表，设备须向新实例重新注册。
