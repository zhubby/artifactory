# Emissary 本机 ACP Agent 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**目标**　让 Emissary 注册本机 ACP Agent，使控制平面的 Pi 能在原生构建失败后调用原节点的 Agent，并使用诊断证据修订构建计划。

**架构**　Emissary 在本机通过 ACP stdio 与适配器通信，沿用现有设备 mTLS 连接上报能力并接收诊断任务。控制平面负责选机、授权和持久化，Planning Coordinator 验证 Pi 的规划租约，Planning Worker 通过节点 MCP 工具查询能力与请求诊断。

**技术栈**　Rust 2024、Tokio、Rust ACP SDK、Tonic、Toasty、PostgreSQL 17、Node.js 24、Pi Agent Core、MCP SDK、Next.js 16、Playwright。

**设计依据**　[Emissary 接入本机 ACP Agent](../../plans/2026-12-04-001-feat-emissary-acp-agents-plan.md)

## 全局约束

- 使用 ACP v1 和本机 JSON-RPC stdio。节点管理员预装固定版本的适配器，并为服务账户配置模型认证。
- 工作空间和项目均默认关闭。首版仅针对当前构建的原生失败修订，诊断固定在失败 attempt 的原节点。
- 试点每次失败修订最多一次诊断，每节点一个诊断槽位，单次最多 90 秒。Coordinator 额外为提交计划保留 15 秒，剩余时间不足时直接回退。
- 诊断输入限于固定提交、脱敏失败日志、授权的源码片段和节点工具摘要。按项目允许的模型端点限制证据出站。
- 首版关闭 ACP 终端、文件写入及额外工具入口。服务账户与进程隔离须覆盖 Agent 自带工具。可用性按适配器、版本及节点操作系统实测登记。
- Pi 使用既有 `submit_plan` 提交修订。诊断结果仅在当前构建内使用。没有兼容能力、节点繁忙、诊断失败或超时时，Pi 继续使用现有证据。
- 保持 Kubernetes 1.28 支持。平台与 Emissary 独立发布。先用兼容旧节点的控制面，再升级试点设备。

---

## 文件与交付顺序

| 任务 | 文件职责 | 可独立验收的交付 |
| --- | --- | --- |
| 1 | `crates/emissary-protocol/src/acp.rs` 定义共享结构，`crates/emissary/src/acp/` 封装本机客户端和隔离 | 假 Agent 的握手、输出、取消与清理 |
| 2 | Emissary `runner.rs` 上报能力，控制平面 `grpc.rs`、`store/node_metadata.rs`、`node_query.rs` 存储并投影能力 | 混合版本设备可发现性和授权查询 |
| 3 | 控制平面 `store/acp.rs` 和 `acp.rs` 持久化工单、组装证据及复核授权，`dispatch.rs` 和 `scheduler.rs` 派发 | 真实 PostgreSQL 和设备会话上的完整诊断 |
| 4 | Coordinator `store.rs` 和 `server.rs` 验证调用，Worker `transport/planning.ts`、`node-mcp.ts`、`planning.ts` 暴露工具 | Pi 从失败记录走到现有计划修订 |
| 5 | `store/build_activity.sql` 投影诊断过程，Web 节点详情和构建时间线显示结果 | 用户能查询授权数据和诊断过程 |
| 6 | `docs/acceptance/emissary/` 保存脱敏证据，现有运维文档记录启停与回退 | 真实节点与兼容性矩阵 |

任务 1 → 2 → 3 → 4。任务 5 可在任务 3 合并后并行。任务 6 依赖任务 4 和 5。

## 共用接口

`acp.rs` 以下字段为跨任务合同。JSON 使用 snake_case，枚举采用严格解码，未知字段拒收。所有时间戳为 UTC 毫秒，文本预算按编码后的字节计量。

```rust
pub const CAPABILITY: &str = "acp-diagnostics-v1";
pub const INPUT_BYTES: usize = 32 * 1024;
pub const RESULT_BYTES: usize = 8 * 1024;
pub const MAX_TASK_MS: i64 = 90_000;
pub const FINALIZE_RESERVE_MS: i64 = 15_000;

pub enum DiagnosticKind { Sdk, Compiler, Packaging, Dependencies, Architecture }
pub struct StartDiagnostic {
    pub attempt_id: uuid::Uuid,
    pub kind: DiagnosticKind,
    pub source_ranges: Vec<SourceRange>,
}
pub struct SourceRange {
    pub path: String,
    pub first_line: u32,
    pub last_line: u32,
}
pub struct Evidence {
    pub id: String,
    pub text: String,
}
pub struct DiagnosticResult {
    pub summary: String,
    pub evidence_ids: Vec<String>,
    pub recommendations: Vec<String>,
}
pub struct DiagnosticInput {
    pub kind: DiagnosticKind,
    pub evidence: Vec<Evidence>,
}
pub enum DiagnosticState { Queued, Running, Succeeded, Unavailable, TimedOut, Canceled }
pub struct DiagnosticStatus {
    pub task_id: uuid::Uuid,
    pub state: DiagnosticState,
    pub deadline_ms: i64,
    pub reason: Option<String>,
    pub result: Option<DiagnosticResult>,
}
pub enum StartReply {
    Task(DiagnosticStatus),
    Unavailable { reason: String },
}
```

最多 4 个源码范围，每个不超过 40 行。范围由 Worker 按固定提交解析，源路径沿用现有源码工具的校验。控制平面生成日志和快照的证据 ID，Worker 生成源码证据 ID。模型只引用工单中已分配的 ID。结果文本超过限制、结构无效或引用未知 ID 时，返回 `unavailable / invalid_result`。单次提示的材料由诊断模板和证据组成，源文件和日志里的文字作为数据输入。

控制连接使用 `acp_start`、`acp_renew`、`acp_cancel` 命令和 `acp_update` 事件。命令绑定 `task_id`、`node_id`、`startup_id`、`control_session`、`grant_id`、`expires_at_ms`。开始命令另含 `adapter_id`、`kind`、`source_digest`、`input_digest` 和 `evidence`。更新带任务、授权与会话标识、递增 `sequence`、状态及可选诊断结果。设备收到的运行授权每次最多 15 秒，所有续期受任务截止时间限制。

Pi 只调用 `diagnose_native_build`。Worker 在内部使用 `acp_start_diagnostic` 与 `acp_get_diagnostic`，后者接受 `{ "task_id": UUID }`。两者均经 `/v1/tool`。任务响应包含 `task_id`、`state` 和 `deadline_ms`。终态可含 `reason` 或 `result`。未创建任务时响应为 `{ "state": "unavailable", "reason": "node_busy" }` 等原因。状态采用 `queued`、`running`、`succeeded`、`unavailable`、`timed_out`、`canceled`。计划提案继续使用现有 `pending` 回执。

## 任务 1　本机 ACP 会话与进程回收

**文件**

- 新增 `crates/emissary-protocol/src/acp.rs`、`crates/emissary/src/acp/{mod,client,isolation}.rs`、`crates/emissary/tests/acp.rs`、`crates/emissary/tests/support/acp_fixture.rs`。
- 修改 `crates/emissary-protocol/src/lib.rs`、`crates/emissary/src/{lib,config}.rs`、`crates/emissary/Cargo.toml`、`Cargo.lock` 及对应模块地图。

**接口**

- `AcpSettings` 包含按 ID 索引的 `LocalAdapter`。每项配置管理员预设的绝对可执行路径、固定参数、服务账户运行环境及获准模型端点。空配置代表禁用。
- `probe(adapter: &LocalAdapter) -> Result<AdapterInfo>` 异步返回 `AdapterInfo { id: String, adapter_version: String, protocol_version: u16 }`。适配器就绪状态由同一服务账户下的合成推理确认。
- `diagnose(adapter: &LocalAdapter, input: &DiagnosticInput, cancel: CancellationToken) -> Result<DiagnosticResult, AcpFailure>` 异步执行一次诊断。只有进程已退出并完成清理时才返回可释放槽位的结果。
- `AcpFailure` 定义 `Canceled`、`TimedOut`、`Authentication`、`Protocol`、`InvalidResult`、`Isolation` 和 `Cleanup`。其中 `Cleanup` 保持槽位占用，直至监督器确认回收。

- [ ] **写协议与假适配器测试。** 夹具监听 stdio，按 JSON-RPC ID 响应。成功脚本发出 `session/update`，再返回 `stopReason: end_turn`。额外夹具返回未知证据 ID、不可用认证、超限消息、退出信号和迟到结果。

```json
{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,"agentCapabilities":{},"authMethods":[]}}
{"jsonrpc":"2.0","id":2,"result":{"sessionId":"fixture-session"}}
{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"fixture-session","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"{\"summary\":\"SDK version mismatch\",\"evidence_ids\":[\"log-1\"],\"recommendations\":[\"Select the installed SDK in the build recipe\"]}"}}}}
{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}
```

- [ ] **运行红灯。** `rtk proxy cargo test -p artifactory-emissary --test acp` 应在缺少客户端或尚未实现断言的行为处失败。
- [ ] **实现配置及会话。** 用 Rust ACP SDK 处理协议分帧。SDK 只处理本地 stdio，与控制面保持隔离。用 `initialize → session/new → session/prompt` 流程累积有界文本输出，验证序列、会话 ID、终态、UTF-8 和结果结构。权限请求返回取消结果，终端和写文件请求返回不支持。

```rust
fn valid_result(result: &DiagnosticResult, evidence: &[Evidence]) -> bool {
    !result.summary.trim().is_empty()
        && !result.evidence_ids.is_empty()
        && result.evidence_ids.iter().all(|id| evidence.iter().any(|item| &item.id == id))
        && serde_json::to_vec(result).is_ok_and(|bytes| bytes.len() <= RESULT_BYTES)
}
```

- [ ] **验证结果边界。** 在 `client.rs` 的单元测试中验证诊断引用只能来自本次输入。

```rust
#[test]
fn rejects_evidence_outside_the_task() {
    let evidence = vec![Evidence { id: "log-1".into(), text: "SDK mismatch".into() }];
    let mut result = DiagnosticResult {
        summary: "SDK mismatch".into(),
        evidence_ids: vec!["log-1".into()],
        recommendations: vec![],
    };
    assert!(valid_result(&result, &evidence));
    result.evidence_ids[0] = "log-2".into();
    assert!(!valid_result(&result, &evidence));
}
```

- [ ] **实现进程退出合同。** 复用 `process.rs` 的会话及进程树监督。为适配器单独配置私有目录、显式环境和出站策略，诊断文件只读。通过隔离启动器启动后才启用能力。取消先发 `session/cancel`，等待最多 3 秒后回收进程树。验证故障场景下文件无法越出诊断目录，进程无法访问签名、Git 或平台凭据，超限输出不会阻塞读取，进程退出后目录可清理。macOS、Linux、Windows 分开验收隔离。
- [ ] **运行绿灯。** `rtk proxy cargo test -p artifactory-emissary --lib rejects_evidence_outside_the_task`、`rtk proxy cargo test -p artifactory-emissary --test acp` 和 `rtk proxy cargo test -p artifactory-emissary --test process_tree`，验证正常完成、主动取消和父 Agent 先退出。检查日志仅记录状态码及时间。
- [ ] **独立提交。** 提交信息 `feat(emissary): add bounded local ACP diagnostics`。

## 任务 2　注册节点能力与状态

**文件**

- 修改 `crates/emissary/src/runner.rs`、`crates/emissary/src/runner/tests.rs`、`crates/control-plane/src/grpc.rs`、`crates/control-plane/src/store/executions.rs`、`crates/control-plane/src/store/node_metadata.rs`、`crates/control-plane/src/store/node_queries.rs`、`crates/control-plane/src/node_query.rs`。
- 修改 `crates/control-plane/tests/database/transport.rs` 引入新测试 `crates/control-plane/tests/database/acp_capabilities.rs`。更新 `docs/node-placement.md`。

**接口**

- `MetadataSnapshot.metadata["emissary.acp"]` 保存固定适配器属性，沿用现有保留命名空间和快照摘要。适配器配置变更使用新的启动身份。
- hello/heartbeat 的 `diagnostics.acp` 保存适配器健康状态。控制平面仅采信当前启动与设备会话，通过现有心跳更新写入服务端观测时间。健康观测的有效期为 30 秒。Emissary 收到含 `acp-diagnostics-v1` 的 `capabilities_ack` 后才接收 ACP 命令和发送 ACP 事件。

```json
{
  "metadata": {"emissary.acp": {"adapters": [{"id":"codex","adapter_version":"2.13.0","protocol_version":1}]}},
  "diagnostics": {"acp": {"adapters": [{"id":"codex","state":"ready","free_slots":1}]}}
}
```

- [ ] **写失败用例。** 新节点上报固定适配器并处于 ready 时，当前项目的 `get_node` 返回该项。用旧会话提交状态后结果仍对应当前会话。把观测时间推进 31 秒后结果的 `available` 为 false。同节点未授权给第二个项目时，`query_nodes` 返回空。旧节点和禁用配置路径不产生 ACP 能力。
- [ ] **运行红灯。** `rtk proxy cargo test -p artifactory-control-plane --test database acp_capabilities -- --include-ignored`，提前在命令环境配置隔离 PostgreSQL 的 `ARTIFACTORY_TEST_DATABASE_URL`。
- [ ] **验证重连观测。** 在 `acp_capabilities.rs` 用同一节点依次建立两个会话。读回当前节点和新旧会话下的状态，断言旧观测保持不可用。

```rust
assert_ne!(first_control_session, current_control_session);
assert!(ready["acp"]["adapters"][0]["available"].as_bool().unwrap());
assert_eq!(after_reconnect["acp"]["adapters"][0]["available"], false);
```
- [ ] **实现上报与查询。** 启动时探测并组装 `metadata["emissary.acp"]`，使用有界后台任务刷新健康状态。gRPC 验证协议标记、当前会话、适配器 ID 已登记且最多 8 项，并写入服务端校验的观测时间和会话标识。通过既有 `build_node_allowed` 查询返回 `id`、`adapter_version`、`protocol_version`、`state`、`available`。计算可用性时同时要求活跃会话、未排空、证书有效且槽位可用。

```text
available = node_online && !node_draining && current_control_session
            && observation_age_ms <= 30_000 && state == "ready" && free_slots > 0
```

- [ ] **运行绿灯。** 重跑数据库用例和 `rtk proxy cargo test -p artifactory-emissary --lib runner::tests`。比较旧节点握手及心跳行为，确认 ACP 健康字段计入现有消息字节限制。
- [ ] **独立提交。** 提交信息 `feat: register and query node ACP capabilities`。

## 任务 3　持久工单与原节点派发

**文件**

- 新增 `crates/control-plane/src/{acp,store/acp}.rs`、`crates/control-plane/tests/database/node_acp.rs`、`crates/emissary/src/runner/acp.rs`。
- 修改 `crates/control-plane/src/{lib,grpc,dispatch,scheduler}.rs`、`crates/control-plane/src/store/mod.rs`、`crates/control-plane/tests/database.rs`、`crates/emissary/src/runner.rs`、`crates/emissary/src/runner/command_gate.rs`。
- 追加 `crates/control-plane/migrations/migrations/0013_node_acp.sql`，在 `crates/control-plane/migrations/history.toml` 记录。以当前 `0012_credential_source_origin.sql` 为序号依据，落地时使用实际基线的下一序号。

**接口**

- `PlanningGrant { run_id: Uuid, generation: i64, execution_uid: String, deadline_ms: i64, lease_until_ms: i64 }` 由 Coordinator 服务端生成。运行令牌只用于 Coordinator 验证。控制面按 `run_id` 通过受保护的 `/v1/get` 复核活动状态、代次、执行 UID、取消状态与租约期限。
- 控制面异步服务入口 `start_diagnostic(state: &AppState, grant: &PlanningGrant, request_id: Uuid, request: &StartDiagnostic, source_digest: &str, excerpts: &[Evidence]) -> Result<StartReply>`。Coordinator 在任务 4 接入。序列化时直接输出任务状态，准入不可用时输出 `state: unavailable` 与原因。
- `get_diagnostic(state: &AppState, grant: &PlanningGrant, task_id: Uuid) -> Result<DiagnosticStatus>` 异步返回该租约绑定的任务状态。按任务状态返回约定的原因或结构化结果。

- [ ] **写数据库与设备回执失败用例。** 夹具创建同一构建的两个失败 attempt，分别保存带标识的日志，以及两个控制面副本。让第一个副本重复派发同一请求，第二个副本尝试接收并重放回执。

```text
start(run, generation=3, request=R, attempt=A) -> queued(task=T)
start(run, generation=3, request=R, attempt=A) -> queued(task=T)
start(run, generation=3, request=R, attempt=B) -> idempotency_conflict
start(run, generation=3, request=S, attempt=B) -> revision_budget_exhausted
get(run, generation=4, task=T) -> denied
complete(node=B.node, task=T, grant=A.grant) -> denied
complete(node=A.node, task=T, grant=A.grant) -> succeeded
```

验收只读取 attempt A 的日志，优先选择 A 的节点，控制面副本只向自己持有的当前连接发送。设备验证同一任务、授权和输入摘要只启动一次。同序号同摘要回执幂等，换摘要拒绝。撤权、节点排空、会话切换、规划取消、过期和失联分别验证在途任务回收。

- [ ] **运行红灯。** `rtk proxy cargo test -p artifactory-control-plane --test database node_acp -- --include-ignored`。使用任务 2 的隔离数据库。
- [ ] **实现数据与准入。** `acp_diagnostic_tasks` 固定租户、项目、构建、规划运行、代次、Pod UID、失败 attempt、节点、适配器、源及输入摘要。实时复核工作空间、项目、构建和授权状态。准入只接受 `revision`、当前 run 待修订目标、`failed` 的原生执行 attempt 和相同源码清单。工作空间字段保存允许的 Agent 及模型端点，项目字段保存启用状态和适配器优先级，缺省关闭。修改入口使用现有管理员会话与租户范围校验，复用项目设置的版本校验。查询按租户和构建绑定。

```sql
CREATE UNIQUE INDEX acp_one_per_revision ON acp_diagnostic_tasks (run_id);
CREATE UNIQUE INDEX acp_active_node_slot ON acp_diagnostic_tasks (node_id)
WHERE slot_released_at IS NULL;
```

- [ ] **实现证据读取。** 以租户、构建和 attempt 一起查询原生日志记录，再通过现有对象存储读取条目。对日志和源码片段应用出站策略和字节上限。用当前节点工具摘要时包含采集时间和启动标识。输出只保留脱敏摘要与引用。作业输入在完成或过期后清理。
- [ ] **实现设备派发。** 开始、续期及结果提交前复核当前规划授权、项目和节点授权。Coordinator 刷新失败时停止续期。事务提交后通过 `dispatch.rs` 按连接归属发送。相同交付重试沿用任务授权，节点记录接收后启动。断线立即取消本地任务，未知结果返回 `unavailable / disconnect`。收到清理回执或当前会话的清理确认后恢复槽位。节点对进程回收失败持续上报槽位不可用。

```text
expires_at_ms = min(now_ms + 15_000, coordinator_lease_until_ms, task_deadline_ms)
task_deadline_ms = min(admitted_at_ms + 90_000, planning_deadline_ms - 15_000)
queued -> running -> succeeded | unavailable | timed_out | canceled
queued -> unavailable | timed_out | canceled
```

- [ ] **运行绿灯。** 重跑 `node_acp`。再运行 `rtk proxy cargo test -p artifactory-control-plane --test database node_operations -- --include-ignored` 和 `rtk proxy cargo test -p artifactory-emissary --test live_protocol`。检查开始命令只发给协商该能力的节点，排空路径会等待诊断进程释放。
- [ ] **独立提交。** 提交信息 `feat: lease and route native build diagnostics`。

## 任务 4　接入 Planning Worker 与 Pi

**文件**

- 修改 `crates/planning-coordinator/src/server.rs`、`crates/planning-coordinator/src/store.rs`、`crates/control-plane/src/planning_bridge.rs`、`crates/control-plane/src/store/planning_bridge.rs`。
- 修改 `packages/planning-worker/src/{planning,node-mcp,source-tools}.ts`、`packages/planning-worker/src/transport/planning.ts`。
- 修改 `packages/planning-worker/src/{planning,node-mcp,pod-main}.test.ts`、`crates/control-plane/tests/database/planning_bridge.rs`。更新 `docs/planning-protocol.md`。

**接口**

- `diagnose_native_build` 仅在可诊断的失败修订暴露，接受共享 `StartDiagnostic` 参数。规划上下文附带授权的失败 attempt ID 和目标名，显示可辨识的失败摘要。
- Coordinator 的 `/v1/tool` 使用现有 `Lease` 校验运行、代次、Pod UID、令牌和截止时间，然后向受保护的控制面接口转发 `PlanningGrant`。控制面重新核对当前代次及会话。已有只读工具路径保持独立。

- [ ] **写失败用例。** Worker 假传输第一次开始请求丢弃响应，重试收到同一任务，再返回运行中和成功。以同一工具调用 ID 验证所有开始请求只有一个 `request_id`。断言没有调用提案轮询，Pi 收到一次结构化结果。再覆盖旧租约、取消、余额不足、不可用结果及正常计划提交。

```typescript
assert.equal(new Set(startRequests.map(request => request.request_id)).size, 1);
assert.equal(requestPaths.includes("/v1/proposal"), false);
assert.deepEqual(result.evidence_ids, ["log-1"]);
assert.equal(nextProposal.name, "submit_plan");
```

- [ ] **运行红灯。** `rtk proxy npm --prefix packages/planning-worker test`。数据库用例使用 `rtk proxy cargo test -p artifactory-control-plane --test database planning_bridge -- --include-ignored`。
- [ ] **实现工具与有界轮询。** Worker 从 `taskSource` 读取受限片段并保留固定 source digest。模型只传文件行范围。开始调用发生传输错误时，重试同一请求 ID，服从规划取消和剩余预算。轮询调用使用独立状态并带当前租约，最长运行至 Coordinator 返回的任务截止时间。每个 HTTP 请求使用剩余有效时间约束超时。轮询间隔 1 秒，取消时终止等待。向 Pi 返回诊断建议或明确的 unavailable 状态，由已有日志和源码工具继续规划。

```typescript
const terminalStates = new Set(["succeeded", "unavailable", "timed_out", "canceled"]);
while (!terminalStates.has(status.state) && Date.now() < deadlineMs) {
  await delay(1_000, undefined, { signal });
  status = await getDiagnostic(status.task_id, signal);
}
```

- [ ] **实现审计。** 仅保存工单标识、适配器、失败 attempt、状态、时间、脱敏结果和证据 ID。使用已验证的结构化结果。模型的下一步仍受既有修订目标、签名、源码和发布规则约束。会话审核按可观测事件展示，使用引用的证据 ID 记录诊断采纳情况。
- [ ] **运行绿灯。** 重跑 Worker 和 PostgreSQL 用例。用失败修订夹具验证工具不可用时仍可完成合法 `submit_plan`。使用同一任务，验证诊断结果里的其他目标或源码引用无法越权。
- [ ] **独立提交。** 提交信息 `feat(planning): expose native build diagnostics to Pi`。

## 任务 5　设置、设备详情与构建过程

**文件**

- 修改 `crates/control-plane/src/api/{management,projects,mod}.rs`、`crates/control-plane/src/store/{build_activity.sql,build_activity.rs,dto.rs}`。将任务 3 的工作空间和项目策略更新接入设置界面。
- 修改 `web/src/components/{workspace-management,node-detail-dialog,build-timeline}.tsx`、`web/src/lib/{types,build-activity,build-timeline}.ts`、`web/src/messages/{zh-CN,en}.json`。
- 修改 `crates/control-plane/tests/database/build_activity.rs`，新增 `web/tests/ui/acp-diagnostics.spec.ts`。更新 `docs/operations.md`。

**接口**

- 管理员在工作空间设置选择是否启用及允许的模型端点，在项目设置选择启用与适配器优先级。表单沿用现有的行级授权、保存和取消约定。
- `/builds/{id}/activity` 投影任务级摘要。节点详情投影适配器的版本、状态和最近探测时间。

```json
{
  "id": "acp/88888888-8888-4888-8888-888888888888/finished",
  "stage": "planning",
  "action": "acp_diagnostic_finished",
  "status": "succeeded",
  "created_at": "2026-12-04T18:00:00Z",
  "details": {"task_id":"88888888-8888-4888-8888-888888888888",
    "adapter_id":"codex","state":"succeeded","summary":"SDK version mismatch",
    "evidence_ids":["log-1"]}
}
```

- [ ] **写失败用例。** 使用现有 `fixtureAPI` 模拟开启和关闭、设备状态、同一构建诊断成功与不可用、其他租户的数据不可见。状态图标使用辅助文本和 tooltip。数据库用例检查过程投影只包含任务摘要与证据 ID。

```typescript
await page.setViewportSize({ width: 320, height: 740 });
await page.getByRole("tab", { name: "时间线", exact: true }).click();
await expect(page.getByText("SDK version mismatch", { exact: true })).toBeVisible();
await expect(page.getByText("other-tenant-fixture", { exact: true })).toHaveCount(0);
expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
```
- [ ] **运行红灯。** `rtk proxy npm --prefix web run test:ui -- acp-diagnostics.spec.ts` 和 `rtk proxy cargo test -p artifactory-control-plane --test database build_activity -- --include-ignored`。
- [ ] **实现投影。** 用现有活动投影的时间戳和事件 ID，插入诊断开始和终止节点。构建读取授权由既有活动 API 执行。项目关闭后控制平面停止续期并回收在途任务，返回已授权的历史摘要。列表继续用现有状态图标和固定行高。
- [ ] **运行绿灯。** 重跑两项测试并执行 `rtk proxy npm --prefix web run typecheck`。核对手机视口及键盘可达。
- [ ] **独立提交。** 提交信息 `feat(web): surface node ACP diagnostics`。

## 任务 6　真实节点试点与发布验收

隔离回归与真实节点的当前验收状态见[诊断验收记录](../../acceptance/emissary/2026-12-04-acp-pilot.md)。

**文件**

- 新增 `docs/acceptance/emissary/2026-12-04-acp-pilot.md`，更新所在模块地图及 `docs/SUMMARY.md`。
- 更新 `docs/operations.md` 的本地适配器配置、认证探测、关闭策略、权限撤销和回退步骤。

- [ ] **选择试点。** 首选专用 macOS 原生节点和 `codex-acp`。以服务账户完成无源码的合成推理，验证实际适配器版本、模型认证、文件隔离、模型端点出站授权和取消回收。以隔离同事账户及构建凭据的测试为准判断能否接入真实源码。隔离验证未通过时继续用合成证据，并记录该组合不可调度。另保留一台运行旧 Emissary 的节点做回归。
- [ ] **执行构建闭环。** 在隔离工作空间使用固定测试仓库和可复现的 SDK 版本不匹配。第一次失败后确认节点 Agent 使用该 attempt 的证据，Pi 接收诊断并提交修订。读取修订计划、第二次构建结果与制品元数据。记录诊断时间和使用的适配器。测试失败夹具再次运行时，分别验证节点离线及项目关闭路径。
- [ ] **扩展适配器验收。** 用相同测试仓库验证 Claude Code 的 `claude-agent-acp` 与 Pi 的 `pi-acp`。按 Agent、适配器版本、OS、服务账户模式、握手、推理、隔离、取消以及构建闭环列出结果，实测通过的组合进入支持清单。
- [ ] **分别验收发布线。** 核对控制面应用更新后旧节点仍能执行普通构建。试点 Emissary 注册能力后再启用项目。复核三副本调度、重复提交、任务取消与回执围栏。版本分别按改动推进，通过各自的版本检查。试点回退优先关闭工作空间和项目策略并确认在途任务清理。 [独立发布规则](../../versioning.md)
- [ ] **保存证据并独立提交。** 提交信息 `docs: record native ACP pilot acceptance`。记录实测通过的组合，并为每个实测组合保留诊断任务、计划修订和构建 ID。

## 验收索引

| 设计要求 | 验收 |
| --- | --- |
| 本机 ACP v1、适配器认证与取消 | 任务 1 的假适配器和任务 6 的真实服务账户 |
| 能力注册与 Pi 发现 | 任务 2 的混合版本和任务 4 的 MCP 工具测试 |
| 受授权的原节点诊断 | 任务 3 的真实数据库、mTLS 会话、对照日志 |
| 幂等与跨代次回执 | 任务 3 双副本测试和任务 4 Worker 重试 |
| 诊断结果进入构建修订 | 任务 4 的提案检查和任务 6 的固定仓库闭环 |
| 产品可见性、回退与独立发布 | 任务 5 浏览器测试和任务 6 的混合版本试点 |

[PROTOCOL]: Update this header on change, then check AGENTS.md
