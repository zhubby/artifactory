---
title: Emissary 接入本机 ACP Agent
type: feat
status: proposed
date: 2026-12-04
---

# Emissary 接入本机 ACP Agent

## 首版目标

原生构建失败后，控制平面的 Pi 可以请原节点上的 Claude Code、Codex 或 Pi 检查失败证据。节点 Agent 返回诊断、证据引用和建议。控制平面的 Pi 据此生成构建计划修订，继续走现有的计划校验、调度和制品交付流程。

首版建议在工作空间及项目显式启用后开放给失败修订。先覆盖编译器、SDK、打包工具、依赖和目标架构问题。试点通过后，可将同一能力用于首次规划的环境预检。需要完整源码或运行检测命令的场景按独立阶段评估。

## 职责和调用链

| 组件 | 职责 |
| --- | --- |
| Planning Worker 中的 Pi | 查询可用能力，提交诊断请求，读取结果并修订计划 |
| Planning Coordinator | 验证当前规划租约，约束调用次数和截止时间 |
| 控制平面 | 验证工作空间、项目、构建和节点授权，派发持久诊断任务 |
| Emissary | 在节点运行 ACP 客户端，启动本机适配器并维护进程生命周期 |
| Claude Code、Codex、Pi | 在独立会话中分析提供的构建证据，返回建议 |

```mermaid
sequenceDiagram
    participant Pi as 控制平面 Pi
    participant Co as Planning Coordinator
    participant Ctrl as 控制平面
    participant E as Emissary
    participant A as 本机 Agent
    Pi->>Co: 请求诊断指定失败 attempt
    Co->>Ctrl: 转发已授权的规划身份
    Ctrl-->>Pi: 返回诊断任务 ID
    Ctrl->>E: mTLS 下发任务与有界证据
    E->>A: ACP stdio 建立会话并提交诊断输入
    A-->>E: 返回诊断和证据引用
    E-->>Ctrl: 回传任务结果
    Pi->>Co: 按任务 ID 查询
    Co->>Ctrl: 复核租约后读取结果
    Ctrl-->>Co: 返回结构化诊断
    Co-->>Pi: 返回诊断建议
    Pi->>Co: 提交计划修订
```

## Agent 兼容性

| 本机 Agent | 接入路径 | 首轮验收重点 |
| --- | --- | --- |
| Claude Code | `claude-agent-acp`，基于 Claude Agent SDK | 独立包可自带 Claude CLI。复用已有 CLI 时，验证版本和服务账户认证 |
| Codex | `codex-acp`，封装 Codex App Server | 检查安装版本、服务账户认证和沙箱行为 |
| Pi | ACP Registry 收录的社区 `pi-acp`，通过 Pi RPC 接入 | 固定适配器版本，验证 Node.js、Pi 依赖、认证和工具配置 |
| 其他 Agent | 管理员本地配置可执行的 ACP stdio 入口 | 通过协议握手、会话测试和运行约束验证后注册 |

基线采用 ACP v1 和本机 JSON-RPC stdio。Emissary 可用 Rust ACP SDK 实现客户端。兼容性矩阵需实测 `initialize`、会话创建、提示、流式更新、权限请求及取消。分别记录协议握手、认证和实际推理状态。适配器由节点管理员预装并固定版本，服务以明确的账户和配置路径启动。桌面登录态能否复用取决于适配器和服务账户。[ACP v1 传输规范](https://agentclientprotocol.com/protocol/v1/transports) · [Rust SDK](https://crates.io/crates/agent-client-protocol) · [Claude 适配器](https://github.com/agentclientprotocol/claude-agent-acp) · [Codex 适配器](https://github.com/agentclientprotocol/codex-acp) · [Pi 适配器](https://github.com/svkozak/pi-acp)

## 能力、调度和执行约定

**能力注册**。Emissary 启动时读取本地配置，对启用的适配器做有界握手。复用启动快照登记版本化 ACP 能力、Agent 标识、适配器版本、协议版本和用途。现有启动快照摘要与启动身份绑定。可用性、最近探测时间和空闲槽位通过会话状态单独更新。控制台对授权用户显示可用、未认证、忙碌或离线。能力目录只包含调度必需字段。 [设备能力采集](../node-placement.md)

**授权与选机**。Pi 从现有租约内节点工具读取能力，提交失败 attempt 和预定义诊断类型。控制平面从当前规划运行解析租户、项目、构建和固定源码摘要，从 attempt 解析原节点。准入复用构建的节点授权，再核对 ACP 启用策略、节点在线和排空状态、适配器就绪及槽位。同一节点支持多种 Agent 时，由控制平面按项目允许的优先级选择一个。实际执行与结果提交复核规划代次、节点会话、撤权和截止时间。原节点不可用时，Pi 继续使用现有证据规划。 [设备授权](../workspace-access.md)

**持久任务**。新增诊断任务与结果记录，包含规划运行及代次、请求 ID、构建和 attempt、节点会话、适配器及输入摘要。Coordinator 的现有只读工具转发仅包含 run ID、工具名和参数。诊断转发需补上由 Coordinator 校验的规划代次和截止时间。调用立即返回任务 ID，Worker 按现有规划租约有界轮询结果。每次查询受 HTTP 时限约束，等待期间无需额外调用 Pi 的模型。独立状态覆盖等待、执行、完成、不可用、取消与超时。相同请求和输入复用任务，输入冲突拒绝。对失联且结果未知的任务返回明确状态，避免再次启动付费会话。服务端拒绝旧代次和跨节点回执。 [规划租约](../planning-protocol.md)

**节点内运行**。适配器按本地预设启动，每次诊断使用独立工作目录、会话和受限进程。输入包含脱敏日志、节点工具链快照、固定提交与必要的源码片段。控制平面按 attempt 读取原节点元数据和失败日志。源码片段由 Worker 从本次规划的固定提交读取，受项目策略、路径和大小限制。诊断任务绑定该源码摘要和全部输入的摘要。运行环境使用专用服务账户及独立配置目录，只开放诊断目录与项目允许的模型端点。首版关闭 ACP 终端、写入和额外工具入口，在操作系统层约束 Agent 自带工具。隔离通过实测后登记为可调度。模型认证使用节点侧配置，进程仅获得获准数据及模型所需的身份。取消时发送 `session/cancel`，超出宽限期由 Emissary 回收进程树。进程退出并清理后释放槽位。 [ACP 权限请求](https://agentclientprotocol.com/protocol/v1/tool-calls)

**预算与回传**。试点建议每次失败修订最多一次 ACP 诊断，每节点一个 ACP 槽位。单次预算先设为最多 90 秒，并受剩余规划时间限制，为 Pi 预留提交计划的时间。结果包含可能原因、证据引用和建议。控制平面校验结构、引用范围及长度，Pi 通过现有 `submit_plan` 提交修订。审计登记任务 ID、适配器、失败 attempt、阶段、耗时、结果及 Pi 采用的证据引用。用量按适配器能够提供的真实数据记录。构建时间线展示诊断状态和摘要。超时、认证失败、槽位不足或节点版本不兼容时，Pi 使用现有日志和源码工具继续规划。 [构建失败修订](../ai-builds.md)

## 可行性与首个试点

节点 MCP 查询、规划租约、设备 mTLS、持久回执与计划修订已有实现。ACP 客户端和诊断任务属于新增模块。主要投入在服务账户认证、跨平台进程隔离，以及取消、撤权和旧代次回包的处理。节点证据允许发送给哪些模型供应商，由工作空间的数据策略控制。

建议先在一台专用 macOS 节点验证一个适配器。用可重复的 SDK 版本不匹配贯通原节点诊断、计划修订和再次构建。验证通过后再增加适配器和系统组合。诊断结果的使用范围限定为当前构建。后续跨构建复用可基于构建终态和验收证据另行设计。

## 实施和验收顺序

- [ ] **本机 ACP 客户端与兼容性验证**。在 `crates/emissary/src/` 增加 ACP 模块，接入 `config.rs` 和 `process.rs`。在 `crates/emissary/tests/acp.rs` 覆盖假适配器握手、查询、错误、认证失效、输出超限、取消和子进程回收。在专用节点以真实服务账户验证三种适配器。实测通过的组合进入兼容清单。
- [ ] **设备能力、准入与持久派发**。扩展 `crates/emissary-protocol/src/`、`crates/emissary/src/runner.rs`、`crates/control-plane/src/grpc.rs`、`crates/control-plane/src/store/node_metadata.rs` 和 `crates/control-plane/src/node_query.rs`。沿用 `crates/control-plane/src/store/node_operations.rs` 的持久回执模式。在 `crates/control-plane/tests/database/node_acp.rs` 覆盖旧节点、鉴权撤销、跨租户拒绝、过期状态、重复派发及多副本回执。
- [ ] **接入 Pi 和现有规划回路**。扩展 `packages/planning-worker/src/node-mcp.ts`、`planning.ts`、`transport/planning.ts`、`crates/planning-coordinator/src/store.rs` 和 `crates/control-plane/src/planning_bridge.rs`。在 `packages/planning-worker/src/node-mcp.test.ts` 和 `crates/control-plane/tests/database/planning_bridge.rs` 验证任务查询、规划代次切换、预算耗尽时继续规划，以及 Pi 依据诊断提交合法修订。
- [ ] **控制台与单租户试点**。在设备详情与构建时间线显示能力、诊断状态和证据引用。更新 `docs/node-placement.md`、`docs/planning-protocol.md` 和 `docs/operations.md`。在 `web/tests/ui/build-detail-design.spec.ts` 验证诊断可见范围和失败回退。试点用例选一个可重复的 SDK 或打包工具问题，对照修订前后实际构建结果，并记录诊断延迟、采用率、取消回收和不可用回退。先上线兼容旧节点的平台，再升级试点 Emissary，分别按各自发布线的实际改动升版。关闭项目策略后应停止接收新诊断并撤销在途授权。[独立版本规则](../versioning.md)

这是设计与计划。适配器在 Linux、macOS、Windows 服务账户下的实际可用性，以各平台验收结果为准。

[PROTOCOL]: Update this header on change, then check AGENTS.md
