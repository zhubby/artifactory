/**
 * [INPUT]: 依赖设置分区、必需选项接口和可控首读与轮询响应。
 * [OUTPUT]: 验证设置首读、Git 凭据新增与编辑、凭据标签隔离和授权弹窗。
 * [POS]: 设置数据生命周期回归；草稿只随明确分区导航重置。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { fixtureAPI, openNavigation, project, tenantURL } from "./fixtures";

const reads = [
  { name: "project signing preview", path: `/projects/${project.slug}/settings/signing`, api: `/projects/${project.id}/signing-preview`, heading: "默认签名方案", result: [], empty: "项目尚未设置默认签名方案。" },
  { name: "image credentials", path: `/projects/${project.slug}/settings/credentials`, tab: "镜像凭据", api: `/projects/${project.id}/image-credentials`, heading: "镜像与构建凭据", result: [], empty: "暂无镜像与构建凭据" },
  { name: "tenant invitations", path: "/settings/members", api: "/tenant/invitations", heading: "邀请链接", result: [] },
  { name: "OTA pools", path: "/settings/emissary", tab: "节点池升级策略", api: "/pools", heading: "节点池升级策略", result: [] },
  { name: "OTA history", path: "/settings/emissary", tab: "升级执行记录", api: "/emissary-updates", heading: "升级执行记录", result: [] },
  { name: "Emissary target version", path: "/settings/emissary", tab: "版本", api: "/emissary-version", heading: "Emissary 目标版本", result: { product_version: "0.2.0", release_id: null, release_version: null, release_status: "missing" } },
  { name: "lifecycle impact", path: `/projects/${project.slug}/settings/lifecycle`, api: `/projects/${project.id}/lifecycle`, heading: "空间生命周期", result: { projects: 1, builds: 12, artifacts: 4, devices: 0 } },
  { name: "lifecycle operations", path: `/projects/${project.slug}/settings/lifecycle`, api: "/operations", heading: "空间生命周期", result: [] },
];

for (const scenario of reads) {
  test(`${scenario.name}: first read shows a skeleton, failure ends it and retry recovers`, async ({ page }) => {
    await fixtureAPI(page);
    if (scenario.name === "project signing preview")
      await page.route("**/api/v1/signing/profiles", route => route.fulfill({ json: [] }));
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    let fail = true;
    let calls = 0;
    await page.route(`**/api/v1${scenario.api}`, async route => {
      calls++;
      if (fail) {
        await pending;
        return route.fulfill({ status: 503, json: { error: `${scenario.name} unavailable` } });
      }
      return route.fulfill({ json: scenario.result });
    });
    try {
      await page.goto(tenantURL(scenario.path));
      if (scenario.tab) await page.getByRole("tab", { name: scenario.tab, exact: true }).click();
      const panel = page.locator("main section.panel").filter({ has: page.getByRole("heading", { name: scenario.heading, exact: true }) });
      await expect(panel.locator(".loading-state").first()).toBeVisible();
      if (scenario.empty) await expect(panel.getByText(scenario.empty, { exact: true })).toHaveCount(0);
      if (scenario.name.startsWith("lifecycle")) await expect(panel.locator(".lifecycle-actions button:enabled")).toHaveCount(0);
      release();
      await expect(page.locator('[data-notify][data-kind="error"]')).toContainText(`${scenario.name} unavailable`);
      await expect(panel.locator(".loading-state")).toHaveCount(0);
      fail = false;
      await page.locator("main").getByRole("button", { name: "重试", exact: true }).click();
      await expect.poll(() => calls).toBeGreaterThan(1);
      await expect(panel.locator(".loading-state")).toHaveCount(0);
      await expect(page.locator('[data-notify][data-kind="error"]')).toHaveCount(0);
      if (scenario.empty) await expect(panel.getByText(scenario.empty, { exact: true })).toBeVisible();
    } finally { release(); }
  });
}

test("project resources load independently and the Git list recovers its credential names", async ({ page }) => {
  const events = await fixtureAPI(page);
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  let failed = true;
  let credentialReads = 0;
  await page.route("**/api/v1/credentials", async route => {
    credentialReads++;
    if (failed) {
      await pending;
      return route.fulfill({ status: 503, json: { error: "源码凭据暂不可用" } });
    }
    return route.fulfill({ json: [{ id: "credential-main", name: "Read-only deploy", kind: "https", created_at: "2026-11-10T08:30:00Z" }] });
  });
  try {
    await page.goto(tenantURL(`/projects/${project.slug}/settings/resources`));
    const resources = page.locator(".management-section").filter({ has: page.getByRole("heading", { name: "共享资源", exact: true }) });
    await expect(resources.getByRole("list", { name: "授权节点池", exact: true })).toHaveText("default");
    await expect(resources.locator("form")).toHaveCount(0);
    expect(credentialReads).toBe(0);
    await page.goto(tenantURL(`/projects/${project.slug}/settings/credentials`));
    const git = page.getByRole("tabpanel", { name: "Git 凭据", exact: true });
    await expect(git.locator(".loading-state")).toBeVisible();
    await expect(git.locator("form")).toHaveCount(0);
    release();
    await expect(page.locator('[data-notify][data-kind="error"]')).toContainText("源码凭据暂不可用");
    await expect(git.locator(".loading-state")).toHaveCount(0);
    await expect(git.locator("form")).toHaveCount(0);
    failed = false;
    await git.getByRole("button", { name: "重试", exact: true }).click();
    await expect(git.getByText("Read-only deploy", { exact: true })).toBeVisible();
    await expect(git.getByText("HTTPS", { exact: true })).toBeVisible();
    await expect(git.locator("form")).toHaveCount(0);
    await git.getByRole("button", { name: "修改 Git 凭据授权", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "修改 Git 凭据授权", exact: true });
    const option = editor.locator("label").filter({ has: page.getByRole("checkbox", { name: /Read-only deploy/ }) });
    await expect(option.getByRole("checkbox")).toBeChecked();
    await expect(option.locator("svg.lucide-git-branch")).toBeVisible();
    await expect(option.locator(".tag")).toHaveText("HTTPS");
    expect(events.writes).toEqual([]);
  } finally { release(); }
});

test("OTA pool policies wait for the product version and offer no arbitrary target", async ({ page }) => {
  await fixtureAPI(page);
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/v1/emissary-version", async route => {
    await pending;
    return route.fulfill({ json: { product_version: "0.2.0", release_id: "release-ota", release_version: "v0.2.0", release_status: "ready" } });
  });
  try {
    await page.goto(tenantURL("/settings/emissary"));
    await page.getByRole("tab", { name: "节点池升级策略", exact: true }).click();
    const pools = page.locator("section.panel").filter({ has: page.getByRole("heading", { name: "节点池升级策略", exact: true }) });
    await expect(pools.locator(".loading-state")).toBeVisible();
    await expect(pools.locator("form")).toHaveCount(0);
    await expect(pools.getByRole("button", { name: "修改升级策略" })).toHaveCount(0);
    release();
    await expect(pools).toContainText("Emissary 目标版本");
    await expect(pools).toContainText("0.2.0");
    await pools.getByRole("button", { name: "修改升级策略" }).click();
    const modal = page.getByRole("dialog", { name: "修改升级策略" });
    await expect(modal.getByRole("spinbutton")).toBeVisible();
    await expect(modal.getByRole("combobox")).toHaveCount(0);
  } finally { release(); }
});

test("settings section changes discard previous rows until their own data arrives", async ({ page }) => {
  await fixtureAPI(page);
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/v1/credentials", async route => {
    await pending;
    return route.fulfill({ json: [{ id: "credential-main", name: "Read-only deploy", kind: "https", created_at: "2026-11-10T08:30:00Z" }] });
  });
  try {
    await page.goto(tenantURL("/settings/tokens"));
    const security = page.getByRole("button", { name: "打开个人安全设置", exact: true });
    await security.click();
    await expect(page.getByRole("cell", { name: "Desktop release", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(security).toBeFocused();
    await openNavigation(page);
    await page.locator(".sidebar").getByRole("link", { name: "Git 凭据", exact: true }).click();
    await expect(page).toHaveURL(tenantURL("/settings/credentials"));
    await expect(page.locator("main .loading-state")).toBeVisible();
    await expect(page.getByRole("cell", { name: /^Desktop release(?:\s|$)/ })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "暂无记录", exact: true })).toHaveCount(0);
    release();
    await expect(page.getByRole("cell", { name: "Read-only deploy", exact: true })).toBeVisible();
    await expect(page.getByRole("cell", { name: /^Desktop release(?:\s|$)/ })).toHaveCount(0);
  } finally { release(); }
});

test("the Git credential dialog protects its draft and refreshes after a successful retry", async ({ page }) => {
  await fixtureAPI(page);
  const credential = { id: "credential-created", name: "Read-only build", kind: "https", source_origin: "https://git.example.com", created_at: "2026-11-10T08:30:00Z" };
  const writes: unknown[] = [];
  await page.route("**/api/v1/credentials", route => {
    if (route.request().method() === "GET") return route.fulfill({ json: writes.length === 2 ? [credential] : [] });
    writes.push(route.request().postDataJSON());
    return writes.length === 1
      ? route.fulfill({ status: 503, json: { error: "暂时无法保存 Git 凭据" } })
      : route.fulfill({ json: { id: credential.id } });
  });

  await page.goto(tenantURL("/settings/credentials"));
  const add = page.getByRole("button", { name: "添加凭据", exact: true });
  const dialog = page.getByRole("dialog", { name: "添加只读 Git 凭据", exact: true });
  const name = dialog.getByRole("textbox", { name: "凭据名称", exact: true });
  const origin = dialog.getByRole("textbox", { name: "Git 服务器地址", exact: true });
  const secret = dialog.locator('input[name="secret"]');
  const discard = page.getByRole("alertdialog");
  await add.click();
  await expect(name).toBeFocused();
  await expect(origin).toBeVisible();
  await expect(origin).not.toHaveAttribute("required");
  await name.fill("Discarded draft");
  await origin.fill("https://draft.example.com");
  await secret.fill("discarded-test-token");
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(discard).toBeVisible();
  await discard.getByRole("button", { name: "放弃修改", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(add).toBeFocused();
  expect(writes).toEqual([]);

  await add.click();
  await expect(name).toHaveValue("");
  await expect(origin).toHaveValue("");
  await expect(secret).toHaveValue("");
  await name.fill(credential.name);
  await origin.fill(` ${credential.source_origin} `);
  await secret.fill("fixture-token");
  const save = dialog.getByRole("button", { name: "保存", exact: true });
  await save.click();
  await expect(page.locator('[data-notify][data-kind="error"]')).toContainText("暂时无法保存 Git 凭据");
  await expect(secret).toHaveValue("fixture-token");
  await expect(origin).toHaveValue(` ${credential.source_origin} `);
  await save.click();
  await expect(dialog).toBeHidden();
  await expect(add).toBeFocused();
  await expect(page.getByRole("cell", { name: credential.name, exact: true })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Git 服务器地址", exact: true })).toBeVisible();
  await expect(page.getByRole("cell", { name: credential.source_origin, exact: true })).toBeVisible();
  const expected = { name: credential.name, kind: "https", username: "", secret: "fixture-token", known_hosts: "", source_origin: credential.source_origin };
  expect(writes).toEqual([expected, expected]);
});

test("editing a Git credential preserves stored secrets on rename and supports rotation", async ({ page }, info) => {
  await fixtureAPI(page);
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 760 });
  const credential = {
    id: "credential-edit",
    name: "Build server",
    kind: "https",
    source_origin: "https://git.example.com",
    created_at: "2026-11-10T08:30:00Z",
  };
  const writes: unknown[] = [];
  await page.route("**/api/v1/credentials", route => {
    expect(route.request().method()).toBe("GET");
    return route.fulfill({ json: [credential] });
  });
  await page.route(`**/api/v1/credentials/${credential.id}`, route => {
    expect(route.request().method()).toBe("PUT");
    const update = route.request().postDataJSON();
    writes.push(update);
    if (writes.length === 1) {
      return route.fulfill({ status: 503, json: { error: "暂时无法保存 Git 凭据" } });
    }
    credential.name = update.name;
    credential.source_origin = update.source_origin;
    return route.fulfill({ json: { ok: true } });
  });

  await page.goto(tenantURL("/settings/credentials"));
  const edit = (name: string) => page.getByRole("button", { name: `编辑 Git 凭据 ${name}`, exact: true });
  const dialog = page.getByRole("dialog", { name: "编辑 Git 凭据", exact: true });
  const name = dialog.getByRole("textbox", { name: "凭据名称", exact: true });
  const address = dialog.getByRole("textbox", { name: "Git 服务器地址", exact: true });
  const username = dialog.locator('input[name="username"]');
  const secret = dialog.locator('input[name="secret"]');
  const save = dialog.getByRole("button", { name: "保存", exact: true });

  await edit("Build server").click();
  await expect(name).toBeFocused();
  await expect(name).toHaveValue("Build server");
  await expect(address).toHaveValue("https://git.example.com");
  await expect(username).toHaveValue("");
  await expect(secret).toHaveValue("");
  await dialog.screenshot({ path: info.outputPath("git-credential-edit.png") });
  await name.fill("Renamed build server");
  await save.click();
  await expect(page.locator('[data-notify][data-kind="error"]')).toContainText("暂时无法保存 Git 凭据");
  await expect(name).toHaveValue("Renamed build server");
  await expect(address).toHaveValue("https://git.example.com");
  await expect(secret).toHaveValue("");
  await save.click();
  await expect(dialog).toBeHidden();
  await expect(edit("Renamed build server")).toBeFocused();
  await expect(page.getByRole("cell", { name: "Renamed build server", exact: true })).toBeVisible();
  const rename = { name: "Renamed build server", kind: "https", source_origin: "https://git.example.com" };
  expect(writes).toEqual([rename, rename]);

  await edit("Renamed build server").click();
  await expect(name).toHaveValue(rename.name);
  await expect(secret).toHaveValue("");
  await address.fill("https://git-new.example.com:8443");
  await username.fill("oauth2");
  await secret.fill("rotated-fixture-token");
  await save.click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("cell", { name: "https://git-new.example.com:8443", exact: true })).toBeVisible();
  expect(writes).toEqual([rename, rename, {
    ...rename,
    source_origin: "https://git-new.example.com:8443",
    username: "oauth2",
    secret: "rotated-fixture-token",
  }]);
  await edit("Renamed build server").click();
  await expect(address).toHaveValue("https://git-new.example.com:8443");
  await expect(username).toHaveValue("");
  await expect(secret).toHaveValue("");
});

test("project credential tabs isolate records and the Git dialog restores and replaces selections", async ({ page }, info) => {
  await fixtureAPI(page);
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 760 });
  const credentials = [
    { id: "credential-main", name: "Read-only deploy", kind: "https", source_origin: "https://git.example.com:8443" },
    { id: "credential-old", name: "Private modules", kind: "https" },
    { id: "credential-shared", name: "Shared modules", kind: "https" },
    { id: "credential-new", name: "New deploy", kind: "https" },
  ];
  let saved = {
    credential_id: "credential-main" as string | null,
    source_credentials: [
      { repository_url: "https://git.example.com/team/private.git", credential_id: "credential-old" },
    ] as { credential_id: string; repository_url?: string }[],
  };
  let imageReads = 0;
  await page.route(`**/api/v1/projects/${project.id}/image-credentials`, route => {
    imageReads++;
    return route.fulfill({ json: [] });
  });
  await page.route("**/api/v1/credentials", route => route.fulfill({ json: credentials }));
  await page.route(`**/api/v1/projects/by-slug/${project.slug}`, route => route.fulfill({
    json: { ...project, ...saved },
  }));
  await page.route(`**/api/v1/projects/${project.id}`, route => {
    expect(route.request().method()).toBe("PATCH");
    const { credential_id, source_credentials } = route.request().postDataJSON();
    saved = { credential_id, source_credentials };
    return route.fulfill({ json: { ...project, ...saved } });
  });
  await page.goto(tenantURL(`/projects/${project.slug}/settings/credentials`));
  const gitTab = page.getByRole("tab", { name: "Git 凭据", exact: true });
  const imageTab = page.getByRole("tab", { name: "镜像凭据", exact: true });
  const git = page.getByRole("tabpanel", { name: "Git 凭据", exact: true });
  const edit = git.getByRole("button", { name: "修改 Git 凭据授权", exact: true });
  const dialog = page.getByRole("dialog", { name: "修改 Git 凭据授权", exact: true });
  await expect(gitTab).toHaveAttribute("aria-selected", "true");
  await expect(git.getByText("Read-only deploy", { exact: true })).toBeVisible();
  await expect(git.getByText("https://git.example.com:8443", { exact: true })).toBeVisible();
  await expect(git.getByText("Private modules", { exact: true })).toBeVisible();
  await expect(git.getByText("Shared modules", { exact: true })).toHaveCount(0);
  await expect(git.getByText("New deploy", { exact: true })).toHaveCount(0);
  await expect(page.locator("main form")).toHaveCount(0);
  expect(imageReads).toBe(0);
  await gitTab.press("ArrowRight");
  await expect(imageTab).toBeFocused();
  await expect(imageTab).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("tabpanel", { name: "镜像凭据" }).getByText("暂无镜像与构建凭据", { exact: true })).toBeVisible();
  await expect(git).toHaveCount(0);
  expect(imageReads).toBeGreaterThan(0);
  await imageTab.press("ArrowLeft");
  await expect(gitTab).toBeFocused();
  await expect(gitTab).toHaveAttribute("aria-selected", "true");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await page.screenshot({ path: info.outputPath("project-git-credentials.png") });
  await edit.click();
  const main = dialog.getByRole("checkbox", { name: /Read-only deploy.*https:\/\/git\.example\.com:8443/ });
  const previous = dialog.getByRole("checkbox", { name: /Private modules/ });
  const shared = dialog.getByRole("checkbox", { name: /Shared modules/ });
  const replacement = dialog.getByRole("checkbox", { name: /New deploy/ });
  await expect(main).toBeChecked();
  await expect(previous).toBeChecked();
  await expect(dialog.getByText("主仓库凭据（旧方式）", { exact: true })).toHaveCount(0);
  await dialog.screenshot({ path: info.outputPath("project-git-credentials-edit.png") });
  await shared.check();
  await replacement.check();
  await main.uncheck();
  await previous.uncheck();
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => saved).toEqual({
    credential_id: null,
    source_credentials: [{ credential_id: "credential-shared" }, { credential_id: "credential-new" }],
  });
  await expect(dialog).toBeHidden();
  await expect(edit).toBeFocused();
  await expect(git.getByText("Shared modules", { exact: true })).toBeVisible();
  await expect(git.getByText("New deploy", { exact: true })).toBeVisible();
  await expect(git.getByText("Read-only deploy", { exact: true })).toHaveCount(0);
  await expect(git.getByText("Private modules", { exact: true })).toHaveCount(0);
  await page.reload();
  await edit.click();
  await expect(shared).toBeChecked();
  await expect(replacement).toBeChecked();
  await expect(main).not.toBeChecked();
  await expect(previous).not.toBeChecked();
});

test("deleting a Git credential requires confirmation and allows retry after a conflict", async ({ page }) => {
  await fixtureAPI(page);
  const credential = { id: "credential-main", name: "Read-only deploy", kind: "https", created_at: "2026-11-10T08:30:00Z" };
  let deleted = false;
  const writes: string[] = [];
  await page.route("**/api/v1/credentials", route => route.fulfill({ json: deleted ? [] : [credential] }));
  await page.route(`**/api/v1/credentials/${credential.id}`, async route => {
    writes.push(route.request().method());
    if (writes.length === 1) {
      return route.fulfill({ status: 409, json: { error: "Git credential is still referenced by projects, builds or source tasks" } });
    }
    deleted = true;
    return route.fulfill({ json: { ok: true } });
  });

  await page.goto(tenantURL("/settings/credentials"));
  const table = page.getByRole("table");
  const row = table.getByRole("row").filter({ hasText: credential.name });
  await expect(table.getByRole("columnheader", { name: "操作", exact: true })).toBeVisible();
  await expect(row.getByRole("cell", { name: "https", exact: true })).toBeVisible();
  const remove = row.getByRole("button", { name: `删除 Git 凭据 ${credential.name}`, exact: true });
  const dialog = page.getByRole("dialog", { name: "删除 Git 凭据", exact: true });
  const cancel = dialog.getByRole("button", { name: "取消", exact: true });

  await remove.focus();
  await page.keyboard.press("Enter");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(credential.name);
  await expect(cancel).toBeFocused();
  expect(writes).toEqual([]);
  await cancel.click();
  await expect(dialog).toBeHidden();
  await expect(remove).toBeFocused();
  expect(writes).toEqual([]);

  await remove.click();
  const confirm = dialog.getByRole("button", { name: "删除 Git 凭据", exact: true });
  await confirm.click();
  await expect(page.locator('[data-notify][data-kind="error"]')).toContainText("项目、构建或源码任务仍在引用此 Git 凭据。");
  await expect(dialog).toBeVisible();
  expect(writes).toEqual(["DELETE"]);

  await confirm.click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("heading", { name: "暂无记录", exact: true })).toBeVisible();
  await expect(row).toHaveCount(0);
  expect(writes).toEqual(["DELETE", "DELETE"]);
});

test("OTA background history refresh retains rows and an unsaved pool policy draft", async ({ page }) => {
  await page.clock.install();
  await fixtureAPI(page);
  let reads = 0;
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/v1/emissary-updates", async route => {
    if (++reads > 1) await pending;
    return route.fulfill({ json: [{ id: "update-main", node_id: "node-main", node_name: "Mac Studio", previous_version: "v0.1.0", version: "v0.2.0", status: "queued", updated_at: "2026-11-24T08:30:00Z", finished_at: null }] });
  });
  try {
    await page.goto(tenantURL("/settings/emissary"));
    const ota = page.getByTestId("emissary-settings");
    const policies = ota.getByRole("tab", { name: "节点池升级策略", exact: true });
    const history = ota.getByRole("tab", { name: "升级执行记录", exact: true });
    const row = ota.getByRole("cell", { name: "Mac Studio", exact: true });
    await history.click();
    await expect(row).toBeVisible();
    await policies.click();
    const edit = ota.getByRole("button", { name: "修改升级策略" });
    await edit.click();
    const modal = page.getByRole("dialog", { name: "修改升级策略" });
    const concurrency = modal.getByRole("spinbutton", { name: "同时升级节点数" });
    await concurrency.fill("7");
    await page.clock.fastForward(3100);
    await expect.poll(() => reads).toBeGreaterThan(1);
    await expect(concurrency).toHaveValue("7");
    await expect(ota.locator(".loading-state")).toHaveCount(0);
    await expect(page.getByRole("progressbar", { name: "页面加载", exact: true })).toBeHidden();
    release();
    await modal.getByRole("button", { name: "取消", exact: true }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "放弃修改" }).click();
    await expect(edit).toBeFocused();
    await history.click();
    await expect(row).toBeVisible();
  } finally { release(); }
});
