/**
 * [INPUT]: 依赖 Playwright、页面路由及测试夹具和共享 Select 交互助手。
 * [OUTPUT]: 验证工作空间隔离、项目授权、只读构建信息、接入向导与成员管理。
 * [POS]: 使用模拟 API 的界面浏览器回归入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { chooseOption } from "./select-helpers";
import { expect, test } from "@playwright/test";
import {
  build,
  fixtureAPI,
  nodes,
  project,
  workspaceId,
  workspaceSlug,
  workspaceURL,
  openNavigation,
} from "./fixtures";

const secondWorkspace = "22222222-2222-4222-8222-222222222222";
const secondSlug = "beta-team";
const workspaces = [
  {
    status: "active",
    archived_at: null,
    id: workspaceId,
    slug: workspaceSlug,
    name: "Alpha Team",
    role: "owner",
    owner_id: "user-main",
    created_at: new Date().toISOString(),
  },
  {
    status: "active",
    archived_at: null,
    id: secondWorkspace,
    slug: secondSlug,
    name: "Beta Team",
    role: "member",
    owner_id: "other",
    created_at: new Date().toISOString(),
  },
];

test("login always offers workspace choice even for one workspace", async ({
  page,
}) => {
  await fixtureAPI(page);
  await page.route("**/api/v1/auth/login", (route) =>
    route.fulfill({ json: { id: "user-main", username: "alex" } }),
  );
  await page.goto("/login");
  await page.locator('input[name="username"]').fill("alex");
  await page.locator('input[name="password"]').fill("test-account-password");
  await page.getByRole("button", { name: "进入工作空间", exact: true }).click();
  await expect(page).toHaveURL(/\/workspaces$/);
  await expect(page.getByRole("heading", { name: "工作空间", level: 1, exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Build Team", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/workspaces/${workspaceSlug}/projects$`));
  await expect(
    page.getByRole("heading", { name: "项目", exact: true }),
  ).toBeVisible();
});

test("workspace creation retries with the same idempotency key", async ({
  page,
}) => {
  await fixtureAPI(page);
  await page.route("**/api/v1/workspaces", async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: [] });
    const input = route.request().postDataJSON();
    keys.push(input.idempotency_key);
    if (keys.length === 1) return route.abort("failed");
    return route.fulfill({ json: { id: workspaceId, slug: workspaceSlug } });
  });
  const keys: string[] = [];
  await page.goto("/workspaces");
  await page
    .getByRole("button", { name: "创建工作空间", exact: true })
    .first()
    .click();
  await page.locator('input[name="name"]').fill("New Team");
  await page.getByRole("button", { name: "创建工作空间", exact: true }).click();
  await expect(page.locator('[data-notify][data-kind="error"]')).toContainText("无法连接服务");
  await page.getByRole("button", { name: "创建工作空间", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/workspaces/${workspaceSlug}/projects$`));
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBe(keys[1]);
});

test("two tabs keep workspace headers independent and switching clears dialogs and late data", async ({
  page,
  context,
}, info) => {
  const other = await context.newPage();
  for (const tab of [page, other]) {
    await fixtureAPI(tab);
    await tab.route("**/api/v1/workspaces/*", (route) =>
      route.fulfill({
        json: workspaces.find(
          (t) =>
            t.slug ===
            new URL(route.request().url()).pathname.split("/").at(-1),
        ),
      }),
    );
    await tab.route("**/api/v1/workspaces", (route) =>
      route.fulfill({ json: workspaces }),
    );
    await tab.route("**/api/v1/workspace", (route) => {
      const id = route.request().headers()["x-artifactory-workspace"];
      return route.fulfill({
        json: {
          workspace: workspaces.find((t) => t.id === id),
          project_roles: { [project.id]: "admin" },
        },
      });
    });
    await tab.route("**/api/v1/projects", (route) => {
      const id = route.request().headers()["x-artifactory-workspace"];
      return route.fulfill({
        json: [
          {
            ...project,
            name: id === workspaceId ? "Alpha Project" : "Beta Project",
          },
        ],
      });
    });
  }
  await page.goto(workspaceURL("/projects"));
  await other.goto(workspaceURL("/projects", secondSlug));
  await expect(
    page.locator(".project-card-title").filter({ hasText: "Alpha Project" }),
  ).toBeVisible();
  await expect(
    other.locator(".project-card-title").filter({ hasText: "Beta Project" }),
  ).toBeVisible();
  await page.goto(workspaceURL("/nodes"));
  let finish: (() => void) | undefined;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await page.route("**/api/v1/nodes/*/metadata", async (route) => {
    await pending;
    await route
      .fulfill({
        json: {
          startup_id: "old",
          metadata: { "custom.private": "ALPHA_ONLY" },
        },
      })
      .catch(() => undefined);
  });
  await page
    .getByRole("button", { name: "查看 Mac Studio 的详情", exact: true })
    .click();
  await page.getByRole("tab", { name: "元数据", exact: true }).click();
  await page.goto("/workspaces");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("link", { name: "Beta Team", exact: true }).click();
  finish!();
  await expect(page).toHaveURL(new RegExp(`/workspaces/${secondSlug}/projects$`));
  await expect(page.getByText("ALPHA_ONLY")).toHaveCount(0);
  await expect(other).toHaveURL(new RegExp(`/workspaces/${secondSlug}/projects$`));
  await expect(
    other.locator(".project-card-title").filter({ hasText: "Beta Project" }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBe(true);
  await page.screenshot({
    path: info.outputPath("workspace-switch.png"),
    fullPage: true,
  });
  await other.close();
});

test("project members without grants get an authorization prompt", async ({
  page,
}, info) => {
  await fixtureAPI(page, "viewer");
  await page.route(`**/api/v1/workspaces/${secondSlug}`, (route) =>
    route.fulfill({ json: workspaces[1] }),
  );
  await page.route("**/api/v1/projects", (route) =>
    route.fulfill({ json: [] }),
  );
  await page.route("**/api/v1/workspace", (route) =>
    route.fulfill({ json: { workspace: workspaces[1], project_roles: {} } }),
  );
  await page.goto(workspaceURL("/projects", secondSlug));
  await expect(page.getByText("暂无项目权限", { exact: true })).toBeVisible();
  await expect(
    page.getByText("请联系工作空间管理员申请项目授权。", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "接入项目", exact: true }),
  ).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBe(true);
  await page.screenshot({
    path: info.outputPath("workspace-no-project-access.png"),
    fullPage: true,
  });
});

test("invited registration confirms membership without creating an empty workspace", async ({
  page,
}) => {
  await fixtureAPI(page);
  let signedIn = false;
  let createdWorkspaces = 0;
  let accepted = 0;
  await page.route("**/api/v1/auth/me", (route) =>
    route.fulfill(
      signedIn
        ? {
            json: {
              id: "new-user",
              username: "invitee",
              display_name: "Invitee",
            },
          }
        : { status: 401, json: { error: "authentication required" } },
    ),
  );
  await page.route("**/api/v1/invitations/test-invite", (route) =>
    route.fulfill({
      json: {
        workspace_id: workspaceId,
        workspace_name: "Alpha Team",
        role: "member",
        expires_at: new Date(Date.now() + 86400000).toISOString(),
        available: true,
      },
    }),
  );
  await page.route("**/api/v1/auth/register", (route) => {
    signedIn = true;
    return route.fulfill({
      status: 201,
      json: { id: "new-user", username: "invitee", display_name: "Invitee" },
    });
  });
  await page.route("**/api/v1/workspaces", (route) => {
    if (route.request().method() === "POST") createdWorkspaces++;
    return route.fulfill({ json: [] });
  });
  await page.route("**/api/v1/invitations/test-invite/accept", (route) => {
    accepted++;
    return route.fulfill({
      json: { workspace_id: workspaceId, workspace_slug: workspaceSlug },
    });
  });
  await page.goto("/join/test-invite");
  await page.getByRole("link", { name: "创建账号", exact: true }).click();
  await expect(page).toHaveURL(/\/register\?invite=test-invite$/);
  await page.locator('input[name="username"]').fill("invitee");
  await page.locator('input[name="password"]').fill("test-account-password");
  await page
    .locator('input[name="confirmPassword"]')
    .fill("test-account-password");
  await page
    .getByRole("button", { name: "注册并进入工作空间", exact: true })
    .click();
  await expect(page).toHaveURL(/\/join\/test-invite$/);
  await page.getByRole("button", { name: "确认加入", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/workspaces/${workspaceSlug}/projects$`));
  expect(accepted).toBe(1);
  expect(createdWorkspaces).toBe(0);
});

test("workspace settings use grouped keyboard navigation and preserve ownership confirmation", async ({
  page,
}, info) => {
  await fixtureAPI(page);
  await page.route("**/api/v1/workspace/members", (route) =>
    route.fulfill({
      json: [
        {
          id: "user-main",
          user_id: "user-main",
          username: "alex",
          role: "owner",
          created_at: new Date().toISOString(),
        },
        {
          id: "member",
          user_id: "member",
          username: "Member",
          role: "member",
          created_at: new Date().toISOString(),
        },
      ],
    }),
  );
  await page.goto(workspaceURL("/settings"));
  await expect(page.getByRole("heading", { name: "基本信息", exact: true })).toBeVisible();
  await openNavigation(page);
  const navigation = page.locator(".sidebar").getByRole("navigation", { name: "工作空间", exact: true });
  const credentials = navigation.getByRole("link", { name: "Git 凭据", exact: true });
  await credentials.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(workspaceURL("/settings/credentials"));
  await expect(page.locator('.sidebar a[href$="/settings/credentials"]')).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { name: "Git 凭据", exact: true }).first()).toBeVisible();
  await expect(page.getByRole("tablist")).toHaveCount(0);
  await page.goto(workspaceURL("/settings/members"));
  await page.getByRole("button", { name: "转移所有权", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Member");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "转移所有权", exact: true }),
  ).toBeFocused();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBe(true);
  await page.screenshot({
    path: info.outputPath("workspace-members.png"),
    fullPage: true,
  });
});

test("workspace members stay visible and creation dialogs refresh their lists", async ({ page }) => {
  await fixtureAPI(page);
  const createdAt = new Date().toISOString();
  const members = [
    { id: "user-main", username: "alex", role: "owner", created_at: createdAt },
    { id: "team-admin", username: "Team Admin", role: "admin", created_at: createdAt },
  ];
  const invitations: { id: string; role: string; expires_at: string }[] = [];
  await page.route("**/api/v1/workspace/members", (route) => {
    if (route.request().method() === "POST") {
      const { username, role } = route.request().postDataJSON();
      members.push({ id: "new-member", username, role, created_at: createdAt });
      return route.fulfill({ status: 201, json: { ok: true } });
    }
    return route.fulfill({ json: members });
  });
  await page.route("**/api/v1/workspace/invitations", (route) => {
    if (route.request().method() === "POST") {
      const { role } = route.request().postDataJSON();
      invitations.push({
        id: "new-invite",
        role,
        expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      });
      return route.fulfill({ status: 201, json: { token: "test-invite" } });
    }
    return route.fulfill({ json: invitations });
  });
  await page.goto(workspaceURL("/settings/members"));
  const memberList = page.locator(".settings-member-list").first();
  await expect(memberList.getByRole("listitem")).toHaveCount(2);
  await expect(memberList).toContainText("alex");
  await expect(memberList).toContainText("Team Admin");
  await expect(page.locator('input[name="username"]')).toHaveCount(0);

  const addButton = page.getByRole("button", { name: "添加成员", exact: true });
  await addButton.click();
  const addDialog = page.getByRole("dialog", { name: "添加成员", exact: true });
  await addDialog.getByRole("textbox", { name: "用户名", exact: true }).fill("New Member");
  await addDialog.getByRole("button", { name: "添加成员", exact: true }).click();
  await expect(addDialog).toHaveCount(0);
  await expect(addButton).toBeFocused();
  await expect(memberList.getByRole("listitem")).toHaveCount(3);
  await expect(memberList).toContainText("New Member");

  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (value: string) => { document.documentElement.dataset.copiedInvite = value; } },
  }));
  const inviteButton = page.getByRole("button", { name: "生成邀请链接", exact: true });
  await inviteButton.click();
  const inviteDialog = page.getByRole("dialog", { name: "生成邀请链接", exact: true });
  await chooseOption(inviteDialog.getByRole("combobox", { name: "角色", exact: true }), "admin");
  await inviteDialog.getByRole("button", { name: "生成邀请链接", exact: true }).click();
  const inviteLink = new URL("/join/test-invite", page.url()).href;
  await expect(inviteDialog).toContainText(inviteLink);
  await inviteDialog.getByRole("button", { name: "复制", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-copied-invite", inviteLink);
  await page.keyboard.press("Escape");
  await expect(inviteDialog).toHaveCount(0);
  await expect(inviteButton).toBeFocused();
  await expect(page.locator(".settings-invitation-list").getByRole("listitem")).toHaveCount(1);
  await expect(page.locator(".settings-invitation-list").getByRole("img", { name: "有效", exact: true })).toBeVisible();
  expect(invitations[0]?.role).toBe("admin");
  await inviteButton.click();
  await expect(inviteDialog.getByRole("combobox", { name: "角色", exact: true })).toHaveAttribute("data-value", "member");
  await expect(inviteDialog).not.toContainText(inviteLink);
});

test("device authorization preserves both modes and saves explicit empty grants", async ({
  page,
}) => {
  await fixtureAPI(page);
  let current = { ...project, node_ids: [] as string[] };
  await page.route(`**/api/v1/projects/by-slug/${project.slug}`, (route) =>
    route.fulfill({ json: current }),
  );
  const writes: Record<string, unknown>[] = [];
  await page.route("**/api/v1/projects", (route) =>
    route.fulfill({ json: [current] }),
  );
  await page.route(`**/api/v1/projects/${project.id}`, (route) => {
    if (route.request().method() === "PATCH") {
      const input = route.request().postDataJSON();
      writes.push(input);
      current = {
        ...current,
        ...input,
        node_ids:
          input.node_access.mode === "nodes"
            ? input.node_access.ids
            : current.node_ids,
      };
      return route.fulfill({ json: { id: project.id } });
    }
    return route.fulfill({ json: current });
  });
  await page.goto(workspaceURL(`/projects/${project.slug}/settings/resources`));
  const readout = page.locator(".management-content");
  const edit = page.getByRole("button", { name: "修改资源授权", exact: true });
  await expect(readout.getByRole("list", { name: "授权节点池", exact: true })).toHaveText("default");
  await expect(readout.locator("form")).toHaveCount(0);
  await edit.click();
  const dialog = page.getByRole("dialog", { name: "修改资源授权", exact: true });
  const mode = dialog.getByRole("combobox", {
    name: /^设备授权方式/,
  });
  await expect(dialog.locator('[role="combobox"][data-name="credential_id"]')).toHaveCount(0);
  await chooseOption(mode, "nodes");
  await dialog
    .getByRole("checkbox", { name: nodes[0].name, exact: true })
    .check();
  await chooseOption(mode, "pools");
  await expect(
    dialog.getByRole("checkbox", { name: "default", exact: true }),
  ).toBeChecked();
  await chooseOption(mode, "nodes");
  await expect(
    dialog.getByRole("checkbox", { name: nodes[0].name, exact: true }),
  ).toBeChecked();
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0].node_access).toEqual({ mode: "nodes", ids: [nodes[0].id] });
  expect(writes[0].credential_id).toBe(project.credential_id);
  expect(writes[0]).not.toHaveProperty("pool_ids");
  await expect(dialog).toBeHidden();
  await expect(readout.getByText(nodes[0].name, { exact: true })).toBeVisible();

  await edit.click();
  await dialog
    .getByRole("checkbox", { name: nodes[0].name, exact: true })
    .uncheck();
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  const discard = page.getByRole("alertdialog");
  await expect(discard).toBeVisible();
  await discard.getByRole("button", { name: "放弃修改", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(edit).toBeFocused();
  expect(writes).toHaveLength(1);
  await edit.click();
  await expect(dialog.getByRole("checkbox", { name: nodes[0].name, exact: true })).toBeChecked();
  await dialog.getByRole("checkbox", { name: nodes[0].name, exact: true }).uncheck();
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => writes.length).toBe(2);
  expect(writes[1].node_access).toEqual({ mode: "nodes", ids: [] });
  await expect(dialog).toBeHidden();
});

test("new projects wait for the workspace default pool before initializing grants", async ({
  page,
}) => {
  await fixtureAPI(page);
  let release: (() => void) | undefined;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/v1/pools", async (route) => {
    await pending;
    await route.fulfill({
      json: [{ id: "pool-main", name: "default", is_default: true }],
    });
  });
  await page.goto(workspaceURL("/projects"));
  await page.getByRole("button", { name: "接入项目", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const repository = dialog.locator('input[name="repository_url"]');
  await expect(repository).toHaveCount(0);
  release!();
  await repository.fill(project.repository_url);
  await dialog.getByRole("button", { name: "继续", exact: true }).click();
  await expect(
    dialog.getByRole("checkbox", { name: "default", exact: true }),
  ).toBeChecked();
});

test("project administrators can edit configuration and read device and Git credential grants", async ({
  page,
}) => {
  await fixtureAPI(page, "operator");
  await page.route("**/api/v1/workspace", (route) =>
    route.fulfill({
      json: {
        workspace: { ...workspaces[0], role: "member" },
        project_roles: { [project.id]: "admin" },
      },
    }),
  );
  await page.route("**/api/v1/projects", (route) =>
    route.fulfill({ json: [project] }),
  );
  let saved: Record<string, unknown> | undefined;
  await page.route(`**/api/v1/projects/by-slug/${project.slug}`, (route) =>
    route.fulfill({ json: { ...project, ...saved } }),
  );
  await page.route(`**/api/v1/projects/${project.id}`, (route) => {
    if (route.request().method() === "PATCH")
      saved = route.request().postDataJSON();
    return route.fulfill({ json: project });
  });
  await page.goto(workspaceURL(`/projects/${project.slug}/settings/resources`));
  const dialog = page.locator(".management-content");
  await expect(dialog.getByRole("list", { name: "授权节点池", exact: true })).toHaveText("default");
  await expect(dialog.getByText("apple-internal", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "修改资源授权", exact: true })).toHaveCount(0);
  await expect(dialog.getByRole("combobox", { name: /^设备授权方式/ })).toHaveCount(0);
  await expect(dialog.locator('[role="combobox"][data-name="credential_id"]')).toHaveCount(0);
  await page.goto(workspaceURL(`/projects/${project.slug}/settings/credentials`));
  const git = dialog.getByRole("tabpanel", { name: "Git 凭据", exact: true });
  await expect(git.getByText(project.credential_id!, { exact: true })).toBeVisible();
  await expect(git.getByRole("button", { name: "修改 Git 凭据授权", exact: true })).toHaveCount(0);
  await expect(git.getByRole("button", { name: "添加凭据", exact: true })).toHaveCount(0);
  await expect(git.getByRole("checkbox")).toHaveCount(0);
  await page.getByRole("tab", { name: "镜像凭据", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "新增凭据", exact: true })).toBeVisible();
  await expect(dialog.getByRole("combobox", { name: /^设备授权方式/ })).toHaveCount(0);
  await page.goto(workspaceURL(`/projects/${project.slug}/settings/general`));
  await expect(dialog.locator("form")).toHaveCount(0);
  await page.getByRole("button", { name: "修改基本信息", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "修改基本信息", exact: true });
  await editor.locator('input[name="name"]').fill("Updated App");
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => saved?.name).toBe("Updated App");
  await expect(editor).toBeHidden();
  await expect(dialog.getByText("Updated App", { exact: true })).toBeVisible();
  expect(saved).not.toHaveProperty("node_access");
  expect(saved?.credential_id).toBe(project.credential_id);
});

test("direct build links use project permissions when the recent build list is empty", async ({
  page,
}) => {
  await fixtureAPI(page, "operator");
  await page.route("**/api/v1/builds", (route) => route.fulfill({ json: [] }));
  await page.goto(
    workspaceURL(`/projects/${build.project_slug}/builds/${build.number}`),
  );
  await expect(
    page.getByRole("button", { name: "取消构建", exact: true }),
  ).toBeVisible();

  await page.route("**/api/v1/workspace", (route) =>
    route.fulfill({
      json: {
        workspace: { ...workspaces[0], role: "member" },
        project_roles: { [project.id]: "viewer" },
      },
    }),
  );
  await page.reload();
  await expect(
    page.getByRole("heading", { name: `构建 #${build.number}`, exact: true, level: 1 }),
  ).toBeVisible();
  if (page.viewportSize()!.width < 768) await page.getByRole("button", { name: /构建信息/ }).click();
  await expect(
    page.locator(".build-detail-meta").getByText(project.name, { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "取消构建", exact: true }),
  ).toHaveCount(0);
});

test("event reconnects carry workspace and cursor and stop after permission is revoked", async ({
  page,
}) => {
  await fixtureAPI(page);
  const headers: Record<string, string>[] = [];
  await page.route(`**/api/v1/builds/${build.id}/events`, (route) => {
    headers.push(route.request().headers());
    return route.fulfill(
      headers.length === 1
        ? {
            contentType: "text/event-stream",
            body: `retry: 25\nid: 17\nevent: snapshot\ndata: ${JSON.stringify(build)}\n\n`,
          }
        : { status: 403, json: { error: "permission revoked" } },
    );
  });
  await page.goto(
    workspaceURL(`/projects/${build.project_slug}/builds/${build.number}`),
  );
  await expect.poll(() => headers.length).toBe(2);
  expect(headers[0]["x-artifactory-workspace"]).toBe(workspaceId);
  expect(headers[1]["last-event-id"]).toBe("17");
  await page.waitForTimeout(150);
  expect(headers).toHaveLength(2);
});
