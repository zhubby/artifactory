<!--
[INPUT]: 工作空间路由、账户凭据、成员权限与设备授权。
[OUTPUT]: 定义设备归属、账户凭据的工作空间选择及项目授权。
[POS]: 连接控制台工作台与服务端工作空间隔离模型。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->
# 工作空间隔离与构建设备

账号是全局登录身份。每次登录后必须选择工作空间；新账号没有工作空间时创建工作空间，也可以先通过邀请加入。业务页面使用 `/workspaces/{workspace-slug}/...`，不同浏览器页签可以选择不同工作空间。

## 页面地址

| 页面 | 示例 |
| --- | --- |
| 工作空间大厅 | `/workspaces` |
| 工作空间首页 | `/workspaces/default` |
| 项目详情 | `/workspaces/default/projects/desktop-app` |
| 构建详情 | `/workspaces/default/projects/desktop-app/builds/128` |
| 工作空间设置 | `/workspaces/default/settings` |
| 项目设置 | `/workspaces/default/projects/desktop-app/settings` |

进入工作空间后先展示项目列表；构建、制品和发布统一属于项目路径。顶栏选择工作空间，项目侧栏选择项目。工作空间侧栏只显示项目、原生节点和工作空间设置；项目侧栏只显示项目业务及授权的项目设置。打开设置后，同一侧栏替换为设置分区，内容区不增加第二列纵向导航。切换器只选择工作范围；工作空间菜单提供全部工作空间入口。

工作空间管理员默认进入基本信息。旧设置地址 `resources` 对应 `ai`。项目的 `resources` 分区显示资源与凭据。项目设置对有效项目管理员显示。切换项目时只在构建、制品和发布列表保留栏目。个人访问令牌在「个人设置 → 安全」管理。

账号入口位于桌面工作台侧栏底部、手机顶栏右侧。个人菜单只提供个人设置和退出，个人设置默认显示资料，并提供安全和偏好分区。设置覆盖面板、移动抽屉与生命周期流程见[工作空间与项目工作台](workspaces.md)。

工作空间和项目的 `slug` 在创建时从名称生成，使用小写英文字母、数字和连字符，最长 63 字符。同名时依次增加 `-2`、`-3`；名称没有可用英文或数字时使用 `workspace`、`project`。工作空间标识全局唯一，项目标识在工作空间内唯一，修改显示名称不会改变地址。构建使用项目内从 1 开始的编号，数据库按项目串行分配，删除构建后不复用已分配编号。新实例直接生成这些身份，不从旧库补齐数据。

旧 `/tenants` 页面和旧接口地址返回 404。浏览器通过当前成员可访问的工作空间标识解析 UUID，再发送 `X-Artifactory-Workspace`；缓存只保存稳定标识映射，业务权限仍逐次校验。未知路径和非法构建编号返回 404。

## 权限

工作空间所有者和管理员可访问本工作空间全部项目，并管理设备、节点池、凭证、模型和 Worker。每个工作空间只有一个所有者，只有当前所有者可以原子转移所有权。管理员不能移除或降级所有者。

普通工作空间成员需要项目授权。项目管理员管理项目配置和成员；操作员构建、取消、重试和发布；只读成员查看。项目管理员只能选择已有工作空间成员，不能扩大项目设备、凭证或签名授权；带凭证项目的仓库地址由工作空间管理员变更。历史 `users.role` 不再提供业务权限。

Session 和个人访问令牌的业务请求都必须携带 `X-Artifactory-Workspace`。缺少上下文返回 `400` 和 `code: workspace_required`。服务端每次读取账户在目标工作空间的成员资格和项目角色。同一个个人令牌可用于账户获授权的多个工作空间。角色和成员资格变更从下一次鉴权生效。账户设置和工作空间选择使用登录 Session。

每个 Emissary 设备身份在注册时归属所选节点池的工作空间。同一空间的多个项目可以按授权共用设备和总槽位。

项目可选择 `pools` 或 `nodes` 模式。两种授权列表分别保存，调度使用当前模式。指定设备授权在空间内换池后仍然有效。空授权会使构建等待合格设备。构建调度、AI、重选、MCP 和命令投递同时复核构建创建时冻结的范围与当前项目授权。撤销授权阻止新分配，已开始的任务可继续完成。控制平面副本通过 PostgreSQL 节点行锁分配槽位。

普通成员可读取获授权项目的可用设备及总槽位占用；设备详情隐藏运维诊断和 OTA 错误，其他项目的任务、日志和凭证通过项目权限隔离。源码准备进程、Telemetry 和规划协调器通过控制平面确认的任务、设备或租约访问，不接受客户端自报的工作空间作为授权依据。规划 Worker 使用绑定 Pod 的投射令牌领取当前运行，模型密钥从该任务的工作空间配置获取。

## 接口

设备终端只允许当前工作空间 owner/admin 的登录 Session。项目设备授权、项目 admin、普通成员和 API Token 均不能打开 Shell。会话绑定原创建者、原 Session 与页面内存 renderer；其他管理员和同账户的新登录也不能附着。运行期最多每五秒复核权限，撤权关闭输入输出。终端使用设备实际服务账户，不能作为项目文件隔离。见[设备终端](terminals.md)。

路径均以 `/api/v1` 开头。修改 Session 请求继续要求 CSRF header。

| 接口 | 用途 |
| --- | --- |
| `GET /workspaces`、`POST /workspaces` | 当前账号工作空间、幂等创建工作空间和默认池 |
| `GET /workspaces/{slug}` | 当前账号成员可访问的工作空间；未知或非成员均为 404 |
| `GET /projects/by-slug/{slug}` | 当前工作空间内项目，校验账户当前的项目读权限 |
| `GET /projects/by-slug/{slug}/builds/{number}` | 当前工作空间及项目内编号解析构建，继续校验读取权限 |
| `GET /workspace`、`PATCH /workspace` | 当前工作空间及有效项目角色；PATCH `{name}` 改名，slug 不变 |
| `GET, POST /workspace/lifecycle`、`GET, POST /projects/{id}/lifecycle` | 影响数量；归档、恢复或删除 |
| `GET /operations`、`GET /operations/{id}` | 账号级持久操作记录，不需要工作空间上下文 |
| `POST /operations/{id}/cancel`、`POST /operations/{id}/retry` | 撤销等待阶段操作、重试失败步骤 |
| `GET /workspace/members`、`POST /workspace/members` | 成员列表、按准确用户名添加已有账号 |
| `PATCH /workspace/members/{user_id}`、`DELETE /workspace/members/{user_id}` | 更改角色、移除成员 |
| `POST /workspace/owner` | 当前所有者转移所有权，提交 `{user_id}` |
| `GET /workspace/invitations`、`POST /workspace/invitations` | 邀请状态、生成邀请，提交 `{role}` |
| `DELETE /workspace/invitations/{id}` | 撤销邀请 |
| `GET /invitations/{token}`、`POST /invitations/{token}/accept` | 公开预览、登录后确认加入 |
| `GET /projects/{id}/members`、`GET /projects/{id}/member-options` | 项目成员及可授权工作空间成员 |
| `PUT /projects/{id}/members/{user_id}`、`DELETE /projects/{id}/members/{user_id}` | 授权或移除项目成员 |
| `PUT /projects/{id}/node-access` | 工作空间管理员提交 `{mode: "pools" \| "nodes", ids: [...]}` |

创建工作空间提交 `{name, idempotency_key}`，失败重试复用同一 UUID。邀请有效期 72 小时，单次消费；数据库只保存令牌摘要。完整邀请链接只在创建时返回，之后仅能查看状态或撤销。`/users` 是工作空间成员接口的兼容入口，不枚举全站账号，不接受初始密码。

工作空间和项目响应包含稳定的 `slug`，创建响应返回 `{id, slug}`。邀请确认响应包含 `workspace_slug`。构建列表、详情和创建响应包含 `number`、`project_slug`，用于生成页面地址；内部操作、事件流及资源关联继续使用 UUID。

项目响应包含 `node_access`、`node_ids`、`pool_ids` 和 `effective_role`。`pool_ids` 保留为节点池模式兼容字段；与 `node_access` 同时提交时必须与其模式及 ID 完全一致。

## 初始化与验收

业务库和规划库分别采用 `2026112101` 与 `2026111901` 基线。现有实例通过两库各自的 `2026121101` 迁移统一命名，保留账户、工作空间和项目 UUID、slug、授权及历史。切换顺序见[工作空间命名切换](helm.md#工作空间命名切换)。

恢复入口前验证工作空间选择、邀请确认、跨工作空间直接 ID 拒绝、项目设备授权交集、任务材料范围与分页对话权限。任何越权读取或分配都应阻断入口并保留日志。
