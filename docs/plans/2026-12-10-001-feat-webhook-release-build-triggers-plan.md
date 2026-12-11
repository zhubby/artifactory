---
title: Webhook 事件接入与项目版本构建触发计划
type: feat
status: active
date: 2026-12-10
---

<!--
[INPUT]: 依赖用户确认的项目触发配置、四类 Git 事件、缺失版本创建和独立构建合同。
[OUTPUT]: 定义统一事件接入、项目匹配条件、版本生成、幂等构建与验收步骤。
[POS]: 项目集成设置与版本构建链路的跨服务实施计划。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

# Webhook 事件接入与项目版本构建触发计划

## 当前实现状态

当前分支实现了统一网关入口、三种提供方验签、四类事件归一化、项目规则配置、条件和版本匹配、缺失 Release 创建、构建事务、事件预览、历史与控制台。

控制平面编译、适配和匹配测试、Gateway 入口测试、11 项 PostgreSQL 回归、3 项迁移测试和 24 项 Web UI 测试已通过。Web 生产构建和文档构建也已通过。

本计划保留更完整的后续范围。当前代码没有实现 Source Preparer 的路径差异补充、任意 JSON 字段映射、事件授权接管后的重新匹配和真实 GitHub/GitLab 端到端验证。

## 目标与需求依据

GitHub、GitLab 与通用 Webhook 进入统一网关。网关聚合接入路径并将事件交给 Control。Control 读取项目触发配置，匹配 push、PR/MR、tag 和 release 事件。目标版本存在时复用，缺失时创建草稿版本，随后触发该版本的构建。

用户已确认事件匹配项目版本并触发构建，随后补充四类事件、版本缺失时创建，以及触发配置归属项目。项目版本以平台 Release 标识。提供方对象、事件修订和源码身份保存在触发记录。

例如 GitHub 发布 `v1.2.3`。项目规则配置 release 发布动作和移除 `v` 前缀。Control 得到 `1.2.3`，复用或创建该版本，用项目规则的构建模板创建 Build，并关联原始事件。push 和 PR/MR 的目标版本由项目规则指定。

### 需求追踪

| 编号 | 需求 | 完成证据 | 实施单元 |
| --- | --- | --- | --- |
| R1 | 接入 GitHub、GitLab 与通用 Webhook | 三类已认证事件均进入同一持久接收链路 | U1–U3 |
| R2 | 网关聚合入口并转交 Control | 公开入口统一，Control 内部入口验证网关身份 | U2、U7 |
| R3 | 根据项目配置匹配四类事件 | 条件覆盖动作、分支、标签、PR/MR 状态与路径 | U1、U3、U4、U6 |
| R4 | 复用目标版本，缺失时创建 | 四类事件按配置得到合法 SemVer，事务内取得唯一版本 | U3–U5 |
| R5 | 命中后触发该版本构建 | 产生 Build、SourceTask 与完整目标快照 | U5、U7 |
| R6 | 重投与副本切换具有确定结果 | 同一业务触发最多关联一个 Build | U1、U4、U5 |
| R7 | 遵循当前授权和不可变交付合同 | 撤权、归档和封存竞争均有数据库回归 | U4、U5 |
| R8 | 配置与事件结果可以追溯 | 控制台查询匹配原因及关联版本、构建和外部来源 | U6、U7 |
| R9 | 触发配置作为项目配置持久化 | 项目设置与项目 API 共用配置修订、权限和生命周期 | U1、U4、U6 |

### 本计划采用的默认选择

以下选择由本次设计提出，实施前可直接修改本节。

- 项目设置提供“构建触发”配置。项目独立保存入口、规则、匹配条件、版本策略和构建模板。
- 每条规则选择一个事件类型及一组动作。多条规则独立匹配，满足一条规则即可产生该规则的构建。
- push 默认选择分支更新，PR/MR 默认选择打开、重新打开与源码更新，tag 默认选择创建，release 默认选择发布或创建。保存配置时显式确认动作。
- tag 和 release 提供原 tag、前缀移除和模板映射。push 与 PR/MR 需要配置固定版本、字段提取或版本模板。
- 规则命中后自动创建缺失的草稿版本，初始说明为空。版本、Build、SourceTask 和触发结果同事务提交。
- push 与 PR/MR 按事件修订去重，新提交产生新的触发。release 按外部 Release 身份去重，tag 按标签及目标对象去重。
- PR/MR 默认构建 head 提交，合并动作选择合并后的提交。跨仓库来源需匹配项目显式授权的来源绑定。
- 构建成功后进入现有版本交付流程，由授权用户选择完整成功构建并发布。
- 网关采用无状态统一入口，持久事件队列位于 Control 的业务 PostgreSQL。
- 通用事件的重新匹配使用已保留字段。映射需要已清理原文中的新字段时，界面显示材料已过期。

## 当前实现依据

以本地 `main` 的 `33a78b8` 为研究基线。实施时重新核对接口、迁移序号和当前工作区。

| 现有结构 | 当前事实 | 本次复用 |
| --- | --- | --- |
| `crates/gateway/src/http.rs` | Pingora 按路径转发，公开 `/internal/` 受到隔离 | 增加公开事件入口，重建内部认证请求 |
| `crates/gateway/src/registry.rs` | Manifest 入口已有有界正文、期限和固定后端访问 | 复用正文读取和并发预算模式 |
| `crates/control-plane/src/api/artifact_gateway.rs` | 已提供 `authorize_gateway` | 收敛为网关内部接口共用认证 |
| `crates/control-plane/src/store/releases.rs` | `create_release_build` 锁定草稿版本，事务创建 Build 与 SourceTask | 提取事务内核心创建操作 |
| `crates/control-plane/src/store/sources.rs` | 根 OID、tag 和 SourceManifest 按 Build 固定 | 事件构建沿用固定与执行重试语义 |
| `crates/control-plane/src/store/notifications/channel_delivery.rs` | 租约领取、授权复核、generation 与 `SKIP LOCKED` 已存在 | 入站队列沿用同类消费模式 |
| `crates/control-plane/src/store/tenancy.rs` | `lock_project_admin` 规定锁序及锁后复验 | 项目触发器配置写入 |
| `web/src/components/workspace-management.tsx` | 项目集成设置已展示通知 Webhook | 加入构建触发器与事件记录 |
| `web/src/components/build-target-picker.tsx` | 已提供原生、ABI、产物格式和 OCI 目标编辑 | 触发器模板复用目标编辑能力 |

当前 `ReleaseBuildInput` 保存 ref、goal、target_requirements、targets 和 parameters。Release 保存不可变 SemVer 与可编辑说明。触发规则保存构建模板，Build 保存本次模板快照。 [项目版本交付](../release-delivery.md) [构建解耦方案](../superpowers/plans/2026-11-21-release-build-decoupling.md)

Control 的持久队列、租约与定时补偿已有实际实现。NOTIFY 加速唤醒，队列表决定待执行工作。源码字节由 Source Preparer 与执行节点直接访问仓库。 [Control 多副本](../control-ha.md)

## 项目触发配置

项目配置包含触发入口和规则集合。每项均具有 `project_id` 与 `tenant_id`，通过项目设置和项目作用域 API 读写。数据库使用项目子表保存配置及历史修订，项目读取投影提供配置摘要和修订号。

配置入口位于“项目设置 → 构建触发”。配置读取、预览、编辑与停用沿用项目权限。事件记录归属同一项目，项目归档和删除流程纳入入口停用、待执行事件收尾与历史保留。

| 配置部分 | 保存内容 |
| --- | --- |
| 入口 | 提供方、可信实例、仓库身份、验证密文、启用状态和授权人 |
| 事件选择 | push、PR/MR、tag 或 release，以及该提供方支持的动作 |
| 匹配条件 | 分支、源分支、目标分支、tag、路径、状态、标签和来源仓库 |
| 版本策略 | 固定版本、字段及前缀提取、允许变量的 SemVer 模板 |
| 构建模板 | goal、完整目标合同、目标 key、parameters 和源码选择 |
| 修订与审计 | 配置修订、授权 generation、编辑人及时间 |

项目 API 提供配置读取、规则增删改、入口密钥轮换、样本预览和指定规则重新匹配。写入使用预期配置修订检测并发修改。项目普通字段更新采用局部写入，保留当前触发配置。秘密查询返回公开元数据，明文只在新建或轮换响应展示。

## 数据流与服务职责

下图用于审阅职责与事务边界。实施时依据实际代码组织接口。

```mermaid
flowchart TB
    P[GitHub / GitLab / 通用发送方] --> G[Gateway 统一事件入口]
    G --> C[Control 验证身份与原始正文]
    C --> I[(持久接收记录)]
    I --> A[提交后返回接收回执]
    A --> G
    I --> W[Control 租约消费]
    W --> R[项目条件与目标版本匹配]
    R --> T[业务去重 / 版本取得 / 构建事务]
    T --> B[Build 与 SourceTask]
    B --> S[固定源码与现有构建执行]
    R --> E[匹配结果与审计]
    T --> E
    E --> UI[项目集成 / 版本 / 构建详情]
```

### Gateway

- 公开入口建议为 `POST /hooks/v1/{endpoint_id}`。入口 ID 为高熵随机标识，关联项目和提供方配置。
- Gateway 限制方法、内容类型、原始正文、读取期限和事件并发。正文保持原始字节。
- Gateway 向固定 Control origin 发送版本化内部封套。封套包含入口 ID、白名单提供方头和原始正文的 Base64。
- Gateway 删除外部传入的内部身份头，生成自己的服务认证。事件正文和提供方身份头进入封套，外部 Authorization、Cookie 与租户头在入口被丢弃。
- 内部接收路径建议为 `/internal/webhook-events`，沿用网关令牌与既有 HTTPS 服务访问模式。
- 内部认证复用共享服务认证的常量时间摘要比较，拒绝重复认证头。公开入口拦截直达内部路径的请求。
- Control 提交接收记录后，Gateway 返回 `202` 与接收 ID。重复递送返回原接收 ID。
- Control 不可达或提交结果未知时，Gateway 返回 `503`。发送方重投后通过唯一键恢复同一记录。

提供方的 ping 和受支持测试请求正常验签并返回接收回执，记录相应事件类型。触发规则按已选动作决定是否创建构建。正文无法解码时返回 `400`，认证失败返回 `401`，不存在或已停用的入口返回统一 `404`。

初始预算为原文 512 KiB、内部封套 768 KiB、每网关副本最多 32 个事件请求、全链路回执 8 秒。该链路在等待许可、读取正文和内部请求时共享总期限。超大正文返回 `413`，不支持的编码返回 `415`，超配额返回 `429`。请求流中累计计数，Content-Length 只作为提前拒绝依据。

当前普通 API 正文上限为 512 KiB，内部事件路由单独设置封套上限。独立事件 semaphore 限定缓冲内存与内部请求数量。

### Control

- 根据入口解析提供方、租户、项目、仓库身份和密文。按原始正文验签，再解析并归一化事件。
- 在短事务中写入接收记录、启用规则的修订引用和必要审计，提交后回执。
- 后台领取到期记录，解析规则快照，检查当前入口与规则启用状态，复核当前管理员授权和项目状态。
- 先匹配仓库、事件动作和项目条件，再计算目标 SemVer。
- 以短事务取得唯一版本，完成业务去重、Build、SourceTask、关联结果和审计。网络访问位于事务之外。

## 事件适配与版本匹配

| 提供方 | 认证 | 事件与业务身份 | 版本和源码输入 |
| --- | --- | --- | --- |
| GitHub | `X-Hub-Signature-256`，原文 HMAC-SHA256，常量时间比较 | `X-GitHub-Delivery` 关联递送，仓库 ID 与事件类型确定对象身份 | push、PR、tag、release 各按事件修订取得 ref 与提交 |
| GitLab | 入口明确选择签名令牌或旧式 Secret Token | 优先 `webhook-id`，其次 `Idempotency-Key`，旧实例使用事件 UUID 辅助关联 | Push Hook、Merge Request Hook、Tag Push Hook、Release Hook 分别适配 |
| 通用 | Standard Webhooks 风格签名覆盖消息 ID、时间戳与原文 | 已签名消息 ID 标识递送，`subject_id` 与 `revision` 标识对象和修订 | 标准字段或有限字段映射提供版本、分支、tag、ref 和提交 |

GitHub 的 HMAC 覆盖正文。事件类型与正文结构交叉验证，业务去重使用事件对象与修订。GitLab Release action 从顶层 `action` 读取，MR action 从 `object_attributes.action` 读取。适配器以真实 Webhook 文档和脱敏夹具为准。 [GitHub 事件与正文](https://docs.github.com/en/webhooks/webhook-events-and-payloads) [GitHub 验签](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries) [GitLab 事件](https://docs.gitlab.com/user/project/integrations/webhook_events/)

GitLab 签名模式根据 `webhook-id`、`webhook-timestamp` 和原文验证 `webhook-signature`。旧实例配置 `X-Gitlab-Token` 模式，恒定时间比较密钥。认证模式由入口保存，签名失败进入认证失败结果。GitLab 新旧头兼容以实际支持版本的官方夹具验证。 [GitLab 请求头与签名](https://docs.gitlab.com/user/project/integrations/webhooks/)

### 四类事件合同

| 类型 | GitHub 来源 | GitLab 来源 | 动作与构建提交 |
| --- | --- | --- | --- |
| push | `push`，ref 为分支 | `Push Hook` | 创建、更新、删除，保存 before/after 与 forced。具有 after 提交的动作构建该提交 |
| PR/MR | `pull_request` | `Merge Request Hook` | 打开、重新打开、源码更新、转为就绪、关闭、合并及提供方支持的元数据动作。head 与 merge 提交分别保存 |
| tag | tag ref 的 `push`、`create`、`delete` | `Tag Push Hook` | 创建、更新、删除，保存完整 ref。优先采用事件对象 ID，否则首次解析固定 |
| release | `release` | `Release Hook` | 创建、发布、编辑、删除及提供方支持的状态动作，保存 Release 身份和 tag |

平台保存原始 action 与归一化 action。GitHub `closed` 配合 merged 状态归一化为关闭或合并。GitLab MR `update` 根据 `oldrev`、新提交与 changes 区分源码变化和元数据变化。事件选择器按提供方显示真实可用动作。

GitHub tag push 归入 tag。相同仓库与 tag 的 create、push 在目标提交一致时合并业务触发。缺少目标提交的 create 在后台解析并持久固定后完成去重，正文摘要保持接收审计身份。

删除分支、tag 或外部 Release 的规则显式选择可用源码。可以选择事件保留的 before 提交或配置的固定 ref，并在预览中展示。源码信息不足时保存 `source_unavailable`。PR/MR 的合并动作要求得到真实合并结果 SHA，尚未取得时进入等待补充状态。

### 匹配条件与组合

一条规则内的条件按 AND 组合，同一包含列表按 OR 组合，排除列表命中即排除。多条规则各自计算结果。配置预览逐项显示命中值、失败条件和缺失字段。

| 条件 | 适用事件 | 语义 |
| --- | --- | --- |
| 提供方、仓库、类型、动作 | 全部 | 精确匹配管理员配置的身份与动作集合 |
| 分支 | push | 对 `refs/heads/` 后的完整名称作精确或 glob 匹配 |
| 源分支与目标分支 | PR/MR | 两组条件独立计算，保留源与目标仓库身份 |
| tag | tag、release | 对完整 tag 名称作精确或 glob 匹配 |
| 路径 | push、PR/MR | 从完整变更集选择路径，满足 include 且未被 exclude 排除的任一路径命中 |
| 草稿、合并状态、预发布状态 | PR/MR、release | 使用明确布尔值，缺失字段记为未知 |
| PR/MR 标签 | PR/MR | 显式选择任一或全部包含，排除列表优先 |
| 来源仓库 | PR/MR | 同仓库或项目授权的跨仓库来源绑定 |

glob 采用大小写敏感的整字符串匹配。`*` 匹配单层，`**` 跨层，`?` 匹配一个非分隔字符。分支、tag 和路径均保留 `/`。路径使用仓库相对 POSIX 格式，新增、修改、删除及重命名前后路径均参与判断。字段未提供时返回 `condition_unknown`，保存失败条件及可补充的证据。

变更路径须标明完整性。push 比较事件 before/after，分支创建从空树比较到 after，分支删除从 before 比较到空树。PR/MR 在固定的 base/head 上计算 merge-base 到 head 的差异。正文截断或缺少路径时，后台通过受权 Source Preparer 的有界 `event_diff` 任务计算差异，固定仓库、提交和结果摘要。任务所需迁移、协议与调度接线纳入 U1、U3、U4。

PR/MR 事件缺少 base SHA 时，证据任务首次解析目标分支并保存 `base_resolution=at_first_evidence`、解析时间与提交。head 继续使用事件提供的 SHA。预览和事件详情显示该补充时点。跨仓库比较要求源与目标仓库均具有项目授权绑定。

已取得任一合格路径可证明命中。只有完整变更集才能证明路径未命中。缺失提交、差异超限或准备失败保存 `condition_unknown`，允许修复后重新匹配。配置页面展示启用路径过滤所需的仓库读取授权。

### 归一化合同

归一化事件保存 schema_version、provider、delivery_id、event_type、原始与归一化 action、provider_instance、repository_id、subject_id、revision、ref、before/after、tag、version、source_ref 和 expected_commit。PR/MR 另存编号、源/目标仓库与分支、base/head/merge SHA、草稿与合并状态、标签。路径保存完整性、差异提交与结果摘要。保留发生时间、接收时间和正文摘要，规则映射结果绑定修订。

仓库身份以入口绑定的可信实例与稳定 ID 为准。仓库 URL 从当前项目配置及已保存绑定取得。GitHub Enterprise 和自托管 GitLab 的实例地址由管理员配置。项目仓库身份改变时，旧入口进入需要重新绑定的状态。

通用入口提供四类事件的标准 JSON 字段。高级映射使用有限 JSON Pointer 提取类型、动作、对象、修订、版本、分支、tag、ref 和 commit。标签和路径允许有界字符串数组，布尔条件接受明确布尔值。其余字段接受有界标量。映射失败保存具体字段错误。业务身份提取在首次成功触发后固定。构建目标、凭据和参数来源为项目规则模板。

### 版本生成与取得

| 策略 | 适用场景 | 示例 |
| --- | --- | --- |
| 固定版本 | 指定草稿版本持续接收 push 或 PR/MR 构建 | `1.3.0-dev` |
| 事件字段与前缀提取 | tag、release、带版本号分支和通用事件 | `v1.2.3` 移除 `v` 得到 `1.2.3` |
| SemVer 模板 | 每提交或每 PR/MR 修订独立版本 | `1.3.0-pr.{pr_number}.g{commit_sha}` |

模板只允许已定义的 tag_version、branch_version、pr_number 和完整 commit_sha。分支版本按项目配置提取前缀，再通过平台版本校验。模板展开必须满足平台现有 SemVer、大小写和 100 ASCII 字节限制，预览展示最终值。未配置版本策略的 push 与 PR/MR 规则保存时返回配置错误。模板依赖首次解析的提交时，先固定该提交，再保存生成版本及业务身份供后续重投复用。

合法版本在事务内按 `(project_id, version)` 取得。存在草稿时创建本次 Build，缺失时创建说明为空的草稿版本并继续。版本、Build、SourceTask、触发结果和审计一起提交，任一步失败回滚本次新建版本。已封存版本保存 `release_sealed`。

### 匹配顺序

1. 核对入口、项目、提供方实例和仓库身份。
2. 选择接收时启用的规则修订，匹配事件类型、动作和该项目的全部条件。
3. 按固定版本、字段提取或 SemVer 模板计算目标版本。
4. 使用平台现有 SemVer 校验器，保留大小写与预发布部分。
5. 按 `(project_id, version)` 复用或创建唯一 Release。
6. 核对当前 Release 状态、资源授权与构建准入，原子提交版本和构建。

规则预览展示原事件、逐项条件结果、生成版本、版本复用或创建动作及构建目标。预览返回纯结果。格式错误返回 `invalid_version`，未选动作返回 `event_not_selected`，条件未命中返回 `condition_not_matched`，字段或差异未知返回 `condition_unknown`，封存版本返回 `release_sealed`。

### 源码固定时点

push 构建事件的 after SHA，PR/MR 默认构建事件 head SHA。合并动作构建事件确认的 merge SHA。源码引用与用于展示的分支、tag 分别保存。后台执行时读取这些固定提交，分支后续变化保留为新事件。

事件包含完整 commit 时，SourceTask 解析该提交并验证最终根 OID。tag 事件区分 tag 对象 ID 和剥离后的 commit。只有 tag 名称的 tag/release 事件由首次解析固定根提交，并保存 `source_resolution=at_first_pin`。GitHub Release 的 `target_commitish` 作为来源信息保存。

事件接收与首次 pin 之间的 tag 移动会影响只有 tag 的事件。界面展示接收时间、首次 pin 时间、原始 tag 与最终 SHA。提供方给出期望提交时，移动 tag 产生明确的来源不一致失败。执行重试继续读取已固定清单。

PR/MR 记录来源仓库 ID。跨仓库事件要求项目配置中具有对应仓库、凭据来源和可用 ref 的授权绑定，使用该绑定生成构建源码快照。缺少绑定保存 `source_not_authorized`。来源参数由服务端匹配绑定后生成。不同仓库之间的凭据按既有 origin 约束隔离。

## 持久数据与幂等合同

### 数据职责

| 记录 | 责任与约束 |
| --- | --- |
| `webhook_endpoints` | 租户、项目、提供方、可信实例、仓库身份、认证模式、密文、启用状态、授权管理员和绑定 generation |
| `build_trigger_rules` | 项目内稳定逻辑规则 ID、入口、四类事件选择、匹配条件、版本策略、构建模板及当前修订 |
| `build_trigger_rule_revisions` | 不可变规则内容，支撑接收快照、排队消费与历史审阅 |
| `webhook_deliveries` | 去重接收、归一化内容、原文摘要、验签结果、接收时间、待处理状态和租约 |
| `build_trigger_runs` | 每条规则的条件结果、证据引用、目标版本、版本创建或复用结果、Build、业务身份及执行代次 |

均使用租户与项目约束。新迁移追加到当前迁移列表，实施时核对 `0025` 后的最新序号。引用当前版本和构建时保留现有外键与删除策略。

配置分别保存仓库绑定 generation、授权 generation 和密钥版本。仓库重绑定及管理员转交使旧待执行授权失效。密钥轮换更新验签材料，已验签事件继续读取原接收证明。接收记录保存当时的绑定与授权代次，成功业务唯一键保持稳定。

路径补充使用可关联触发记录的 SourceTask purpose。现有 purpose 约束为 resolve/refs，追加迁移、DTO 和临时任务协议同步增加 event_diff。任务仅获得本次项目授权的仓库读取材料，回执绑定入口、事件提交范围、任务 UID 与消费代次。

### 两层去重

- 接收层优先使用入口与稳定消息 ID。GitHub 同时按入口与正文摘要识别仅修改未签名递送头的重放。旧 GitLab 缺少稳定消息 ID 时使用入口、事件类型、正文摘要。
- 相同消息 ID 携带不同正文摘要时记录 `delivery_conflict`，拒绝替换原记录。
- 业务层使用项目、逻辑规则 ID、绑定仓库身份和下表事件键建立成功触发唯一约束。规则修订与计算得到的目标版本作为结果快照。
- 规则修订和入口密钥轮换沿用逻辑规则 ID。修改规则后重放仍查询原成功 Build。
- 两条独立启用规则可以各创建一次构建。配置预览展示重叠规则，避免对触发次数产生误解。
- `build_trigger_runs` 可以保存多个无副作用尝试。只有一次尝试可以成功占用该业务身份并绑定 Build。

| 类型 | 业务事件键 | 后续事件的构建语义 |
| --- | --- | --- |
| push | 完整分支 ref、before、after 和归一化动作 | 新 after 或不同提交转换分别触发，重投关联原 Build |
| PR/MR | 目标仓库、对象编号、动作、head SHA、base SHA 和影响规则匹配的状态摘要 | 新提交和选中状态变化独立触发，正文更新时间只作审计 |
| tag | 完整 tag ref、归一化动作、固定 tag 对象与提交身份 | create/push 创建合并一次，同 tag 指向新对象时按更新事件触发 |
| release | 外部 Release ID，兼容 GitLab 使用固定实例与项目 ID、tag | 同规则对该外部 Release 自动构建一次，后续选中动作关联原 Build |
| 通用 | 标准事件按对应类型计算，扩展事件采用 `subject_id`、`revision` 和动作 | 发送方提供稳定对象与修订，配置预览展示业务键 |

PR/MR 状态摘要使用已选条件和动作涉及的标签、草稿及合并状态。规则编辑沿用该规则首次启用的业务键结构。事件记录保存规范化身份，重新匹配读取原身份。PR/MR 的分支关系变化和源码变化使用事件保存的 base/head。

版本取得前先查询该业务事件已有的成功结果。最终事务再次遇到成功业务键冲突时回滚整个事务，再读取原 Build 与版本。规则版本策略变更后的重投沿用原成功结果，临时创建的版本随冲突事务回滚。

同时启用 tag 和 release 规则时，两条规则各有独立业务身份。预览与保存确认展示这种重叠及预期构建次数。

### 事务与租约

沿用短租约领取与 `SKIP LOCKED`。领取提交后执行解析和当前授权查询。写入最终结果时复核租约代次、规则、入口、授权和 Release 锁。

提取 `create_release` 与 `create_release_build` 的事务内核心。手动入口和事件入口共用版本、目标、模型、设备、文件名和源码快照校验。事件路径将缺失版本创建、成功唯一性、Build、SourceTask 和审计放入同一事务。失败事务回滚后保留可重试接收记录。

当前构建和发布路径先锁 Release，再由 `require_active_project` 取得租户与项目共享锁。新事件路径先以项目与目标版本键串行化版本取得。存在时锁定该 Release，缺失时尝试插入并锁定。与手动创建竞争时由版本唯一约束仲裁，冲突后锁定获胜版本。

取得 Release 后按现有顺序复核租户与项目，再锁入口、规则和触发结果，最后创建 Build 与 SourceTask。版本预插入在最终事务内，授权复验或构建校验失败回滚该插入。配置写入继续先锁租户与项目，再锁入口和规则，并在事务内结束。

租约领取在独立短事务结束。无合法目标版本的结果按租户、项目、入口、规则和结果顺序写入。配置、领取与无合法目标结果事务的后续步骤局限于本组记录。条件齐备后开始版本与构建事务，重新核对规则修订、授权代次与租约。数据库约束解决业务键冲突，冲突后读取已有成功结果。版本插入的外键和准入触发器锁纳入并发测试。

### 结果、恢复与保留

| 场景 | 持久结果与恢复 |
| --- | --- |
| 已接收，尚未消费 | `queued`，后台补偿领取 |
| 事件与版本命中 | `triggered`，返回并展示 Build ID |
| 版本缺失且创建成功 | 同一 `triggered` 结果标明 `version_created=true` 与 Release ID |
| 业务触发已存在 | `already_triggered`，关联原 Build |
| 条件缺少字段或路径证据 | `condition_unknown` 或 `waiting_evidence`，保存原因与补充任务 |
| 来源缺失或未授权 | `source_unavailable` 或 `source_not_authorized`，展示项目配置需要补充的绑定 |
| 未匹配、输入错误、封存 | 保存具体原因，显示重新匹配是否可用 |
| 数据库瞬时失败或消费进程退出 | 租约到期后重领，沿用事件与业务身份 |
| 模型、设备授权或仓库绑定不可用 | 保存 `configuration_blocked`，修复后由管理员重新匹配 |
| 入口、规则停用或授权管理员失去管理权限 | 保存 `authorization_revoked`，停止创建构建 |
| 规则内容在排队期间变化 | 保存 `rule_changed`，展示原修订与当前修订，显式重新匹配选择当前修订 |
| 消费结果提交后回执丢失 | 重领读取原成功结果与原 Build |

重新匹配针对选定规则，要求当前项目管理员 Session、CSRF 与幂等键。已有成功 Build 时返回已有结果。尚未创建 Build 时，界面确认使用的当前规则修订，并保存新的尝试。构建执行失败后的操作沿用已有 Job 重试与固定源码合同。

建议原始正文加密保存 7 天，归一化事件与失败详情保存 90 天。成功触发唯一性、来源摘要与 Build 关联随项目保留。后台分批清理已终态原文，待处理事件保留至确定结果。验签失败仅记录有界原因与摘要。Secret Token、签名头、Cookie 和 Authorization 排除在持久日志之外。

同一事件与同一规则修订重复计算得到相同结果。使用新修订重新匹配时优先读取保存的基础字段。通用映射需要其他字段时读取仍在保留期的加密原文。材料已清理则返回 `replay_material_expired`，界面说明缺失字段与原文清理时间。

GitHub 失败递送需要发送方显式重投或自动化补投。设置页面显示该行为，并提供事件接收健康信息。持久接收保障从成功提交回执开始计算。 [GitHub 失败递送](https://docs.github.com/en/webhooks/using-webhooks/handling-failed-webhook-deliveries)

## 授权与运行边界

- 项目管理员通过当前 Session 创建、编辑、轮换和停用入口及规则。写接口复用 CSRF、`lock_project_admin` 和版本冲突检查。
- 自动化授权绑定配置管理员。消费时复核当前项目管理、版本创建与构建权限，以及租户状态、项目状态与资源授权。管理员转交触发器时产生新授权 generation 和审计。
- 当前项目管理员可以接管已失权管理员的触发器。接管确认展示当前授权人和受影响待处理事件，随后更新授权代次。旧事件需由管理员选择当前授权重新匹配。
- 自动构建保存 `trigger_run_id`，`requested_by` 使用现有可空字段，授权来源另存配置管理员 ID。界面显示 Webhook 来源和授权管理员。
- 秘密使用 `crypto::seal_context`，上下文包含入口身份。新建和轮换响应一次性显示，普通查询返回公开元数据。
- 每次递送均通过当前有效认证材料验证。签名模式对新消息默认检查五分钟时钟窗口，已验签接收记录在签名与正文摘要验证后可返回原回执。GitHub 与旧式 GitLab 依赖长期业务去重约束重放副作用。
- 外部名称、说明和链接作为不可信文本展示。链接限定已配置实例和允许的 HTTP(S) 地址。网络请求目标来自绑定配置。
- 入口具有项目与租户级待处理数量和字节配额。超过容量时返回 `429`，保留确定的错误码与重试提示。缺失版本创建计入现有项目资源准入，事件配额同时限制自动创建速率。

现有维护接单开关位于 Gateway。新增 Control 的事件消费暂停配置，由同一 Helm `gateway.buildAdmissionPaused` 渲染。开启时继续持久接收，消费记录处于 `waiting_admission`。运维先在当前兼容镜像上滚动全部 Gateway 和 Control，确认两侧暂停生效后开始排空与升级。恢复时读回全部副本配置，再释放排队事件。

## 实施单元

U1 定义存储契约。U2 和 U3 可在契约确定后分别推进，U4 汇合入口与适配器，U5 完成构建事务，U6 完成控制台闭环，U7 验证部署组合。

```mermaid
flowchart TB
    U1[U1 存储契约] --> U2[U2 接收链路]
    U1 --> U3[U3 事件适配]
    U2 --> U4[U4 匹配与消费]
    U3 --> U4
    U4 --> U5[U5 构建事务]
    U5 --> U6[U6 控制台]
    U6 --> U7[U7 组合验收]
    U2 --> U7
```

### U1 持久接收、规则修订与业务关联

- [ ] 建立入口、规则、不可变修订、接收记录和触发结果。
- **需求**。R1、R3、R6、R7、R9。
- **依赖**。当前迁移与租户删除合同。
- **文件**。新增 `crates/control-plane/src/store/build_triggers.rs` 与按职责拆分的 `crates/control-plane/src/store/build_triggers/`。修改 `crates/control-plane/src/store/{mod,models,dto,projects,sources}.rs`、源码任务协议与追加迁移。新增 `crates/control-plane/tests/database/build_trigger_storage.rs`，接入 `crates/control-plane/tests/database.rs`。
- **做法**。使用 Toasty 和当前 SQL 边界，复用凭据加密、generation、分页与事务约束。先建立唯一性，再接入消费副作用。
- **测试场景**。两租户同版本相互隔离。项目普通配置修改保留触发规则。两副本同时插入同消息得到同接收 ID。相同消息 ID 与不同正文冲突。修改规则保留历史修订。event_diff 任务与触发记录归属一致。事务回滚留下零个新版本与 Build。旧数据升级后手动构建可用。
- **验收**。真实 PostgreSQL 验证唯一性与外键，迁移可在有历史 Build 的数据库追加执行。

### U2 Gateway 统一入口与 Control 验签接收

- [ ] 接通公开入口、有界内部封套和提交后回执。
- **需求**。R1、R2、R6。
- **依赖**。U1 的接收存储合同。
- **文件**。新增 `crates/gateway/src/webhooks.rs`、`crates/control-plane/src/api/webhook_ingress.rs`。修改两侧模块入口、`crates/gateway/src/config.rs` 与内部认证复用点。新增 `crates/control-plane/tests/database/webhook_ingress.rs`，扩展网关过滤测试。
- **做法**。复用 Registry 的正文上限与固定后端模式。Control 在 JSON 解析前验签，接收提交使用业务持久事务。
- **测试场景**。官方 GitHub HMAC 样本与 Unicode 正文通过。ping 已接收且记录事件类型。字节变化、缺签名、旧式令牌错误和重复认证头被拒绝。相同消息 ID 与正文摘要搭配错误签名仍返回认证失败。分块正文超限返回 `413`。伪造内部身份头失效。Control 已提交但断开连接时重投返回原接收 ID。内存许可等待耗尽总期限。
- **验收**。真实 HTTP/TLS 夹具读回同一原始字节，只有数据库提交后出现成功回执。

### U3 提供方适配、四类事件条件与版本生成

- [ ] 归一化提供方事件并生成确定的版本匹配输入。
- **需求**。R1、R3、R4。
- **依赖**。U1 的归一化事件合同。
- **文件**。新增 `crates/control-plane/src/build_triggers/{mod,github,gitlab,generic,mapping,conditions}.rs` 与同目录测试文件。新增 `crates/control-plane/tests/fixtures/webhooks/` 官方脱敏夹具及模块地图。新增 `crates/source-preparer/tests/event_diff.rs`，扩展 `crates/source-preparer/src/task.rs` 与对应任务模块。
- **做法**。GitHub/GitLab 显式适配 push、PR/MR、tag 和 release。实现条件组合、glob、SemVer 模板与字段映射。Source Preparer 在后台按固定提交计算路径差异。
- **测试场景**。`v1.2.3` 映射成功，非法前缀与超长模板失败。push 分支与路径组合、PR 源/目标分支和标签组合、草稿转就绪、GitHub 合并与关闭区分、GitLab MR update 源码与元数据区分均有夹具。tag create/push 合并一次，tag 更新保留新对象身份。路径截断、重命名、删除、空树、缺失旧提交返回确定结果。通用布尔、数组和标量类型按字段验证，未知字段条件可追溯。
- **验收**。同一原始事件在同一规则修订下生成相同身份与版本，来源字段可完整追溯。新修订重新匹配保留独立的结果和原因。

### U4 规则 API、多副本消费与重新匹配

- [ ] 提供配置、管理员接管、事件查询、预览和受权重新匹配。
- **需求**。R3、R4、R6、R7、R8、R9。
- **依赖**。U1、U2、U3。
- **文件**。新增 `crates/control-plane/src/api/build_triggers.rs` 与 `crates/control-plane/src/build_triggers/worker.rs`。修改 `crates/control-plane/src/api/{mod,projects}.rs`、`crates/control-plane/src/main.rs`、SourceTask 调度接线和存储实现。新增 `crates/control-plane/tests/database/build_trigger_matching.rs`。
- **做法**。项目配置 API 提供规则编辑、预览和修订冲突检测。后台沿用租约、generation、NOTIFY 和补偿循环，调度缺失条件证据。预览显示预计创建或复用的版本。重新匹配保存明确的操作者与规则修订。
- **测试场景**。四类事件按项目配置命中或给出具体条件原因。版本缺失预览显示将创建。预览与匹配条件未知均保留证据来源。event_diff 完成唤醒原触发记录。规则编辑得到 `rule_changed`。撤销管理员、停用入口、归档项目后消费停止。新管理员接管后可显式重新匹配，旧授权代次写回失败。原文过期显示材料过期。跨项目配置覆盖被拒绝。重复前台提交返回同一操作结果。
- **验收**。事件从接收到匹配终态可通过 API 查询，每种无构建结果均有稳定原因码。

### U5 原子取得版本、创建构建与固定源码

- [ ] 将缺失版本创建、唯一业务触发与 Build、SourceTask 原子连接。
- **需求**。R5、R6、R7。
- **依赖**。U4。
- **文件**。修改 `crates/control-plane/src/store/{releases,sources,build_activity}.rs`、`crates/control-plane/src/api/releases.rs`，必要时更新 `crates/source-preparer/src/task.rs` 的期望提交校验。新增 `crates/control-plane/tests/database/build_trigger_execution.rs`，扩展 `crates/control-plane/src/store/{releases_tests,sources_tests}.rs`。
- **做法**。提取版本和构建事务内创建核心。版本取得、成功触发、Build、SourceTask 和审计同事务提交。push/PR 固定事件 SHA，跨仓库源码从项目授权绑定快照。
- **测试场景**。同事件两副本只产生一个版本与一个 Build。不同提交命中同版本产生一个版本和各自的 Build。手动与自动同时创建同版本复用唯一结果。构建输入非法时新版本回滚。已发布版本得到封存结果。规则版本策略变更或密钥轮换后重投关联原 Build，新增候选版本随冲突事务回滚。消费与配置编辑、接管、手动构建、发布和租约回收并发保持锁序。push 连续提交和乱序到达分别固定各自 SHA。fork PR 有绑定成功、缺绑定拒绝、凭据 origin 不符拒绝。tag 首次 pin 后移动，执行重试使用原清单。设备离线且授权存在时保留排队。
- **验收**。自动与手动构建通过相同目标、模型、设备和版本状态校验。来源、构建输入与固定清单可读回。

### U6 项目集成设置与构建来源展示

- [ ] 提供入口、规则模板、事件记录与构建来源的完整操作链路。
- **需求**。R3、R4、R8、R9。
- **依赖**。U4 的 API 合同与 U5 的构建投影。
- **文件**。新增 `web/src/components/build-triggers.tsx`、`web/src/components/webhook-events.tsx`、`web/src/lib/build-trigger-types.ts`。修改 `web/src/components/{workspace-management,project-general,release-detail,build-detail}.tsx`、`web/src/lib/{workspace-navigation,routes,types}.ts`、共享 API 与中英文消息。新增 `web/tests/ui/build-triggers.spec.ts`。
- **做法**。“项目设置 → 构建触发”编辑四类事件、动作、条件、版本策略及构建模板。切换类型保留该类型草稿。预览逐项解释匹配，展示最终版本及创建或复用。接收列表汇总各规则结果，详情列出规则、条件、修订、原因和 Build 链接。提供管理员接管和指定规则重新匹配。
- **测试场景**。管理员分别配置 push、PR/MR、tag 和 release，保存后刷新读回同一项目配置。缺少版本策略和未知条件显示字段错误。样本预览零写入，新版本实际触发后可导航到版本和 Build。一个事件两规则分别成功和条件未命中时汇总准确。并发编辑检测修订冲突。项目普通配置编辑保留规则。秘密、权限、接管、草稿、移动视口、键盘与双语按现有交互合同验证。
- **验收**。通过实际浏览器完成配置到事件再到版本构建的操作，验证顶部 notify、首读骨架、自定义下拉与草稿保护。

### U7 部署接线、故障验证与文档闭环

- [ ] 完成组合环境验证、暂停恢复、容量预算与文档导航。
- **需求**。R1、R2、R5–R8。
- **依赖**。U2、U5、U6。
- **文件**。修改 `charts/artifactory/values.yaml`、`charts/artifactory/templates/{gateway,control-plane}.yaml`、`compose.yaml`、`scripts/local_gateway.py` 和 `scripts/test_local_gateway.py`。新增 `tests/webhooks/` 及 `tests/webhooks/{gateway,run}.py`。新增 `docs/build-triggers.md`，更新 `docs/api.md`、`docs/release-delivery.md`、`docs/helm.md`、`docs/workspaces.md`、`docs/SUMMARY.md` 与各级地图。
- **做法**。同一维护开关同时暂停 Gateway 手动接单与 Control 自动消费。首次升级按默认停用入口发布，随后配置试点项目。原始正文和日志使用私有脱敏证据。
- **测试场景**。双 Gateway 与三 Control 并发重投、提交后丢回执、消费进程强退、业务库短断、NOTIFY 丢失、暂停后接收、恢复后单次构建。临时仓库验证四类事件、路径差异、annotated tag 和移动 tag。实际 GitHub、目标自托管 GitLab 与通用发送方分别完成真实接收、缺失版本创建和构建，记录提供方版本和认证模式。
- **验收**。读回接收 ID、规则修订、Release ID、Build ID、固定 SHA 与构建终态。量化回执分位数、待处理年龄、内存和数据库池等待。Kubernetes 1.28 模板验证与真实目标环境验证各保存证据。

## 系统影响与上线顺序

Gateway 新增有界缓冲路径，Control 新增项目规则消费与版本构建事务，PostgreSQL 新增持久接收与唯一性约束，Web 新增项目配置及来源投影。SourceTask 负责 Git 解析、事件差异证据和固定源码，原生和 OCI 执行通过同一 Build 合同进入。

1. 追加兼容迁移，部署支持新合同的 Control。所有新入口初始停用。
2. 部署支持公开事件路径的 Gateway 与对应 Web，验证内部路径隔离、限额和回执。
3. 配置一个试点项目，保存真实提供方事件和故障恢复证据。
4. 按项目启用规则，观察积压、匹配原因、构建次数与配置错误。
5. 故障时停用入口或暂停自动消费，保留已提交事件与 Build。修复兼容版本后按同一业务身份恢复。

升级与恢复使用当前追加迁移机制。已产生触发构建后，回退方案需要保留对应构建来源与幂等记录的兼容读取能力。

### 可观测指标

记录接收成功、认证失败、超限、待处理数量与最老年龄、证据等待、消费时延、匹配结果、业务去重、版本创建或复用、创建构建、租约回收和暂停积压。指标标签限于提供方、事件类型、结果与状态，项目和外部对象身份放入授权查询与审计。

### 实施阶段核对项

- 核对 GitHub/GitLab 当前部署版本、四类 Webhook 的原始动作、签名模式和字段。配置页准确列出支持组合。
- 确认公开 Webhook 地址与反向代理正文上限，验证 8 秒总回执预算。
- 依据隔离压测确认初始配额、保留天数和租约期限，配置文档记录最终数值。
- 用历史数据库验证追加迁移及项目删除语义，成功唯一性记录随项目保留。
- 检查新增业务文件 L3、模块成员 L2 与根项目地图 L1。按职责拆分文件，使单文件保持在 800 行以内。

## 参考资料

- 版本、构建、固定源码与交付合同。 [项目版本交付](../release-delivery.md)
- 持久命令、租约、事务与定时补偿。 [Control 多副本](../control-ha.md)
- 管理员授权、密钥轮换与现有集成入口。 [通知集成](../notifications.md)
- 项目权限与工作空间生命周期。 [多租户](../workspace-access.md) [工作空间](../workspaces.md)
- GitHub 原文 HMAC、push、PR、tag 和 release 正文。 [验签](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries) [事件目录](https://docs.github.com/en/webhooks/webhook-events-and-payloads)
- GitHub 接收失败与发送方补投。 [失败递送](https://docs.github.com/en/webhooks/using-webhooks/handling-failed-webhook-deliveries)
- GitLab Push、Merge Request、Tag Push、Release Hook 与认证模式。 [事件](https://docs.gitlab.com/user/project/integrations/webhook_events/) [请求与签名](https://docs.gitlab.com/user/project/integrations/webhooks/)
