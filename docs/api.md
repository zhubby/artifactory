<!--
[INPUT]: 当前 HTTP 路由、账户凭据、模型能力和项目授权。
[OUTPUT]: 定义交付历史分页、规划交互、个人令牌、节点与凭据、设备 ACP、双模式镜像构建及诊断契约。
[POS]: 控制台与外部集成共用的 HTTP 契约入口。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->
# HTTP API v1

统一前缀 `/api/v1`。生产网关将 `/api/*` 直接转给控制平面；开发控制台可使用同源代理。JSON 错误形态为 `{"error":"..."}`；401 未登录、403 禁止、404 不存在、409 冲突、400 参数错误；无效 JSON / schema 由 Axum 返回 4xx。

## 身份与权限

- `POST /auth/login`：`{username,password}`，设置 HttpOnly / SameSite=Strict cookie，生产添加 Secure。
- `GET /auth/config`：无需登录，返回 `{registration_enabled}`；响应禁止缓存。
- `POST /auth/register`：无需登录，仅接受 `{username,password}`，用户名去除首尾空白后为 1–100 UTF-8 字节，区分大小写且不能包含 NUL；密码为 12–256 UTF-8 字节。未知字段（包括 `role`、确认密码）被拒绝。新账号是独立全局身份，没有工作空间或项目权限，需要创建工作空间或接受邀请。
- 注册成功返回 `201 {id,username,display_name}`，创建与登录相同的 24 小时会话。用户、会话与 `user_registered` 审计原子提交；密码仅以 Argon2 哈希保存。无效输入返回 `400`，注册关闭或 CSRF 不符合要求返回 `403`，用户名冲突返回 `409`。
- 注册在参数校验后、密码哈希前消耗限流额度：每实例滚动 5 分钟最多受理 10 次有效格式的尝试，重复用户名和后续失败也消耗额度；额度持久化在 `registration_attempt` 审计中，通过数据库事务锁防止并发越限。超限返回 `429` 和 `Retry-After`（秒）；重启不会重置额度，其他接口和登录限流不受影响。
- `GET /auth/me` 返回 `{id,username,display_name}`；`PATCH /auth/me` 接收 `{display_name}`，去除首尾空白后为 1–100 个字符，用户名不可修改。仅 Session，账号接口不依赖工作空间 header。
- `POST /auth/password` 接收 `{current_password,new_password}`，新密码为 12–256 UTF-8 字节。当前密码错误返回 `400`，不会注销当前会话；成功返回 `{ok:true}` 并注销账号全部会话。密码校验尝试按账号持久化限流，5 分钟最多 10 次，超限 `429`。登录和改密原子复核已验证的密码哈希，阻止旧凭据会话竞态。
- `POST /auth/logout` 注销当前 Session。
- Cookie 写请求需要 `x-artifactory-csrf: 1`，有 Origin 时必须精确匹配 `ARTIFACTORY_PUBLIC_URL`。Bearer Token 不使用 cookie 身份。
- 业务请求必须携带 `X-Artifactory-Workspace`，工作空间所有者和管理员管理共享配置；普通成员按项目 admin/operator/viewer 授权。工作空间生命周期仅所有者可操作，项目生命周期允许项目管理员。账号历史角色不授予跨工作空间权限。
- 个人访问令牌归属账户。Bearer 请求使用 `X-Artifactory-Workspace` 指定工作空间。读取、构建和发布根据账户当前的成员资格及项目角色授权。账号安全、令牌管理、管理 API 和设备终端要求登录 Session。
- session 有效期 24 小时；Token 有效期 1 到 365 天。登录失败按账号持久化限流，反向代理仍应部署连接 / IP 级保护。

## 资源

| 方法 / 路径 | 输入 / 说明 |
|---|---|
| `GET /overview` | 概览统计，仅会话 |
| `GET /dashboard` | 完整窗口的构建统计和近期活动；仅会话，参数与口径见下文 |
| `GET /builds/{id}/activity` | 受权构建过程、源码诊断与安全规划摘要；最近 500 条事件 |
| `GET, POST /workspace/members` | 当前工作空间成员；添加已有账号 `{username,role}`，不创建全局账号 |
| `GET, PATCH /workspace` | 读取工作空间上下文；PATCH `{name}` 改名并保持 slug |
| `GET /workspace/lifecycle`、`GET /projects/{id}/lifecycle` | 返回受影响项目、构建、制品和设备数量 |
| `POST /workspace/lifecycle`、`POST /projects/{id}/lifecycle` | `{action,idempotency_key,slug?,current_password?}`；action 为 archive/restore/delete，删除必填完整 slug 和当前密码，返回 `202` 操作记录 |
| `GET /operations`、`GET /operations/{id}` | 仅账号 Session，查询本人持久操作记录，无需工作空间 header |
| `POST /operations/{id}/cancel`、`POST /operations/{id}/retry` | 空对象；撤销排空等待，或重试失败步骤，返回操作记录 |
| `GET /auth/tokens` | 登录 Session，列出本人令牌的 `id,name,created_at,expires_at,revoked_at`，按创建时间倒序 |
| `POST /auth/tokens` | 登录 Session，接收 `{name,days}`，返回 `201 {id,token}` 和 `Cache-Control: no-store`。名称修剪后为 1–100 UTF-8 字节，有效期 1–365 天 |
| `DELETE /auth/tokens/{id}` | 登录 Session，幂等吊销本人令牌。成功返回 `200 {ok:true}`，他人或未知令牌返回 404 |
| `GET, POST /pools` | `node_count` 为授权设备记录总数。`visible_node_count` 为未吊销设备数。`online_count` 为其中在线的设备数。管理员可提交 `{name}` 创建节点池。 |
| `PATCH /pools/{id}` | 工作空间 owner/admin 会话；`{name}`，只更新池名称 |
| `DELETE /pools/{id}` | 工作空间 owner/admin 会话；删除无引用的非默认池，并撤销注册令牌 |
| `POST /enrollment-tokens` | `{pool_id}`，返回一次性令牌 |
| `GET, PATCH /system/node-installation` | `{device_endpoint,can_edit}`；PATCH 只接受 `{device_endpoint}`，仅全局系统管理员会话可写 |
| `GET /node-installation/options` | 工作空间管理员会话；公开设备地址和当前工作空间已导入版本的平台选项 |
| `POST /node-installation` | 工作空间管理员会话；`{pool_id,release_id,os,arch}`，返回一次性安装材料，禁止缓存 |
| `GET /node-installation/installer.sh`、`GET /node-installation/installer.ps1` | 无凭证的固定安装脚本；安装材料包含脚本 SHA-256 |
| `GET /nodes` | 可选 `pool_id` UUID 精确筛选。原生节点目录传入 `include_revoked=false`，在分页前排除吊销设备。返回 `acp_enabled`、实际能力、诊断、identity、slots、online 和 active_jobs。`identity.virtualization` 投影启动元数据中的非空虚拟化字符串，沿用身份摘要权限。完整 metadata 由详情接口读取。 |
| `GET /nodes/{id}/metadata` | viewer 会话；完整启动 metadata、startup_id、内容摘要与服务端接收时间 |
| `GET /nodes/{id}/telemetry` | viewer 会话；最新主机采样、fresh 与版本化清单 |
| `GET /nodes/{id}/inventory` | viewer 会话；最近 100 次清单观察，附 truncated |
| `GET /nodes/{id}/telemetry/history` | viewer 会话；主机时序，显式 from / to / resolution |
| `GET /attempts/{id}/telemetry` | 项目 read；构建资源时序，显式 from / to / resolution |
| `GET /attempts/{id}/processes` | 项目 read；托管进程明细，显式 from / to / resolution=raw |
| `PATCH /nodes/{id}` | `{draining,revoked,slots,labels,signing_profiles,pool_id}`；吊销不可逆 |
| `PATCH /nodes/{id}/name` | 仅工作空间 owner/admin 会话；`{name}`，成功返回 `{ok:true}`，只更新名称 |
| `PATCH /nodes/{id}/acp-policy` | 仅设备所在工作空间的 owner/admin 会话，接收并返回 `{"enabled":boolean}` |
| `GET, POST /credentials` | 创建 `{name,kind,username,secret,known_hosts,source_origin?}`。列表返回凭据摘要和可选的来源。 |
| `PATCH /credentials/{id}` | 当前工作空间 owner/admin 可通过 `{source_origin}` 设置凭据来源。同一来源可重复提交。变更已登记来源返回 `409`。 |
| `PUT /credentials/{id}` | 当前工作空间 owner/admin 会话提交 `{name,kind,source_origin,username?,secret?,known_hosts?}`。无服务器地址时用 `null`。来源与认证方式一致时，省略的认证字段保留原值。更改来源或认证方式时须提交新密钥，SSH 须同时提供 `known_hosts`。成功返回 `{ok:true}` 并写入审计。 |
| `DELETE /credentials/{id}` | 仅当前工作空间 owner/admin 会话。成功返回 `{ok:true}` 并写入审计。项目、构建或源码任务仍有引用时返回 `409`。 |
| `GET /storage-credentials` | 工作空间 owner/admin 会话。返回凭据 ID、名称、服务地址、区域、存储桶、状态和创建时间。 |
| `POST /storage-credentials` | 工作空间 owner/admin 会话。接收 `{name,endpoint,region,bucket,access_key_id,secret_access_key}`。服务地址接受 HTTP 或 HTTPS 来源。密钥加密保存。 |
| `PATCH /storage-credentials/{id}` | 工作空间 owner/admin 会话。接收完整连接信息。两项密钥可同时省略。变更服务地址或轮换密钥须同时提交两项密钥。 |
| `DELETE /storage-credentials/{id}` | 工作空间 owner/admin 会话。停用凭据，清除密钥，保留连接信息。 |
| `GET /audit` | 工作空间 owner/admin 会话。无查询参数时返回最近 200 条事件数组。有参数时按审计编号倒序分页，返回 `{items,total,actions,actors,resource_types}`。支持 `limit`（1–100，默认 20）、`offset`（默认 0）、`q`（名称、标识及操作码的文本搜索）、`action`、`actor`、`resource_type`、`days`（0 或省略时查询全部历史，1–3650 为最近天数）。事件附带 `actor_name`、`actor_type`、`resource_name`、`resource_type`。完整筛选选项按当前工作空间历史生成。 |
| `GET, POST /projects` | 创建 `{name,repository_url,credential_id,pool_ids,signing_profiles,model_profile_id?,build_context?,source_credentials?}` |
| `GET, PATCH /projects/{id}` | PATCH 使用完整项目设置，不是任意 JSON Patch |
| `GET /projects/{id}/build-platforms` | 项目 read；返回获授权且未吊销的原生设备平台及设备数量 |
| `GET, PUT /projects/{id}/build-triggers` | 项目 read/admin；保存 GitHub、GitLab 或通用 Webhook 入口、事件规则、版本策略和构建模板。PUT 使用 `revision` 做并发校验。 |
| `POST /projects/{id}/build-triggers/preview` | 项目 admin；提交归一化事件，返回条件结果、版本、创建/复用动作和源码引用。 |
| `GET /projects/{id}/events` | 项目 read；返回最近 100 条 Webhook 接收、处理状态和触发结果。历史保留 30 天。 |
| `POST /projects/{id}/events/{delivery}/retry` | 项目 admin；按当前启用配置重新排队已结束事件。 |
| `POST /projects/{id}/releases` | 项目 release；`{version,notes?}`，创建严格 SemVer 草稿 |
| `GET, POST /releases/{id}/builds` | 读取版本构建；创建需要 build 权限，接收 `{ref,goal,target_requirements,targets,parameters?}` |
| `PATCH /releases/{id}` | 项目 release；`{notes}`，各发布状态均可修改说明 |
| `GET /builds`、`GET /projects/{id}/builds` | 构建目录，支持交付历史分页及状态筛选 |
| `GET /builds/{id}` | 完整源码清单、当前计划 ID、修订次数、澄清、目标、设备 attempt、步骤、制品、镜像执行和发布记录 |
| `GET /builds/{id}/plans` | 不可变计划历史、规划运行、已确认统计与最新活动运行的安全实时摘要 |
| `GET /builds/{id}/planning/conversations` | 项目 read；按运行与 generation 返回会话摘要 |
| `GET /builds/{id}/planning/conversations/{run}/{generation}/messages` | 项目 read。按 `after` 和 `limit`（最多 100）返回消息及 `next_cursor`。传 `preview=true` 时，活动规划的末页可附带 `preview.text` 与 `preview.revision`。游标只统计已确认消息。 |
| `POST /builds/{id}/clarifications` | `{answer, run_id?}`，只在 needs_input 继续规划，沿用原源码与目标 |
| `POST /builds/{id}/planning/supplements` | 项目 build 权限。提交 `{run_id,message}`，返回新一轮的 `{run_id}`。 |
| `GET, POST /model-profiles` | 管理员；接口类型/地址/模型/密钥/parameters/enabled/is_default/max_calls/timeout_seconds |
| `PATCH, DELETE /model-profiles/{id}` | 更新增加配置版本；密钥空值保留原值，查询仅返回掩码 |
| `GET /model-options` | 操作者会话可读模型 ID、名称和 enabled，用于项目选择 |
| `POST /builds/{id}/cancel` | 空对象，停止队列和在途任务 |
| `POST /jobs/{id}/retry` | 空对象，仅失败 / lost / canceled 且尚未发布的 job |
| `POST /releases/{id}/publish` | 项目 release；`{build_id}`，按所选构建自己的源码与目标冻结一次完整成功构建，失败只重试相同交付 |
| `GET /builds/{id}/logs` | 静态历史日志；`attempt_id?`、`step?` 筛选，`before?` 向前翻页；返回 `{logs, next_before}`，每页最多 100 块，页内按 ID 升序；无更早日志时游标为 `null` |
| `GET /builds/{id}/events` | SSE `snapshot` / `log` / `complete`；`Last-Event-ID` 或 `?after=` 恢复日志；终态排空日志后发送包含最终详情的 `complete`，客户端停止重连 |
| `GET /artifacts` | 支持交付历史分页，不返回对象 key |
| `GET /artifacts/{id}/download` | 项目 read 权限后重定向到有期限的网关票据地址；不返回 S3 地址 |
| `GET /images` | 当前权限范围内的已验证镜像和 digest，支持交付历史分页 |
| `GET /image-builders/{name}?uid={uid}` | 项目 read；返回实例、`build_mode`、`control_aggregation`、构建池、当前 Pod、UID 绑定的日志执行及留存诊断。单节点多平台 Pod 和合并日志使用 `multi` 标识 |
| `GET /image-builder-pools` | 账户会话。系统管理员返回 `{can_edit:true,items}`。其他账户返回 `{can_edit:false,items:[]}` |
| `PATCH /image-builder-pools/{name}` | 系统管理员会话。提交 `{resource_version,max_active,max_per_project,resources}`。配置已变化时返回 `409` |
| `GET /image-executions/{id}/logs?after=0` | 项目 read；镜像日志，按返回 ID 继续读取 |
| `POST /image-executions/{id}/publish` | 项目 release；`{credential_id,repository}`；仅分发已发布版本选中的镜像，标签自动等于 Release 版本，拒绝 tags 字段 |
| `GET /projects/{id}/image-credentials` | 项目 read。返回凭据 ID、名称、类别、状态、仓库地址和创建时间等公开元数据。 |
| `POST /projects/{id}/image-credentials` | 项目 admin；`{kind:"registry",name,login:{endpoint,username,password}}` 或 `{kind:"secret",name,value}` |
| `PUT /projects/{id}/image-credentials/{credential}` | 项目 admin。提交 `{name,material?}` 修改启用凭据。仓库登录材料为 `{kind:"registry",username,password}`，构建秘密为 `{kind:"secret",value}`。省略 `material` 时保留认证材料。 |
| `DELETE /projects/{id}/image-credentials/{credential}` | 项目 admin；吊销凭据，不返回加密材料 |
| `GET /releases` | 可按项目过滤，按 SemVer 降序 |
| `GET /releases/{id}` | 版本号、版本说明、状态、构建数量与正式交付 |
| `GET /releases/{id}/manifest`、`GET /releases/{id}/checksums` | published 版本的命名交付清单与 SHA256SUMS |

创建工作空间和项目返回 `{id,slug}`，构建返回 `{id,number,project_slug}`；其他资源创建通常返回 `{id}`；Token 类创建还返回明文值；修改操作通常返回 `{ok:true}`。所有查询使用真实数据库，不返回演示对象。

项目的 `source_credentials` 接受多条 `{credential_id}`。每条凭据必须属于当前工作空间。接口兼容 `credential_id` 和历史的 `{repository_url,credential_id}` 仓库关联。

拉取先使用显式仓库关联，再按数组顺序使用来源匹配的凭据。身份验证失败时尝试下一条匹配的凭据。已登记的来源约束所有关联，按协议、主机和端口匹配。缺少 `source_origin` 时，类型匹配的凭据使用主仓库来源。没有适用凭据的同源子模块仍可继承父仓库凭据。

首次安装响应包含 `token`、`expires_at`、`device_endpoint`、`ca_pem`、`ca_sha256`、`version`、`os`、`arch`、`download_url`、`sha256`、`size`、`public_keys`、`installer_url` 和 `installer_sha256`。
版本与节点池必须属于当前工作空间。
控制平面准备完整安装材料后，才签发至多十五分钟的单次凭证。
凭证截止不晚于下载票据，数据库锁等待不延长有效时间。
设备公开地址保存在全局系统配置；修改它不修改实际网络入口或 TLS 证书。
`can_edit` 由账户的真实系统角色计算，不沿用工作空间角色。
安装流程与身份保护见 [安装并加入节点](node-installation.md)。

## 构建过程

在 `needs_input` 状态下，构建的 `clarification.question` 提供当前问题。
可选的 `choices` 包含 2 至 4 个候选答案。每项不超过 48 个 Unicode 码点。
具有构建权限的成员可在草稿版本中提交自由文本 `answer`。
回答不能为空白，最多 8,000 个 UTF-8 字节。
提交时回传 `clarification.run_id`。格式错误返回 400，轮次不符返回 409。
旧客户端仍可省略 `run_id`，此时只校验权限、版本和构建状态。

`GET /builds/{id}/activity` 复核当前工作空间及项目读取权限。
响应包含 `source`、`planning`、`events` 和 `truncated`。
`source` 返回源码状态、执行尝试、Pod 名称和安全失败分类。
`history_available=false` 表示没有保存详细源码动作。
旧构建保持原记录，不补造阶段时间或底层错误。
`planning` 沿用计划接口的安全投影与运行时降级规则。
补充要求时，使用 `planning.runs` 中当前主体运行的 `id`。
仅草稿版本、源码已固定且未取消的 `planning` 或 `replanning` 构建可用。
仅接受 `queued` 或 `leased` 状态的 `initial`、`revision`、`clarification` 运行。
`message` 不能为空白，最多 8,000 个 UTF-8 字节。
成功后结束指定运行，沿用源码和目标，再次调用模型。
轮次失效或版本已封存时返回 409。刷新状态后由用户决定是否重发。
`events` 按时间升序返回最近 500 条真实事件。
每条事件包含稳定标识、阶段、动作、当时状态和服务端时间。
执行记录保留尝试、计划和目标归属。
`truncated=true` 时，使用执行日志与 AI 审计读取各自详情。
响应不包含 Git stderr、凭据、代理地址或租约令牌。

## 交付历史分页

构建、原生制品和镜像目录共同支持 `project_id`。省略时限定当前工作空间可读项目。只传项目或不传查询参数时保留原有数组，最多返回最近 100 条。

传入任一分页、排序或筛选参数即返回 `{items,total,statuses}`。每页 `limit` 为 1–100，默认 20。`offset` 从 0 开始。`order` 取 `newest`（默认）或 `oldest`，按创建时间和 ID 同向排序。每次查询在同一快照内先筛选再分页。翻页期间新增或删除记录会移动偏移量。

`q` 为最长 512 字节的大小写不敏感文本。三类都检索版本和构建号。构建还检索源码引用、提交和状态。制品还检索交付名、路径、目标和 SHA-256。镜像还检索名称、仓库、目标和 digest。仅构建接受 `status` 精确筛选。构建的 `statuses` 覆盖所选授权范围内全部状态，其他目录返回空数组。

## 构建概览统计

`GET /dashboard?days=30&timezone=Asia/Shanghai&project_id={id}` 返回完整聚合。
`days` 只接受7、30、90，默认30。`timezone` 使用 PostgreSQL 支持的时区名称，默认UTC。
`project_id` 可省略；指定时复核项目读取权限。
所有数据同时限定当前工作空间和可见项目，包含保留的归档项目。

响应包含 `window`、`summary`、`daily`、`recent_projects` 和 `recent_builds`。
`window` 返回起止时间、天数、时区和生成时间。
窗口从所选时区今天前N−1天的零点开始，到同一数据库时钟的当前时刻结束。
`daily` 返回升序的自然日及零值桶。
各桶和摘要中的构建数按 `created_at` 归属，结果使用构建当前状态。
`failed` 合并失败和失联；取消单独计数，其他非终态归入 `ongoing`。
`success_rate` 为0到1的成功数／成功与失败数之和，无结果时为 `null`。
`median_turnaround_seconds` 只统计成功构建的完成时间减创建时间，中位数单位为秒；无样本时为 `null`。
`current_ongoing` 统计当前范围全部非终态，不限所选日期。

活跃项目数和近期活动按构建创建或最终完成时间判断。
`recent_projects` 每项目只出现一次，包含触发最近活动的 `last_build`。
两类近期列表均按活动时间倒序，最多5条，提供构建编号、Release归属与项目slug。
响应来自完整数据库聚合，独立于构建目录的页大小。
旧 `/overview` 继续保留原字段和Job计数语义。

遥测历史使用 ISO 8601 `from/to` 左闭右开区间，`resolution=raw|minute|hour`，默认 minute；单次范围分别限 6 小时、2 天、31 天，并受数据保留期约束。历史及清单查询返回 `{"samples":[],"truncated":false}`，结果超过行数或字节预算时标记截断。采集范围、未知值、权限和保留策略见 [时序观测](telemetry.md)。

## 模型协议与兼容参数

模型配置的 `api` 为 `openai-completions`、`openai-responses` 或 `anthropic-messages`。`model` 为供应商模型标识，允许任意非空名称，最多 200 UTF-8 字节。平台按协议和显式能力生成请求，不按模型名称推断能力。

`parameters` 支持 `thinking_level`、`max_tokens`、`context_window`、`temperature` 和 `requests_per_minute`。仅 `openai-completions` 额外接受可选对象 `compat`：

| 字段 | 字符串枚举 | 省略时默认值 |
|---|---|---|
| `parameters.compat.system_role` | `system`、`developer` | `system` |
| `parameters.compat.thinking_format` | `none`、`reasoning_effort`、`enable_thinking`、`thinking` | `none` |
| `parameters.compat.max_tokens_field` | `max_tokens`、`max_completion_tokens` | `max_tokens` |

空对象合法。`compat` 为 `null`、非对象、含未知键或非法枚举时返回 `400`。Responses 和 Anthropic Messages 即使收到空 `compat` 对象也返回 `400`。兼容参数不能覆盖模型端点或认证信息。

`system_role` 独立控制指令消息角色，`max_tokens_field` 指定输出上限字段。`thinking_format` 为 `none` 时不发送思考参数；其他值指定思考参数格式，级别由 `thinking_level` 决定。旧 Qwen 配置若需思考，显式设置 `{"thinking_level":"medium","compat":{"thinking_format":"enable_thinking"}}`，模型名称本身不启用思考。

`thinking_level=off` 时，`enable_thinking` 发送 `false`，`thinking` 发送 `{"type":"disabled"}`，`reasoning_effort` 不发送参数。其他级别分别发送 `true`、`{"type":"enabled"}` 或对应的推理级别。

## 原生目标设备准入

`GET /projects/{id}/build-platforms` 需要项目 read 权限，响应为数组：

```json
[{"os":"darwin","arch":"arm64","device_count":1,"online_count":1}]
```

条目按项目可使用且未吊销的设备分组。`linux`、`darwin` 和 `windows` 支持 `amd64`、`arm64`。`android` 支持 `arm64`。`device_count` 包含离线、忙碌和暂时排空设备。`online_count` 只统计心跳在 30 秒内、存在活动会话和连接所有者且证书有效的设备。没有对应设备的平台不返回条目。构建向导禁用缺设备的原生平台，并优先选择有在线设备的平台。

`POST /releases/{id}/builds` 在事务中逐一复核原生目标。项目没有获授权且未吊销的对应 OS/架构设备时返回 `400`，错误说明包含目标 key 和 OS/架构。此检查不要求设备当前空闲或在线；镜像目标不受此原生设备列表限制。

## 触发示例

```sh
curl --fail-with-body -X POST 'https://build.example.com/api/v1/projects/PROJECT_UUID/releases' \
  -H "Authorization: Bearer $ARTIFACTORY_API_TOKEN" \
  -H 'X-Artifactory-Workspace: WORKSPACE_UUID' \
  -H 'Content-Type: application/json' \
  --data '{"version":"1.2.3-rc.1","notes":"修复启动问题"}'
```

随后向 `/releases/RELEASE_UUID/builds` 提交 `{"ref":"main","goal":"Build and verify the CLI","targets":["cli"],"target_requirements":[{"kind":"native","key":"cli","os":"linux","arch":"amd64","format_suffix":".tar.gz"}]}` 发起构建，向 `/releases/RELEASE_UUID/publish` 提交 `{"build_id":"BUILD_UUID"}` 发布。旧项目级创建构建和构建级补版本发布入口已移除。

版本严格遵循稳定或预发布 SemVer，最多 100 ASCII 字节，不接受 `v` 或 `+metadata`。版本创建后不可改。版本说明可留空，最多 16000 UTF-8 字节，发布后仍可修改。源码 ref 和目标合同由每次构建独立提交并固定。目标合同使用原生 key/os/arch/application_platform 或镜像 key/platforms。Build、Artifact 和 Image 响应带 Release 身份，下载名由服务器生成。完整约束见[项目版本交付](release-delivery.md)。

创建 Release 与发布需要 release 权限，执行与重试需要 build 权限。项目模型为空时继承默认模型，创建构建固定配置版本。每次构建独立解析源码，解析成功只推进所属构建。人工 job 重试使用原提交与计划，只允许 draft Release。构建状态仍为 resolving/planning/needs_input/replanning/queued/running/succeeded/failed/canceled/lost。

`GET /builds/{id}/plans` 先校验项目 read 权限。`runs` 的 `state`、`calls` 和 `usage` 保留业务已确认值。最新运行处于 queued 或 leased 时，接口附加可选 `runtime: {status,generation,calls,usage}`。`usage` 仅包含非负数值用量。实时摘要不包含 grant、intent、执行身份或凭据。取消、终态和 needs_input 运行不查询实时摘要。协调器查询超过两秒、不可用或返回无效摘要时，同一运行返回 `runtime_unavailable: true`，整体查询仍成功，已确认字段保持原值。

生命周期状态、清理顺序和管理页面见[工作台](workspaces.md)。操作记录与目标业务行独立保存，状态为 waiting/running/succeeded/failed/canceled；等待阶段可取消，实际清理开始后只能查询或重试。归档保持查询下载，禁止新增业务写入。

账户级通知、邮件验证、项目关注及管理员 Webhook API 见[通知中心](notifications.md#http-接口)。通知个人接口不要求当前工作空间头，仍校验会话及写请求 CSRF。

当前业务列表为内部小团队规模的有界查询，并未提供全量导出或外部商店发布 API；OIDC 尚未实现。

OCI 客户端通过公开网关的 `/v2/` 访问内建仓库。Registry Token realm 为 `/api/v1/registry/token`。HTTP Basic 密码使用个人访问令牌或执行专属短期凭据。个人令牌仅用于拉取正式仓镜像。服务端从每个仓库路径读取工作空间和项目，再检查个人读权限。仓库 JWT 最长有效 60 秒，且在个人令牌到期前失效。吊销后拒绝新兑换，已签 JWT 在其到期时失效。平台发布 JWT 绑定 Release 与发布租约代次。构建回执与 publication 接口接受执行专属 Bearer Token。 [镜像构建与网关](image-builds.md)

## 设备终端

设备终端接口见[设备终端](terminals.md)。以下接口只允许当前工作空间 owner/admin 的原登录 Session，拒绝 API Token。写入沿用 CSRF 与工作空间 Header。

| 方法 | 路径 | 输入与结果 |
| --- | --- | --- |
| GET | `/api/v1/nodes/{id}/terminal-capabilities` | 返回 enabled、online、profiles、实际 account 和不可用原因 |
| POST | `/api/v1/nodes/{id}/terminal-sessions` | idempotency_key、renderer_id、profile、columns、rows、term；返回会话 id |
| GET | `/api/v1/terminal-sessions/{id}` | 仅原创建者及原 Session 读取会话元数据 |
| POST | `/api/v1/terminal-sessions/{id}/attach` | renderer_id、offset；返回一次性 ticket、stream_url、expires_at |
| GET | `/api/v1/terminal-sessions/{id}/stream` | WebSocket；严格 Origin，首帧提交 authenticate/ticket/renderer_id/offset |
| POST | `/api/v1/terminal-sessions/{id}/close` | 空对象；原 Session 幂等关闭，撤权后仍可清理自己的会话 |

终端帧的 output.offset 是该块起始字节偏移；ack.offset 是已消费的结束偏移。input 使用从 1 开始的 sequence，data 为 Base64 原始字节。窗口为 1–500 行列；term 固定为 xterm-256color。输入不自动重放，刷新不接管原渲染器。

## Emissary 版本与升级

`GET /nodes` 的 `identity` 只投影正确类型的 `hostname`、`device_model`、`device_vendor`、`cpu_model` 和 `memory_total_bytes`。缺失字段省略，可见范围与 `diagnostics` 相同；受限项目视角返回空对象。`q` 支持名称、系统、架构、节点 UUID，以及当前会话可见的主机名、型号和 CPU。列表不读取全量启动快照。

节点名称去除首尾空白后必须为1–100个 UTF-8 字节，且不能包含控制字符。注册和改名使用相同校验。改名需要 CSRF 和可写工作空间，普通成员、项目管理员和 API Token 均无此权限。成功记录 `node_renamed` 审计及 `old_name`、`new_name`，不更换节点 UUID、证书或节点设置。心跳与重连不覆盖已保存名称。

版本目录、节点 / 节点池目标、执行记录、重试及取消均要求管理员登录 Session。 [Emissary OTA 管理接口](emissary-ota.md#管理接口)

## 设备与项目 ACP 配置

设备摘要的 `acp_enabled` 默认为 `false`。设备开关更新在同一事务复核管理员权限并记录审计。关闭后，Pi 使用该设备的 MCP 路径。 [设备选路](node-placement.md#acp-能力注册)

`GET /workspace/acp-policy` 返回自定义适配器使用的工作空间 `model_origins`。内置 Pi 自动继承启用的默认模型。`GET /projects/{id}/acp-policy` 返回项目的 `adapter_priority` 和可选 `artifact_verification_rule`。两处 `PATCH` 提交 `{expected, policy}`。客户端以已读取的策略作为 `expected`。策略已变更时返回 `409`。为兼容旧客户端，策略对象中的 `enabled` 会被忽略。

## 设备有限操作

以下接口要求当前工作空间 owner/admin 的登录 Session。写入复用统一 CSRF 与 Origin 校验。读取重新校验当前会话和工作空间成员身份。

| 方法 | 路径 | 输入与结果 |
|---|---|---|
| POST | `/api/v1/nodes/{id}/operations` | `request_id` UUID、`kind`、`schema:1`、`input`；返回操作记录 |
| GET | `/api/v1/nodes/{id}/operations` | `cursor` UUID、`limit` 默认 20、最大 100；返回 items、next_cursor |
| GET | `/api/v1/node-operations/{id}` | 返回状态、交付状态和未过期结果 |
| POST | `/api/v1/node-operations/{id}/cancel` | 请求取消；返回记录，不伪造 canceled 终态 |

诊断输入为 `{"probes":["git","cargo"]}`，空集合使用完整安全目录。刷新输入固定为 `{"mode":"full"}`。创建幂等键为 workspace/node/request_id；相同摘要返回原记录，不同摘要返回 409。离线、证书失效、吊销、排空、操作占用或缺少能力均拒绝创建，不离线排队。

`state` 表示设备执行事实，`delivery_state` 表示结果交付。`outcome_unknown` 不等于 failed。刷新结果的 inventory.delivery=pending 表示观察已耐久保存，尚未获得 Telemetry 确认。result_expires_at 之后 result 为空，原终态与 result_digest 保留。刷新不会改写启动调度快照或现有构建计划。
