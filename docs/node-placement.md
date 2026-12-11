<!--
[INPUT]: 设备 ACP 开关、节点启动快照、心跳诊断和模型授权。
[OUTPUT]: 定义节点身份与虚拟化摘要、网络诊断、ACP 选路和选机围栏。
[POS]: 节点协议与 AI 选机之间的授权契约。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->
# 节点元数据、MCP 与 AI 选机

Emissary 在进程启动时探测一次静态信息，控制平面持久化快照；动态资源继续进入独立 Telemetry 数据库。规划 Worker 通过 MCP 查询授权设备、排列候选，控制平面在分配时复查并执行。传输复用已有 mTLS gRPC 或规划协调器通道，无新增公开端口或消息中间件。

## 启动快照

每个运行进程生成独立 `startup_id`，一次性采集系统、硬件、工具版本和加速器。首个认证 hello 携带快照；断线重连复用同一快照，不重新探测。控制平面持久化后发送 `metadata_ack`，ACK 丢失时节点在心跳周期重试。相同启动只能提交同一内容，新启动完整替换，已删除字段随之消失。持久化的启动历史拒绝退役进程重新夺取连接；旧 session 也不能提交元数据或修改当前能力。

`nodes.metadata` 为 JSONB 键值对象，配套保存 `startup_id`、`metadata_digest` 和服务端 `metadata_received_at`。摘要覆盖 metadata 和 capabilities，调度使用摘要检查 AI 决策依据是否变化。

| 命名空间 | 内容 |
| --- | --- |
| `system.*` | 主机名、OS、架构、内核、系统启动时间、容器与虚拟化信息 |
| `hardware.*` | 系统报告的型号与厂商、CPU、内存、有效资源上限、加速器 |
| `tools.*` | 工具是否可用及版本 |
| `emissary.*` | Emissary 版本及采集器支持情况 |
| `custom.*` | 节点配置的自定义值 |

节点 JSON 配置可增加 `"metadata": {"site": "lab", "rack": "A3"}`，上报为 `custom.site`、`custom.rack`；即使配置键使用 `system.os`，它也只会生成 `custom.system.os`。管理员 labels、签名授权和 slots 独立管理，不接受元数据覆盖。

整个编码后的启动快照最多 64 KiB。自动探测不收集环境变量值、凭证或全主机进程清单。启动Inventory复用同一静态快照，独立持久至观察ID和摘要确认。管理员的`refresh_inventory`新增观察revision；它不改`nodes.metadata`、capabilities、metadata_digest和已固定计划。调度仍使用启动快照；采纳刷新能力需要独立设计。普通心跳保留任务、在线、OTA 和少量运行指标。

`system.hostname` 复用启动时的系统主机名。`hardware.device_model` 和 `hardware.device_vendor` 使用系统产品信息；缺失时省略，不推测营销型号，不采集序列号。控制台列表投影这三个字段、已有 CPU 与物理内存，以及 `system.virtualization` 的非空字符串。项目范围沿用诊断信息的可见条件。

`identity.virtualization` 提供列表与详情标题的 `Virtualization` 标识，依据当前启动快照中的识别结果。悬停标识可查看上报的虚拟化环境。容器字段独立展示。

## 名称与网络诊断

注册默认使用系统主机名，探测失败回退 `emissary`。名称保存为独立别名。心跳、新启动和重连只更新观测信息，不覆盖名称。工作空间管理员通过名称专用接口修改别名，或选择当前主机名；节点 UUID、证书和调度关系保持不变。

每次心跳保留启动时缓存的 `diagnostics.hostname`。后台采集器定期更新 `diagnostics.network_interfaces`，包含 UTC `sampled_at`、`interfaces:[{name,addresses}]` 与 `truncated`。网络重连读取缓存，不在心跳发送路径同步探测硬件。

接口名与地址稳定排序并去重。地址过滤回环和未指定地址，保留私网、VPN 与 IPv6；不发送 MAC。最多16个接口、每接口8个地址，JSON最多8 KiB。超过128个 UTF-8 字节的接口名跳过。任一截断均设置 `truncated=true`。页面按接口展示最近采样，服务端连接地址不代表设备接口地址。

Windows 的地址来源使用 IP Helper 完整单播枚举。无 MAC 或零链路速率的 VPN 接口仍进入诊断；严格网络计数继续使用 sysinfo。hello 的完整信封预算为 96 KiB，容纳启动快照、网络诊断与运行状态；两份快照各自的 64 KiB 和 8 KiB 上限不变。

此扩展只使用启动元数据和心跳诊断。Telemetry Batch、Inventory、NetworkSample 及既有离线队列的原始字节与摘要保持不变。

## ACP 能力注册

Emissary 启动时检查发行内的 Pi 和本机配置的 ACP 适配器。握手成功的适配器写入 `emissary.acp`。目录最多 8 项，记录 ID、版本、协议版本和规范化 HTTPS 模型来源。设备重启时用新的启动快照替换目录。

首次 hello 可携带 `diagnostics.acp`。后续心跳在当前连接收到 `acp-diagnostics-v1` 确认后发送健康。模型认证与合成推理在后台复核。探测、诊断和预检共用设备的单个 ACP 执行槽。

已配置 `preflight_mcp` 的适配器，还须通过启动检查中的本机 MCP 工具调用。通过检查的适配器 ID 写入 `emissary.acp_preflight_adapters`。名单非空时，Emissary 声明 `acp-preflight-v1`。Control 与设备在当前连接确认该能力后，才传输预检工单。 [节点配置](operations.md#本机-acp-构建诊断)

Emissary 启动适配器前在设备数据目录的 `acp-sessions/` 下创建会话目录，确认进程树退出后删除。启动时发现遗留目录会关闭 ACP 调度。节点管理员在确认旧适配器及其后代退出后，清理遗留目录并重启 Emissary。

控制平面为健康写入当前设备会话、启动 ID 和服务端观测时间。观测超过 30 秒或会话被替换后失效。设备在线、证书有效且未排空时，就绪适配器的空闲槽可供调度。

`query_nodes` 和 `get_node` 返回授权设备的 `execution_path`。设备开启 ACP 委派并登记适配器后，值为 `acp`。其他设备返回 `mcp`，Pi 通过既有 MCP 工具读取该设备的能力与资源。新注册和升级前已注册的设备默认关闭。 [设备设置](workspaces.md#原生节点与节点池)

`acp.adapters` 提供适配器 ID、版本、协议版本、状态和可用性。设备上报实测预检名单时，每个适配器包含 `preflight_verified`。`acp.preflight_supported` 表示设备已登记预检能力。`acp.preflight_ready` 要求设备已启用 ACP、在线且未排空。至少一个通过预检检查的适配器须满足项目优先级和对应的模型访问规则，并在当前会话报告空闲槽。忙碌设备仍保留 `acp` 路径，Pi 可查询其他授权设备。派发时由 Control 复核。

内置 Pi 自动继承工作空间已启用的默认模型，Control 逐次复核模型配置版本及 HTTPS 地址。自定义适配器申报的所有来源仍须列入工作空间策略白名单。项目指定适配器优先级时，Control 按顺序检查列表中的适配器。列表为空时，Control 可选择任一符合条件的适配器。 [模型配置](operations.md#内置-pi)

## 资源与 MCP 查询

主机资源约每 30 秒采样，包含 `available_memory_bytes`、构建根目录的 `build_disk_available_bytes` 和 CPU 利用率。Linux 可用内存同时考虑 cgroup v1/v2 及祖先限制；缺失或无法读取的指标保持未知。

Telemetry 的兼容字段 `Batch.session_id` 对新版 Emissary 表示 `startup_id`。独立库的 `startup_resources` 按节点和启动保存最新样本，只有更新的采样时间才能替换同一启动的记录。调度与查询使用当前业务节点的启动 ID 批量读取；历史重放不能替换其他启动的资源。采样和服务端接收时间都必须在过去 90 秒以内，允许最多 30 秒的时钟超前。必需指标未知或资源过期时不满足分配条件。

规划 Worker 使用官方 `@modelcontextprotocol/sdk` 的 client/server、`initialize`、`tools/list`、`tools/call` 会话；内存 transport 不监听网络。工具调用复用当前规划任务绑定的认证通道，Worker 无数据库连接、SQL 或通用 Shell 能力。

| 工具 | 输入与结果 |
| --- | --- |
| `summarize_nodes` | 按能力分组，汇总在线数、任务槽、活动任务和可用槽；构建上下文仅放此类摘要 |
| `query_nodes` | 按 `os`、`arch`、metadata 键值包含关系、`tools` 和 `capabilities` 筛选；返回节点 ID、metadata 摘要、最新资源和新鲜度 |
| `get_node` | 以 `node_id` 按需读取完整 metadata 和最新状态 |

查询取当前项目节点池／签名权限与构建创建时冻结范围的交集。没有授权的节点不会返回详情。分页默认 50 台、最多 100 台，以 UUID 游标继续；整个响应最多 128 KiB，超出预算时返回 `truncated` 和 `next_cursor`。资源包含 `sampled_at`、`received_at`，外层包含 `queried_at` 和 `resources_fresh`；Telemetry 不可用时资源为未知。

控制台使用只读 `GET /api/v1/nodes/{id}/metadata` 展开设备详情。接口要求工作空间成员的登录 Session。节点列表仅返回摘要。

## 排序、分配与有限重选

新版 AI 的 `ExecutionPlan` 按 target 保存 `placements`，例如：

```json
{
  "placements": {
    "linux": {
      "candidates": [
        {
          "node_id": "00000000-0000-0000-0000-000000000001",
          "metadata_digest": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "reason": "原生 Linux 工具链满足构建要求且可用资源充足"
        }
      ],
      "resources": {
        "min_available_memory_bytes": 4294967296,
        "min_build_disk_available_bytes": 21474836480,
        "max_cpu_percent": 80
      }
    }
  }
}
```

每个目标需要 1–8 个不同的有序候选。分配前批量读取资源，然后在短事务中锁定构建、任务、项目权限和节点，复查节点池、平台、工具能力、签名范围、metadata 摘要、在线、排空、OTA、资源时效和剩余 slots。首选不合格则尝试下一个；没有合格候选时排队，不使用列表外设备。锁后重新检查任务槽，防止多副本超额分配。资源快照不构成内存／磁盘独占预留。

全部候选持续不可用 30 秒后可触发重选。每个构建最多 2 轮，启动间隔至少 60 秒；每轮最多 5 次模型调用、60 秒，模型配置更严的限制仍生效。轮次在调用模型前持久化，重启或多个副本不能重置预算。

重选上下文提供各目标当前候选、资源门槛与排队原因。Pi 在 `query_nodes` 或 `get_node` 传入本轮的 `placement_target`，读取获授权设备的 `placement_resources`。该结果按冻结门槛标记内存、构建卷剩余空间和 CPU 是否满足要求。过期样本和缺失指标保持未知。结果供候选排序使用，Control 在分配时复查当前状态。

重选只接受未分配目标的候选列表，原资源门槛、脚本、目标平台和签名范围保持不变。提交时校验任务版本，跳过已运行的目标，拒绝取消、过期租约或过期轮次的结果。预算用尽后继续排队，在构建详情展示原因。实际构建失败后的脚本修订仍沿用原有修订机制，与选机重选预算分开。

## 初始化与启用

1. 新安装由 Control 和内嵌规划协调器分别初始化业务基线 `2026112101` 与规划基线 `2026111901`，再应用追加迁移。已有实例沿用设备身份，排空任务后按切换顺序升级。 [工作空间命名切换](helm.md#工作空间命名切换)
2. 初始化独立 Telemetry 数据库。业务授权角色继续只读，无需新增写权限。
3. 部署 Planning Operator 与规划 Worker，并注册 Emissary，确认启动 metadata 和当前资源均已上报。
4. 最后设置 `ARTIFACTORY_AI_PLACEMENT=true`，Helm 对应 `controlPlane.aiPlacement: true`。

开关默认为关闭。新 AI 构建创建时固定 `planning_context.placement_version`；已有计划、旧版本 AI 构建和普通 recipe 继续使用原调度方式。更换 Worker 或开关不会改变在途构建的模式。关闭开关只影响之后创建的 AI 构建；已启用的构建仍需要支持选机的组件处理。

本次交付源码与隔离环境验收，不自动升级现有集群或本机常驻节点。数据库回归、MCP 探针、浏览器和三副本故障压测见 [验收记录](acceptance/nodes/2026-11-14.md)。
