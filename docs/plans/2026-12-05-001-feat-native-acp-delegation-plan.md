---
title: 原生节点 ACP 子 Agent 委派实施计划
type: feat
status: proposed
date: 2026-12-05
---

<!--
[INPUT]: 依赖 Pi 规划租约、原生节点诊断试点、节点工单与正式构建契约。
[OUTPUT]: 定义按设备启用状态选择 ACP 委派或 MCP 直调的规则、执行回执和分阶段验收。
[POS]: 本机 ACP 诊断之后的实施方案。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# 原生节点 ACP 子 Agent 委派实施计划

Pi Agent 负责构建规划、计划修订和后续决策。设备启用 ACP 时，Pi 可以把任务目标与验收条件委派给该设备上的子 Agent，由子 Agent 决定操作步骤。设备未启用 ACP 时，Planning Worker 将该设备已有且获授权的能力注册给 Pi，Pi 通过 MCP 选择并直接调用工具。Control 校验权限并调度，Emissary 在原生节点执行并回传证据。Pi 根据结果继续规划。

以 `origin/main` 的 `e1c0214` 为实现基线。当前 ACP 调用限定在原生构建失败修订，需要失败 attempt，只派发到原节点。现有节点工单支持固定探针和清单刷新。macOS 试点验证了诊断、修订和制品下载，使用合成 SDK 错误与确定性中央规划夹具。 [首版计划](2026-12-04-001-feat-emissary-acp-agents-plan.md)

## 产品要求

- **R1 规划归属**。所有子任务由 Pi 的有效规划运行发起。Pi 提交计划、候选节点或后续处置。子 Agent 的结论作为 Pi 的输入。正式构建、签名、制品登记和 Release 发布继续通过各自的服务入口。
- **R2 原生执行**。子 Agent 与要检查或操作的资源位于同一授权原生节点。适配器、系统与架构在调度时匹配。派发可以指定已绑定的节点，也可以在授权候选范围内选机。
- **R3 任务可组合**。用一套委派接口描述目标、资源引用、所需工具、预算和完成条件。新增用例复用公共任务生命周期，通过注册工具和结果验证规则扩展。
- **R4 结果可核验**。平台记录谁委派、哪个节点执行、调用了什么工具、发生了什么变化和如何验证。取消、撤权、多副本与断线后的动作结果可追溯。
- **R5 构建能继续**。Pi 可以从预检、排队恢复、失败修订和制品验证取得证据。设备不可用时返回结构化阻塞原因，Pi 可复用现有证据、换到获授权的候选或请求必要输入。
- **R6 按设备选择执行路径**。同一个 Pi 运行可以委派给已启用 ACP 的设备，也可以直调未启用 ACP 的设备能力。发现与派发均按目标设备核对状态、工具和当前授权。

## 委派与执行

下图描述设备启用 ACP 时的任务交接。

```mermaid
sequenceDiagram
    participant P as Pi Agent
    participant C as Planning Coordinator
    participant S as Control
    participant E as 原生节点 Emissary
    participant A as ACP 子 Agent
    P->>C: 通过 Planning Worker 的 MCP 工具发起委派
    C->>S: 转交有效规划租约
    S-->>P: 经 Coordinator 返回工单 ID
    S->>E: 经设备 mTLS 派发工单与短租约
    E->>A: 启动 ACP 会话并提供本机 MCP 工具
    A->>E: 通过本机 MCP 请求执行动作和复验
    E-->>S: 上传工具回执、验证证据和清理状态
    P->>C: 查询工单结果
    C->>S: 按当前规划授权读取
    S-->>P: 经 Coordinator 返回已核验结果
    P->>C: 继续规划或提交正式提案
```

### 设备执行路径与 MCP 兼容

Pi 共用 Planning Worker 内的 `artifactory-nodes` MCP 会话。在工具发现时，Worker 按规划阶段和授权设备提供工具。Pi 可通过节点查询读取每台设备的 ACP 启用状态、可用性及该设备支持的工具。直调工具沿用现有工具名和输入契约。需要指定设备的工具按节点 ID 和当前授权核对适用范围，同类设备共用工具定义。

| 目标设备 | Pi 调用的入口 | 步骤由谁决定 |
| --- | --- | --- |
| ACP 已启用、就绪且覆盖任务所需能力 | Pi 通过 MCP 提交任务目标和验收条件。Control 经设备 mTLS 派发，Emissary 启动设备上的 ACP 子 Agent。 | 子 Agent 组合本机获授权的工具，回传动作与复验证据。 |
| ACP 未启用，或旧节点未登记 ACP 能力 | Planning Worker 将该设备已有且获授权的能力作为 MCP 工具提供给 Pi。Pi 通过现有 `/v1/tool` 调用，读取平台观测或执行相应的确定性操作。 | Pi 选择并组合工具，再按原有规划接口提交结果。 |

两条路径都经过 Planning Coordinator 的规划租约与 Control 的权限校验。ACP 配置开启与当前就绪分别记录。适配器忙碌、离线、认证失败或缺少任务工具时，Control 返回具体原因。Pi 根据任务约束等待、选择其他授权设备或继续用已有证据规划。

| Pi 使用的工具 | 行为与兼容规则 |
| --- | --- |
| `summarize_nodes`、`query_nodes`、`get_node` | 两条路径共用的发现工具。继续返回授权节点与资源观测，按版本扩展每台设备的执行路径和能力信息。 |
| `diagnose_native_build` | 现有 ACP 诊断的兼容入口。沿用参数、结果与 `submit_plan.diagnostic_evidence`。仅在原节点已启用 ACP、支持旧诊断协议且符合失败修订条件时提供。 |
| 创建和查询原生委派 | 在同一 MCP 会话注册。创建返回工单 ID，查询返回状态和核验过的结果。Control 在派发前复核候选节点的当前启用状态、协议和权限。 |

当前节点 MCP 提供节点查询，以及符合条件时的 ACP 失败诊断。缓存回收、依赖准备和制品验证如需在未启用 ACP 的设备上直调，须先有对应的确定性工具与授权。工具缺失时向 Pi 返回能力缺口。

升级期间，已接纳的工单按原工单身份查询并完成或取消。新旧 ACP 协议共用节点槽位。Control 明确回复原节点仅支持旧 ACP 诊断，且任务符合诊断条件时，可以使用旧诊断入口。创建响应丢失或结果未知时，先沿原请求 ID 核对结果。设备关闭 ACP 后，Control 停止该设备的新委派并按撤权规则处理在途会话。Pi 可使用该设备仍获授权的 MCP 能力继续规划。 [节点 MCP](../node-placement.md) [现有诊断契约](../planning-protocol.md)

### 任务和权限

| 内容 | 提交与校验 |
| --- | --- |
| 目标和完成条件 | Pi 给出目标说明、需要的工具与预期证据。控制平面检查结构、长度和当前阶段允许的工具。完成条件可引用编译退出码、工具版本、同卷剩余空间或启动结果。 |
| 资源范围 | 服务端从规划运行解析租户、项目、构建、目标与当前代次。按场景绑定固定源码清单、失败 attempt、候选计划版本或制品 ID 与摘要。节点上的资源路径由 Emissary 解析。 |
| 节点和适配器 | 取构建固定授权与当前授权的交集。校验系统、架构、协议、工具、模型来源、节点会话、并发槽位与任务截止时间。修订场景可按原节点定位，其他场景从授权候选选机。 |
| 执行权限 | 节点管理员声明可用工具和受管资源。工作空间策略、项目策略及工单授权共同决定本次工具范围。项目级权限覆盖任务目录，宿主共享状态的写权限按设备或节点池维护授权判断。 |
| 结果 | 工单返回成功、部分完成、阻塞或失败，以及工具回执与证据引用。平台核对节点身份、绑定资源和回执。ACP 会话结束和完成条件满足各有证据。 |

固定规范、源码和制品经现有授权路径取得。ACP 输入按项目允许的数据范围和模型来源裁剪。所有写操作通过 Emissary 的工具执行入口核对工单与租约。子 Agent 可以组合获准动作，在任务工作目录内运行已授权的构建或验证步骤。签名材料及发布凭据由正式执行链路下发。

### 工单与动作的状态

- **工单**有排队、执行与终态。终态记录完成、阻塞、不可用、超时、取消或结果待确认。清理状态单独记录。进程树和任务目录回收确认后释放 ACP 槽。清理回执可迟到，过期的业务结果失去计划采信资格。
- **一次请求**由规划运行、代次、执行身份和请求 ID 标识。相同请求及摘要返回已有工单，异输入冲突。一个规划运行可以有多次有预算的委派。同一设备的诊断与新委派共用实际 ACP 容量。
- **实际动作**由持久化请求身份、目标资源、规范化输入和节点签收顺序标识。写动作执行前记账，执行后记录状态和复验事实。断线或重启后先核对已确认回执及当前资源状态。可重复操作按既有请求身份继续，结果待确认的非幂等操作等待核验。控制平面为写动作签发限定节点、资源、参数及期限的服务授权。操作者关闭委派或撤回节点授权时，控制平面停止签发并撤销在途授权，设备按动作约定安全结束或回收。
- **跨运行复用**通过当前 Pi 运行重新读取已持久化且仍适用的验证证据。原规划代次的在途授权随父运行结束。已发生的宿主变更进入节点审计，后续调度使用重新采集的证据。

## 首批覆盖场景

| 阶段 | Pi 委派的目标 | 节点工具返回的证据 | Pi 和平台的后续动作 |
| --- | --- | --- | --- |
| 首次规划 | 验证候选平台上的构建方式 | SDK 探测、配置检查、固定源码的最小构建结果 | Pi 用实测参数提交正式计划。探测结论绑定环境指纹，换机后重新校验适用性。 |
| 排队恢复 | 恢复目标节点可调度条件 | 依赖就绪、新鲜能力或同卷可用空间、实际变更回执 | 现有选机重规划由 Pi 决定是否委派恢复或更换候选。控制平面重新准入，构建继续排队或执行。 |
| 失败修订 | 复现失败步骤并验证候选修订 | 固定源码和计划版本、失败复现、最小试跑结果 | Pi 提交目标修订。正式执行读取已接受的计划并运行。 |
| 制品验证 | 验证候选制品在原生机器上的行为 | 制品 ID 与 SHA-256、系统与架构、安装或启动检查、退出状态 | 已启用验证的项目由独立 Pi 运行发起委派并记录验证结论。Release 规则需要验证时，在正式发布事务中复核所选构建及制品摘要。 |

排队恢复包含受管依赖准备、缓存回收等例子。依赖通过按版本隔离的受管缓存交给正式 attempt。需要在任务目录准备的依赖，由 Pi 把可重现的准备步骤写入正式计划。对宿主工具链的修改须取得节点维护授权，登记受影响能力。现有 `refresh_inventory` 只增加观察记录，后续实现应让调度器采信与节点启动身份及工具版本绑定的新鲜观测。磁盘空间按构建卷复验。清理仅执行已登记、未占用的受管对象。低水位提前调度。完全写满时，由 Emissary 根据本机授权回收受管对象，恢复工单所需空间后再派发 ACP 会话。 [节点能力与选机](../node-placement.md) [原生满盘验收](../emissary-native-acceptance.md)

## 实施单元

U1 提供协议。U2 和 U3 并行实现服务端与设备端。U4 打通单节点。U5 和 U6 扩展业务场景。U7 汇总展示和放量验收。

### U1 定义任务协议与兼容性

- [ ] 为委派任务、授权、动作回执和验证证据定义版本化契约。新增独立协商能力。当前 ACP 目录采用严格解码，新字段经能力确认后的独立入口传输。
- **依赖与要求**。起点，覆盖 R2、R3、R4。
- **修改入口**。`crates/emissary-protocol/src/acp.rs`、`crates/emissary-protocol/src/acp_capabilities.rs`、`crates/planning-protocol/src/lib.rs`、`crates/control-plane/src/grpc_capabilities.rs`、`proto/artifactory/emissary/v1/emissary.proto`。
- **回归入口**。`crates/control-plane/tests/database/acp_capabilities.rs`、`crates/emissary/tests/acp.rs`。覆盖双向新旧混跑、无能力确认时的旧消息、错误版本、摘要冲突、尺寸超限及非法资源组合。
- **完成条件**。新节点和 Control 通过版本化确认后接受同一任务。旧节点继续接单，已有诊断可独立使用。

### U2 实现 Control 调度、工单和权限

- [ ] 复用现有 ACP 派发、去重和围栏机制。把旧诊断记录保留为可读历史，通过唯一的节点槽位准入协调两种协议。新增工单单独持久化，以适配现有诊断表对失败 attempt 和运行唯一性的约束。数据库迁移使用当前主线分配的下一编号。
- [ ] 在准入、实际派发、续期和采信结果时核对授权。节点在可选范围内排序，Control 持久化所选节点与适配器。控制面多副本使用数据库围栏，节点持久记录有副作用动作，联动撤销与结果查询。
- **依赖与要求**。U1，覆盖 R1 至 R5。
- **修改入口**。`crates/control-plane/src/acp.rs`、`crates/control-plane/src/store/acp.rs`、`crates/control-plane/src/store/acp_policy.rs`、`crates/control-plane/src/store/node_operations.rs`、`crates/control-plane/migrations/history.toml`、`crates/control-plane/migrations/migrations/`。
- **回归入口**。`crates/control-plane/src/store/acp_fence_tests.rs`、`crates/control-plane/tests/database/acp_policy.rs`、`crates/control-plane/tests/database/node_operations.rs`。覆盖两个 Control 并发派发、旧诊断占槽、跨租户读写、撤权与终态竞态、节点启动身份切换、过期结果及重复动作核对。
- **完成条件**。同一请求得到一个业务结果，同一节点容量由两种协议共同遵守，历史工单和工具回执可独立查询。

### U3 实现 Emissary 会话和节点工具

- [ ] 通过 ACP 会话提供 Emissary 托管的 MCP 工具。先用只读工具和隔离试跑工具验证真实适配器能发现和调用工具，并回传结果。工具入口绑定工单、节点会话与资源句柄。能力登记以服务账户下的实际调用验收为准。
- [ ] 复用节点操作 journal 的持久化模式。对实际写动作记录请求、执行和核验。按节点策略限制目录、网络和进程。回收子进程、临时凭据、目录与槽位。
- **依赖与要求**。U1，覆盖 R2、R3、R4。
- **修改入口**。`crates/emissary/src/acp/client.rs`、`crates/emissary/src/acp/isolation.rs`、`crates/emissary/src/runner/acp_tasks.rs`、`crates/emissary/src/operations/journal.rs`。
- **回归入口**。`crates/emissary/tests/acp.rs`、`crates/emissary/tests/support/acp_fixture.rs`、`crates/emissary/tests/node_operations.rs`。覆盖越权路径、目录链接、过期权限、超时回收、进程中断、动作完成后回执丢失和真实适配器调用获准工具。
- **完成条件**。工具动作、证据和回收都由节点生成，节点重启可以核对已经执行的写入。

### U4 接入 Pi 规划与修订

- [ ] 在 Planning Worker 的现有节点 MCP 中按设备注册直调能力和 ACP 委派入口。Coordinator 校验规划代次、执行身份和剩余预算。Pi 依据目标设备的状态与授权选择路径，引用核验过的证据后提交计划。
- [ ] 首个纵向交付用原生节点固定源码预检贯通 Create Build 到制品下载。失败修订复用同一委派接口，把原节点验证过的参数写入新的正式计划。
- **依赖与要求**。U2、U3，覆盖 R1、R3、R4、R5、R6。
- **修改入口**。`packages/planning-worker/src/planning.ts`、`packages/planning-worker/src/node-mcp.ts`、`packages/planning-worker/src/transport/planning.ts`、`crates/planning-coordinator/src/store/diagnostics.rs`、`crates/control-plane/src/planning_bridge.rs`、`crates/control-plane/src/store/planning_bridge.rs`。
- **回归入口**。`packages/planning-worker/src/planning.test.ts`、`packages/planning-worker/src/node-mcp.test.ts`、`crates/planning-coordinator/tests/database/diagnostics.rs`、`crates/control-plane/tests/database/planning_bridge.rs`。覆盖同一规划调用两种设备、老节点直调、旧 ACP 诊断及证据、查询后关闭 ACP、启用但暂不可用、目标设备工具越权、原请求重试与旧代次证据拒绝。
- **完成条件**。在同一节点池中，Pi 通过 ACP 设备完成一次委派，并通过未启用 ACP 的设备完成一次已有工具直调。正式构建按 Pi 提交的计划产出制品，时间线关联调用路径与证据。

### U5 接入排队恢复

- [ ] 先接入启用了 AI 选机的原生目标。将资源不足与能力不符的证据送入现有 Pi 选机规划。恢复任务使用独立的工具与容量门槛，允许在节点尚未满足正式构建门槛时运行。正式构建分配仍按目标要求重新准入。
- [ ] Pi 在短时选机运行内委派并读取结果。需要跨运行执行的节点动作由 Control 在当前代次有效时接受，另发有独立期限的节点操作授权。Pi 收到进行中的工单后结束本轮。节点回执或复验结果更新后，调度器重查条件，必要时安排下一轮 Pi 选机。计划取消或权限变化时，按尚有有效等待者及节点策略决定撤权。
- [ ] 同一节点收到目标资源、授权作用域和规范化参数一致的请求时，可复用节点动作。各 Pi 工单保留各自的父租约，并独立复核准入与可见性。节点级写操作与活跃资源租约互斥。
- **依赖与要求**。U4，覆盖 R2、R3、R4、R5。
- **修改入口**。`crates/control-plane/src/scheduler.rs`、`crates/control-plane/src/store/placements.rs`、`crates/control-plane/src/store/replication.rs`、`crates/control-plane/src/store/node_operations.rs`、`crates/emissary-protocol/src/operations.rs`、`crates/emissary/src/operations/`、`packages/planning-worker/src/planning.ts`。
- **回归入口**。`crates/control-plane/tests/database/node_placement.rs`、`crates/control-plane/tests/database/node_operations.rs`、`crates/emissary/tests/node_operations.rs`、`crates/emissary/tests/native_service/disk.rs`。覆盖同卷低空间、完整满盘、本地最低回收、不同卷误判、活动目录保留、依赖安装后能力更新、取消与自动恢复排队。
- **完成条件**。两个例子经同一机制解除实际阻塞。至少一条依赖用例在 ACP 临时目录回收后通过正式构建，至少一条恢复动作跨 Pi 运行完成且只执行一次。

### U6 接入候选制品验证

- [ ] 在所需候选制品登记完成后，按构建、目标、制品摘要和验证规则版本去重创建 Pi 验证运行。授权节点只取得本工单需要的制品，校验摘要后执行检查。Pi 提交专用验证提案，Control 保存事实回执、验证状态和证据。
- [ ] 项目启用发布验证规则后，将待验运行纳入发布前的排空判定。在现有 Release 发布事务中，按所选构建、目标、制品摘要和规则版本复核通过回执。缺少有效回执时保持草稿，报告待验或失败原因，支持对同一输入重跑。
- **依赖与要求**。U4，覆盖 R1、R3、R4、R5。
- **修改入口**。`crates/control-plane/src/planning_bridge.rs`、`crates/control-plane/src/api/artifact_gateway.rs`、`crates/control-plane/src/store/release_publication.rs`、`crates/emissary/src/artifacts.rs`、`packages/planning-worker/src/planning.ts`。
- **回归入口**。`crates/control-plane/tests/database/release_contract.rs`、`crates/control-plane/tests/database/planning_bridge.rs`、`crates/emissary/tests/acp.rs`。覆盖摘要不符、失败启动、跨租户制品、重建产生新摘要、发布与验证回执竞态及多平台分别通过。
- **完成条件**。同一接口可完成第三种业务阶段的委派，调用者能查看实际验证结果及其绑定制品。 [Release 交付契约](../release-delivery.md)

### U7 控制台、运维和放量

- [ ] 在既有构建时间线展示节点委派、动作、证据与后续决策。在工作空间和项目设置显示能力和授权。在节点工具链页面区分适配器握手、模型可用和实际工具能力。沿用租户、项目和节点权限控制内容可见范围。
- [ ] 更新运维手册和协议说明。使用隔离 Kubernetes 命名空间、专用原生节点和实际模型完成验收。按平台和适配器逐项登记用例与结果。
- **依赖与要求**。U4 可先交付基础状态，完整放量依赖 U5、U6，覆盖 R1 至 R5。
- **修改入口**。`web/src/components/acp-policy-settings.tsx`、`web/src/components/build-process.tsx`、`web/src/components/node-detail-dialog.tsx`、`docs/planning-protocol.md`、`docs/node-placement.md`、`docs/operations.md`。
- **回归入口**。`web/tests/ui/acp-diagnostics.spec.ts`、`web/tests/ui/acp-policy.spec.ts`、`tests/operator/acceptance/run.py`、`tests/operator/acceptance/native.py`。覆盖工单状态、操作证据、撤权后可见性、取消、控制面换主以及实际制品下载。
- **完成条件**。运行记录能把规划、节点动作及实际制品关联起来。管理员能关闭新委派并检查在途任务回收。

## 交付顺序与验收

1. **协议与隔离纵向验证**。发布准备先以旧诊断现有行为为基线。验证新旧 Control 与 Emissary 组合。专用 macOS 节点使用真实中央 Pi、一个实测可调用节点工具的 ACP 适配器和真实项目。验证首次规划、最小试跑、正式构建及制品摘要。适配器实际可用性以本轮试跑为准。
2. **真实动作和生命周期验证**。在独立节点和测试卷引入受管依赖缺失、磁盘不足与制品启动失败。分别从原生目标排队、失败修订和候选制品进入，验证动作、读回复验和 Pi 后续决策。再验证断线、失租、禁止发新动作、重复派发、跨租户拒绝、进程回收及旧诊断占用同一槽位。用一个新增原生核验工具验证扩展性，复用同一任务、权限、取消与结果流程。
3. **逐平台开放**。平台与 Emissary 各自升版。先上线能接纳旧节点的平台，再升级专用试点节点并按项目授权开放。Linux、macOS、Windows 按实际服务账户、架构和适配器记录可用能力。关闭新委派时停止派发、撤销在途授权并核对进程和动作回执。数据库迁移后采用兼容新迁移历史的平台版本回退。 [版本规则](../versioning.md)

每次试点保留规划运行和工单 ID、源码或制品摘要、节点与适配器版本、工具回执、构建状态及网关下载校验。用同一提交和目标比较启用前后的首次通过率、完整构建重跑次数、人工介入次数和取得可验证制品的总耗时。另记录委派时延、模型调用量、设备槽位占用和无合格节点次数。退出试点的首要条件是业务闭环、撤权与恢复用例通过，性能目标从对照结果确定。

## 实施时确认的参数

- 按阶段确定时限、输入上限、反馈摘要长度与并发配额。为 Pi 提交计划保留预算，长时间环境准备与制品验证各使用有界运行。
- 用真实适配器确认最小共同工具能力、服务账户认证和各平台隔离启动器。缓存保留期、磁盘水位和工具缓存位置采用节点配置。
- 第二次构建复用上一次已经验证的证据，可后续沿用工单、计划和制品的关联数据。把长期经验整理和检索留给独立的规划功能。

## 参考

- ACP 会话创建、工具调用与权限请求。 [Agent Client Protocol](https://agentclientprotocol.com/protocol/v1/overview)
- Pi 规划、目标修订与制品交付。 [AI 构建](../ai-builds.md) [规划协议](../planning-protocol.md)
- 节点工单恢复和原生节点维护。 [运维手册](../operations.md) [Emissary OTA](../emissary-ota.md)
