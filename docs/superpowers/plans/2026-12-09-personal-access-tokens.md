# 个人访问令牌实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**目标**　把访问令牌归属改为个人账户。每次业务请求根据当前角色鉴权，发布切换时统一吊销旧令牌。

**架构**　账户 Session 管理个人令牌。Control 读取令牌主体，再用目标工作空间和实时角色生成请求权限。Registry 独立签发短期拉取凭据。

**技术栈**　Rust 2024、Axum、Toasty 0.11.0、PostgreSQL 17、Next.js 16、React 19、Playwright、Kubernetes 1.28+。

**设计依据**　[个人访问令牌设计](../specs/2026-12-09-personal-access-tokens-design.md)

**实施记录**　账户管理、业务鉴权、Registry 兑换和旧令牌迁移合并在 `4babbfd`。个人安全设置位于 `c24dbe2`。切换时先更新 Gateway，再按部署手册更新 Control、Telemetry 和 Web。

**验收记录**　隔离 Kubernetes 1.28.13 已验证升级前的令牌可用、备份可恢复、升级后旧令牌统一吊销、换发与 OCI 拉取。新令牌专项数据库测试通过 7 项，浏览器回归通过 143 项。完整数据库回归通过 225 项，工作空间 slug 用例在基线提交同样失败。

<!--
[INPUT]: 依赖个人令牌设计及 Control、Registry、Web 和 Kubernetes 的现有入口。
[OUTPUT]: 给出账户令牌、业务鉴权、界面和切换的实施与验证步骤。
[POS]: 供个人访问令牌实现及验收使用。
[PROTOCOL]: Update this header on change, then check AGENTS.md
-->

## 全局约束

- 令牌归属创建账户。创建不依赖工作空间或项目。业务 HTTP 使用 Bearer 和 `X-Artifactory-Tenant`。
- 创建名称修剪后为 1–100 个 UTF-8 字节。有效期为 1–365 天，默认 30 天。明文只在创建成功响应中返回。
- 每次访问读取当前成员资格和项目角色。登录 Session 边界及现有项目管理边界继续生效。
- Registry JWT 最长 60 秒，且不超过个人令牌的到期时间。
- 切换时停发并统一吊销旧令牌。保留审计历史、租户隔离和全部现有运行数据。
- 实施时更新新增或职责变化文件的 L3 和对应 L2。模块地图和测试引用随任务更新。

---

## 文件与交付顺序

| 任务 | 新文件 | 修改入口 |
|---|---|---|
| 1. 存储与账户 API | `crates/control-plane/migrations/migrations/0024_personal_access_tokens.sql`、`crates/control-plane/src/store/personal_tokens.rs`、`crates/control-plane/src/api/personal_tokens.rs` | `crates/control-plane/migrations/history.toml`、`crates/control-plane/src/store/{mod,dto}.rs`、`crates/control-plane/src/api/mod.rs`、`crates/control-plane/tests/database/account_settings.rs` |
| 2. 业务鉴权和 Registry 兑换 | `crates/control-plane/migrations/migrations/0025_revoke_legacy_api_tokens.sql` | `crates/control-plane/src/auth.rs`、`crates/control-plane/src/store/{tenancy,terminals,node_operations,auth,management,models,dto,mod}.rs`、`crates/control-plane/src/api/{projects,builds,management,mod}.rs`、`crates/control-plane/src/notifications/channels/webhook.rs`、`crates/control-plane/src/images/registry.rs`、`tests/images/run.py`、Control 数据库测试和迁移清单 |
| 3. 个人设置 | `web/src/components/personal-token-settings.tsx`、`web/tests/ui/personal-tokens.spec.ts` | `web/src/components/{account,settings,workspace-management}.tsx`、`web/src/lib/types.ts`、中英文词条和现有浏览器夹具 |
| 4. 切换验收 | 使用现有运维文档 | `docs/api.md`、`docs/workspaces.md`、`docs/multitenancy.md`、`docs/helm.md` |

任务 1 只增加账户表和管理 API。任务 2 同时更换业务 HTTP 与 Registry 的令牌入口，并追加旧令牌吊销迁移。使用包含全部任务的同一交付提交构建切换镜像。

## 任务 1　个人令牌存储和账户 API

**接口**　`ControlStore::personal_tokens(user: Uuid) -> Result<Vec<PersonalTokenSummary>>`、`create_personal_token(user: Uuid, id: Uuid, name: &str, hash: &str, days: u16) -> Result<()>`、`revoke_personal_token(user: Uuid, id: Uuid) -> Result<()>`、`authenticate_personal_token(hash: &str) -> Result<Option<PersonalTokenIdentity>>`。`PersonalTokenIdentity` 含 `user_id: Uuid`、`username: String` 和 `expires_at: jiff::Timestamp`。

- [ ] 在 `crates/control-plane/tests/database/account_settings.rs` 增加账户接口失败用例。使用同文件现有 `account`、`request` 夹具。

```rust
#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn personal_tokens_are_account_owned() {
    let db = Database::new().await;
    let (_, alice) = account(&db, "pat-alice", "viewer").await;
    let (_, bob) = account(&db, "pat-bob", "viewer").await;
    let (status, created) = request(
        &db, &alice, None, "POST", "/auth/tokens", json!({"name":"CI","days":30}),
    ).await;
    assert_eq!(status, StatusCode::CREATED);
    let plain = created["token"].as_str().unwrap();
    let path = format!("/auth/tokens/{}", created["id"].as_str().unwrap());
    let (status, listed) = request(&db, &alice, None, "GET", "/auth/tokens", json!({})).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(listed[0]["id"], created["id"]);
    assert!(listed[0].get("token_hash").is_none());
    assert!(!listed.to_string().contains(plain));
    assert_eq!(request(&db, &bob, None, "GET", "/auth/tokens", json!({})).await.1, json!([]));
    assert_eq!(request(&db, &bob, None, "DELETE", &path, json!({})).await.0, StatusCode::NOT_FOUND);
    for _ in 0..2 {
        assert_eq!(request(&db, &alice, None, "DELETE", &path, json!({})).await.0, StatusCode::OK);
    }
    db.close().await;
}
```

- [ ] 使用 `.github/workflows/ci.yml` 中 `linux-end-to-end` 的隔离 PostgreSQL 配置。运行 `rtk cargo test --locked -p artifactory-control-plane --test database personal_tokens_are_account_owned -- --ignored`，确认创建返回 404。沿用 `account_settings.rs` 中构造原始请求的方式覆盖无 CSRF 的 POST 和 DELETE 返回 403、Bearer 调用账户接口返回 403。检查创建响应的 `Cache-Control: no-store`，验证传入 `days: 0` 和 `days: 366` 返回 400，传入 `project_ids` 返回 422。
- [ ] 添加迁移并在 `history.toml` 登记 `2026120902`、`0024_personal_access_tokens.sql`、`0024_snapshot.toml`。沿用既有迁移目录格式。

```sql
CREATE TABLE personal_access_tokens (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users(id),
    name text NOT NULL CHECK (octet_length(name) BETWEEN 1 AND 100),
    token_hash text NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    revoked_at timestamptz,
    CHECK (expires_at > created_at)
);

CREATE INDEX personal_access_tokens_owner
    ON personal_access_tokens (user_id, created_at DESC, id DESC);
```

- [ ] 在新存储模块用显式列生成摘要。写入和附属事件放同一事务。复用已有 `notification_emit`，首次吊销用 `UPDATE … AND revoked_at IS NULL RETURNING id` 判断事件。更新未返回行时，查同一账户是否拥有该 ID，返回幂等成功或 404。

```sql
SELECT to_jsonb(s) FROM (
    SELECT id, name, created_at, expires_at, revoked_at
    FROM personal_access_tokens
    WHERE user_id = $1 ORDER BY created_at DESC, id DESC
) AS s;

SELECT u.id, u.username, t.expires_at
FROM personal_access_tokens t JOIN users u ON u.id = t.user_id
WHERE t.token_hash = $1 AND t.revoked_at IS NULL AND t.expires_at > clock_timestamp();

UPDATE personal_access_tokens SET revoked_at = clock_timestamp()
WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING id;
```

创建与首次吊销分别使用审计动作 `api_token_created` 和 `api_token_revoked`，对应通知状态 `token_created` 和 `token_revoked`。创建事务插入令牌后写入审计和通知。吊销事务取得更新后的令牌 ID 后写入审计和通知。

```sql
INSERT INTO personal_access_tokens (id, user_id, name, token_hash, expires_at)
VALUES ($1, $2, $3, $4, now() + make_interval(days => $5::int));

INSERT INTO audit_events (actor, action, resource_id)
VALUES ($2::uuid::text, $3::text, $1::uuid::text);

SELECT notification_emit(
    'account.security.changed', 'account', 'info', NULL, NULL, 'account_safe',
    $2::uuid, 'account-token:' || $1::uuid::text,
    jsonb_build_object('status', $3::text), ARRAY[$2::uuid], true, false
);
```

插入令牌依次绑定 ID、账户 ID、名称、摘要和 `i32::from(days)`。审计和通知语句各自绑定令牌 ID、账户 ID，再绑定相应的动作或通知状态。用 `tokio::join!` 并发吊销同一令牌，核对两次返回 200，对应 `api_token_revoked` 审计行和 `token_revoked` 通知各一条。

- [ ] 在 `api/personal_tokens.rs` 使用 `State<AppState>` 和 `AccountAuth`。沿用项目的 `api::router` 挂载。

```rust
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct NewPersonalToken {
    name: String,
    days: i64,
}

let name = input.name.trim();
if name.is_empty() || name.len() > 100 || name.chars().any(char::is_control)
    || !(1..=365).contains(&input.days)
{
    return Err(ApiError::BadRequest("invalid token name or expiry".into()));
}
let id = Uuid::new_v4();
let token = format!("artifactory_pat_{}", crypto::token());
state.store.create_personal_token(auth.user_id, id, name, &crypto::hash(&token), input.days as u16).await?;
Ok((StatusCode::CREATED, [(header::CACHE_CONTROL, "no-store")], Json(json!({ "id": id, "token": token }))))
```

为 `/api/v1/auth/tokens` 绑定 GET 和 POST，为 `/api/v1/auth/tokens/{id}` 绑定 DELETE。摘要字段为 `id, name, created_at, expires_at, revoked_at`。响应结构沿用 `store/dto.rs` 中字符串时间字段约定，`revoked_at` 使用 `Option<String>`。

- [ ] 运行 `rtk cargo test --locked -p artifactory-control-plane --test database personal_tokens -- --ignored`。验证全新初始化、所有权、无效有效期、并发吊销的单次审计和通知，以及账户端点写入校验。提交 `feat(auth): store and manage personal access tokens`。

## 任务 2　业务 HTTP 和 Registry 按个人实时鉴权

**接口**　沿用 `Auth::project`、`Auth::session_role`、`Auth::visible_projects` 和 `Auth::refresh`。引入 `CredentialKind::{Session, PersonalToken}` 与 `Auth::is_session() -> bool`。业务 HTTP 和 Registry 共用 `Auth::for_personal_token(identity: &PersonalTokenIdentity, hash: &str, tenant: Uuid) -> Self` 创建请求身份，然后调用 `authorize_tenant` 填入角色。

- [ ] 先在 `tests/database/account_settings.rs` 写双工作空间测试。分别用所有者创建 A 和 B。将同一测试账户加入两个空间并设为普通成员，再授予 A 项目 viewer 和 B 项目 operator。为该测试账户发放一枚个人令牌。Bearer 助手使用 `Authorization: Bearer` 与指定的 `X-Artifactory-Tenant` 构造 JSON 请求。

```rust
assert_eq!(bearer(&db, secret, None, "GET", "/projects", json!({})).await.0, StatusCode::BAD_REQUEST);
assert_eq!(bearer(&db, secret, Some(a), "GET", &format!("/projects/{pa}"), json!({})).await.0, StatusCode::OK);
assert_eq!(bearer(&db, secret, Some(b), "GET", &format!("/projects/{pa}"), json!({})).await.0, StatusCode::FORBIDDEN);
assert_eq!(bearer(&db, secret, Some(a), "POST", &format!("/projects/{pa}/releases"), json!({"version":"1.0.0"})).await.0, StatusCode::FORBIDDEN);
assert_eq!(bearer(&db, secret, Some(b), "POST", &format!("/projects/{pb}/releases"), json!({"version":"1.0.0"})).await.0, StatusCode::OK);
```

用各空间所有者 Session 调用 `PUT /projects/{id}/members/{user}`，依次提升 A 为 operator、降低 B 为 viewer。原令牌在 A 创建版本成功，在 B 创建不同版本返回 403。调用 `DELETE /tenant/members/{id}` 移除 A 成员，再验证 A 读取返回 403。将 B 项目角色设为 admin，验证 `PATCH /projects/{pb}`、`GET /nodes/{id}/terminal-capabilities` 和 `GET /audit` 返回 403。以有效 Session 对照既有管理测例。在 B 吊销测试令牌后用原明文读取，断言 401。对独立令牌写入过去的到期时间测试 401，确保创建时间更早。复用 `tests/database/build_logs.rs` 的 SSE 夹具。读到首个快照后吊销令牌或撤销项目授权，断言流在下一次复核后关闭。

- [ ] 运行 `rtk cargo test --locked -p artifactory-control-plane --test database personal_tokens_follow_current_roles -- --ignored`，确认个人 Bearer 还无法访问授权项目。
- [ ] 将 Bearer 分支接到 `authenticate_personal_token`。查到有效身份后解析必需的工作空间头，再由 `authorize_tenant` 填入角色。将所有旧令牌标志判断改为显式凭据类型。

```rust
if !self.is_session() && !matches!(operation, "read" | "build" | "release") {
    return Err(ApiError::Forbidden);
}
```

把此判断加在 `Auth::project` 的角色检查前。项目列表与构建列表使用 `visible_projects()`，来源为当前的 `project_roles`。删除两个列表对旧 scopes 的额外判断。`Auth::refresh` 按凭据类型复验原摘要和当前工作空间，并核对主体身份。`session_role`、Webhook、有限设备操作和终端使用 `is_session()`。后两者继续在事务中核对原 Session。

- [ ] 从管理路由下线 `/api/v1/tokens` 与 `/api/v1/tokens/{id}`。删除旧的创建、列出和吊销 HTTP 处理器及对应 DTO、模型和存储写入。从 `authorize_resource` 移除旧令牌路由分支，保留旧表审计关联与生命周期清理。删除仅为旧建令牌调用的 `project_exists` 前先验证引用。
- [ ] 用当前角色替换旧 scope 测试输入。将 `Auth::scoped` 测试构造器改为显式接受 `CredentialKind`。旧 tests 中的 `token_projects = None` 直接改为构造 Session。用下列查询替换旧 Bearer 测试的令牌插入，并补上每条请求的目标空间头。

```sql
INSERT INTO personal_access_tokens(id, user_id, name, token_hash, expires_at)
VALUES (gen_random_uuid(), $1, 'Test credential', $2, now() + interval '1 hour');
```

更新 `crates/control-plane/tests/database.rs`、`crates/control-plane/tests/database/{tenancy,tenancy_isolation,readable_routes,source_refs,release_contract,node_identity,node_metadata,ota_manual,account_settings}.rs` 中的旧令牌输入。`release_contract.rs` 的 release 拒绝用例先将目标项目角色降为 viewer 再复验。项目可见性用不同项目成员关系表达。例如，将 `tenancy_isolation.rs` 中有效项目范围测试的令牌归属设为有 A 空间成员资格、无项目授权的账户，检查镜像构建器列表为空。搜索 `token_projects|token_scopes|INSERT INTO api_tokens|Auth::scoped|/tokens`，核对遗留 SQL 的升级测试和旧审计清理用途。迁移原有拒绝场景到对应的新凭据类型。

### Registry 兑换

- [ ] 在 `images/registry.rs` 的测试模块增加期限与仓库路径用例。保留现有 JWT 验签测试。用两空间不同角色的数据库夹具验证多仓库兑换全量授权。

```rust
assert_eq!(personal_registry_expiry(1_000, 1_090), Some(1_060));
assert_eq!(personal_registry_expiry(1_000, 1_015), Some(1_015));
assert_eq!(personal_registry_expiry(1_000, 1_000), None);
```

向现有镜像验收增加 `pull` 成功、`push` 返回 403 和吊销后重新兑换返回 401。把一次申请中的第二项设为同账户无读权限的目标，检查响应无 JWT。
- [ ] 运行 `rtk cargo test --locked -p artifactory-control-plane --lib personal_registry`，确认新测试尚缺实现。
- [ ] 保留 Registry Basic 入口 `/api/v1/registry/token`。个人令牌分支解析每个正式仓的 `<tenant_uuid>/<project_uuid>/images/<name>`，使用 `Auth::for_personal_token` 和 `authorize_tenant` 获得当前角色。逐项校验仓库与读权限，只有 `pull` 会进入 `access`。移除 `authenticate_token` 的旧表读取。

```rust
fn personal_registry_expiry(now: i64, token_expiry: i64) -> Option<i64> {
    let expires_at = (now + 60).min(token_expiry);
    (expires_at > now).then_some(expires_at)
}
```

签名时用 `expires_at` 设置 `exp`，用 `expires_at - now` 设置 `expires_in`。空 scope 只签发没有仓库权限的 JWT。继续使用当前的签名、执行凭据和正式发布租约流程。
- [ ] 将 `tests/images/run.py` 换发和清理路径改为 `/api/v1/auth/tokens`，创建 JSON 改为 `{"name":"Image digest verification","days":1}`。最后一次正式仓读回之后吊销测试令牌，再用原 Basic 请求复验。清理逻辑保留幂等 DELETE。
- [ ] 在 `tests/database/fixture.rs` 提取 `initialize_with_migrations(set: &MigrationSet)`，让原 `initialize()` 传完整迁移集。新增 `personal_tokens_revoke_legacy_on_upgrade`，用下面的发行前迁移窗口初始化，建账户和工作空间并插入有效、过期、已吊销三条旧令牌。

```rust
let files = artifactory_control_plane::store::MIGRATIONS.migrations();
let cutover = files.iter().position(|file| file.id() == 2026120903).unwrap();
let before = toasty::migration::MigrationSet::new(&files[..cutover]);
let db = Database::initialize_with_migrations(&before).await;
```

- [ ] 在迁移清单登记 `2026120903`、`0025_revoke_legacy_api_tokens.sql`、`0025_snapshot.toml`。先锁住旧表写入，再更新并加 CHECK。迁移事务把约束、旧令牌吊销和安全通知一起提交。

```sql
LOCK TABLE api_tokens IN ACCESS EXCLUSIVE MODE;
UPDATE api_tokens SET revoked = true WHERE NOT revoked;
ALTER TABLE api_tokens ADD CONSTRAINT legacy_api_tokens_are_revoked CHECK (revoked);
```

- [ ] 升级用例对同一测试库运行两次完整迁移。断言旧令牌总数为 3、未吊销数为 0，插入 `revoked=false` 被具名 CHECK 拒绝。核对两次迁移间个人令牌行和 `account.security.changed` 通知计数一致。旧明文调用业务 HTTP 返回 401。扩展 `crates/control-plane/tests/database/workspace_lifecycle.rs` 的工作空间删除用例，在同一账户的另一空间为个人令牌建立读权限，删除后验证另一空间的 Bearer 读取返回 200。
- [ ] 运行 `rtk cargo test --locked -p artifactory-control-plane --test permissions`、`rtk cargo test --locked -p artifactory-control-plane --test database personal_tokens -- --ignored` 和 `rtk cargo test --locked -p artifactory-control-plane --lib personal_registry`。按 CI 的 `linux-end-to-end` 和 `kubernetes-images (1.28.13)` 配置验收数据库与镜像。提交 `feat(auth): switch API and registry to personal access tokens`。

## 任务 3　把令牌管理移到个人安全设置

**接口**　`PersonalTokenSettings()` 只使用 `/auth/tokens`。为旧设置页面提供 `AccountSecurityButton()`，打开既有账户弹窗的 security 分区。按钮和账户菜单共用弹窗及焦点恢复。

- [ ] 在 `web/tests/ui/personal-tokens.spec.ts` 使用 `fixtureAPI`，从大厅打开账户菜单和个人设置，再选择「安全」。使用 `id`、`name`、`created_at`、`expires_at`、`revoked_at` 组成列表夹具。POST 更新列表夹具并返回一次性测试字符串。

```typescript
let token: PersonalToken | undefined;
await page.route("**/api/v1/auth/tokens", async (route) => {
  const request = route.request();
  expect(request.headers()["x-artifactory-tenant"]).toBeUndefined();
  if (request.method() === "POST") {
    expect(request.postDataJSON()).toEqual({ name: "CI", days: 30 });
    token = {
      id: "token-1",
      name: "CI",
      created_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      revoked_at: null,
    };
    return route.fulfill({
      status: 201,
      json: { id: "token-1", token: "artifactory_pat_ui_fixture" },
    });
  }
  return route.fulfill({ json: token ? [token] : [] });
});
```

用角色定位器检查名称和有效期字段、首读重试、创建、复制确认、关闭后明文的 DOM 清除、再次打开不会重显、首次吊销失败保留条目并可重试。旧路由测试以普通成员打开归档工作空间的 `/settings/security`，点击「打开个人安全设置」后关闭，断言焦点回到该按钮。
- [ ] 在 `web` 运行 `rtk proxy npm run test:ui -- personal-tokens.spec.ts`，确认安全分区缺少令牌入口。
- [ ] 在 `web/src/lib/types.ts` 添加账户令牌类型。创建组件内复用 `useRemote`、`SubmitForm`、`SecretDialog` 与 `notify`。在关闭创建表单前标记表单已保存。收到成功响应后先显示明文，再刷新列表。

```typescript
export interface PersonalToken {
  id: string;
  name: string;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
}

const tokens = useRemote<PersonalToken[]>("/auth/tokens", false);
const created = await mutation<{ id: string; token: string }>("/auth/tokens", {
  name: String(form.get("name")).trim(),
  days: Number(form.get("days")),
});
markSaved();
setAdding(false);
setSecret(created.token);
void tokens.reload();
```

用 `revoked_at` 和 `expires_at` 显示有效、过期和已吊销状态。使用 `api` 向 `/auth/tokens/{id}` 发送 DELETE。成功后刷新列表，失败保留原列表。对输入使用 `required`、`maxLength={100}`、`type="number"`、`min={1}`、`max={365}`、`defaultValue={30}`。提交前用 `TextEncoder` 检查修剪后的字节长度，服务端重复校验。
- [ ] 在 `account.tsx` 的 security 分区将 `PersonalTokenSettings` 放在改密码表单旁。通过 `AccountProvider` 传递 `openSecurity(origin: HTMLButtonElement)` 给旧入口。账户弹窗记录原按钮，关闭时优先聚焦仍连接到文档的原按钮，否则使用现有触发器。旧入口渲染在工作空间禁用 fieldset 之外。

```tsx
<Button variant="secondary" onClick={(event) => openSecurity(event.currentTarget)}>
  {t("accountTokens.openSecurity")}
</Button>
```

工作空间原 `tokens` 分区显示这个按钮。保留 `canonicalSettingsSection` 对 `security` 的映射。删除 `settings.tsx` 的令牌表单、令牌列表及项目勾选状态，保留 Git 凭据逻辑。内置样式使用原表格、操作按钮和账户弹窗布局。
- [ ] 在双语消息中加入 `accountTokens` 词条。更新 `fixtures.ts` 的默认 `/auth/tokens` 响应及原旧路径测试 `settings-first-read.spec.ts`、`workspace-hierarchy.spec.ts`、`tenancy.spec.ts`。运行 `rtk proxy npm run build` 和 `rtk proxy npm run test:ui -- personal-tokens.spec.ts settings-first-read.spec.ts workspace-hierarchy.spec.ts tenancy.spec.ts`，收集桌面、平板、手机结果。提交 `feat(web): manage access tokens in account security`。

## 任务 4　隔离切换与正式交付步骤

**输入**　包含全部任务的最终提交、同一交付提交的 Gateway、Control、Telemetry 和 Web 镜像，以及准备完成的隔离 Kubernetes 环境。

- [ ] 将 `docs/api.md`、`docs/workspaces.md`、`docs/multitenancy.md` 中的令牌段落更新为账户创建请求、Bearer 目标工作空间头、权限生效时点和 TTL。将切换顺序和失败恢复加入 `docs/helm.md`。运行 `rtk proxy git diff --check` 和 `rtk proxy python3 scripts/version.py --check`。复核 L3、L2 和项目地图后提交 `docs(auth): describe personal token cutover and verification`。此提交作为隔离验收镜像的构建来源。
- [ ] 在隔离环境记录旧 revision、Control/Telemetry/Web 镜像摘要和业务库迁移 ID。用测试账户创建并验证一枚旧令牌。备份业务库，在独立实例恢复后检查迁移记录、用户及旧令牌数量。只记录数量、状态和镜像摘要。
- [ ] 用 `.github/workflows/deployment-images.yml` 构建最终提交的不可变镜像。Control 和 Telemetry 来自同一个 Control 镜像摘要。使用服务器预演确认 Helm 更新范围。按 `docs/helm.md` 先启用接单暂停并等当前任务排空。暂停仍使用旧凭据的调用方。滚动更新 Control 并确认迁移完成和旧副本退出，然后更新同版本 Telemetry 和 Web。通过下列读回、换发和拉取验证后恢复调用方和接单。
- [ ] 通过业务库只读查询检查旧令牌全数吊销与迁移 ID。

```sql
SELECT id, name FROM __toasty_migrations WHERE id IN (2026120902, 2026120903) ORDER BY id;
SELECT count(*) AS active_legacy FROM api_tokens WHERE NOT revoked;
```

- [ ] 核对 Control、Telemetry、Web 的运行摘要和就绪状态。用迁移前准备的测试凭据验证旧 HTTP/Registry 兑换均返回 401，再从个人设置换发测试凭据，完成构建读取、Registry 拉取和吊销。复核登录、工作空间页面及设备采集。记录当前构建和设备心跳的读回结果。
- [ ] 记录隔离验收结果和旧调用方换发清单。按 `docs/helm.md` 验证恢复路径。旧镜像的迁移校验要求数据库版本匹配，因此切换后以同迁移版本前滚恢复优先。回到旧应用版本需要按备份恢复流程操作，恢复演练使用隔离数据库。生产切换沿用对应的部署授权。
