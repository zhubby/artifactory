/**
 * [INPUT]: 依赖 Playwright、工作空间入口和确定性 API 夹具。
 * [OUTPUT]: 验证匿名首页、构建拓扑联动、失效会话跳转与目录首读骨架。
 * [POS]: 根路径和工作空间入口的交互与响应式回归。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { fixtureAPI, workspaceId, workspaceSlug, workspaceURL } from "./fixtures";
import type { Workspace } from "../../src/lib/types";

const workspaces: Workspace[] = [
  { id: workspaceId, slug: workspaceSlug, name: "Build Team", role: "owner", status: "active", archived_at: null, owner_id: "user-main", created_at: "2026-11-10T08:30:00Z" },
  { id: "workspace-beta", slug: "beta-library", name: "Beta 团队工作空间".repeat(5), role: "member", status: "archived", archived_at: "2026-11-19T08:30:00Z", owner_id: "other", created_at: "2026-11-10T08:30:00Z" },
];

test("the public home opens directly and links to login and registration", async ({ page }) => {
  const response = await page.request.get("/", { maxRedirects: 0 });
  expect(response.status()).toBe(200);

  let accountRequests = 0;
  await page.route("**/api/v1/auth/me", route => {
    accountRequests++;
    return route.fulfill({ status: 401, json: { error: "Unauthenticated" } });
  });
  await page.route("**/api/v1/auth/config", route =>
    route.fulfill({ json: { registration_enabled: true } }),
  );
  await page.goto("/");
  await expect(page).toHaveURL("/");
  await expect(page.getByRole("heading", { level: 1, name: /从 Git 事件，\s*到版本交付。/ })).toBeVisible();
  const navigation = page.getByRole("banner").getByRole("navigation");
  await expect(page.getByRole("main").getByRole("link", { name: /^(登录|注册)$/ })).toHaveCount(0);

  await navigation.getByRole("link", { name: "登录", exact: true }).click();
  await expect(page).toHaveURL("/login");
  await expect(page.locator('input[name="username"]')).toBeVisible();

  await page.goto("/");
  await navigation.getByRole("link", { name: "注册", exact: true }).click();
  await expect(page).toHaveURL("/register");
  await expect(page.locator('input[name="confirmPassword"]')).toBeVisible();
  expect(accountRequests).toBe(0);
});

test("the public topology and workflow tabs share the selected step", async ({ page }) => {
  await page.goto("/");
  const version = page.getByRole("button", { name: /项目版本/ });
  const match = page.getByRole("tab", { name: "匹配版本", exact: true });
  const detail = page.getByRole("tabpanel");

  await version.click();
  await expect(version).toHaveAttribute("aria-pressed", "true");
  await expect(match).toHaveAttribute("aria-selected", "true");
  await expect(detail).toContainText("v2.4.0");

  await match.press("ArrowRight");
  const buildTab = page.getByRole("tab", { name: "执行构建", exact: true });
  await expect(buildTab).toBeFocused();
  await expect(buildTab).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("button", { name: "多目标构建", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(detail).toContainText("BuildKit");

  await buildTab.press("End");
  const publishTab = page.getByRole("tab", { name: "核验发布", exact: true });
  await expect(publishTab).toBeFocused();
  await expect(page.getByRole("button", { name: "核验发布", exact: true })).toHaveAttribute("aria-pressed", "true");

  await publishTab.press("Home");
  await expect(page.getByRole("tab", { name: "接收事件", exact: true })).toBeFocused();
  await expect(detail).toContainText("release.published");
});

for (const path of ["/", "/workspaces"]) {
  test(`${path}: an expired session goes to login without showing workspace data or an error`, async ({ page, context, baseURL }) => {
    await context.addCookies([{ name: "artifactory_session", value: "expired", url: baseURL!, httpOnly: true }]);
    await page.addInitScript(() => {
      new MutationObserver(() => {
        if (document.querySelector('.hall-title button:enabled, a.hall-workspace-row, [data-notify][data-kind="error"]')) {
          sessionStorage.setItem("session-check-flash", "true");
        }
      }).observe(document, { childList: true, subtree: true });
    });
    const responseGate = Promise.withResolvers<void>();
    await page.route("**/api/v1/auth/config", route => route.fulfill({ json: { registration_enabled: false } }));
    await page.route("**/api/v1/auth/me", async route => {
      await responseGate.promise;
      await route.fulfill({ status: 401, json: { error: "Unauthenticated" } });
    });
    const checking = page.waitForRequest("**/api/v1/auth/me");
    await page.goto(path);
    try {
      await checking;
      await expect(page).toHaveURL(path);
      await expect(page.locator(".loading-state")).toBeVisible();
      if (path === "/") {
        await expect(page.locator(".workspace-hall")).toHaveCount(0);
      } else {
        await expect(page.locator(".workspace-hall .hall-workspace-row").first()).toBeVisible();
        await expect(page.getByRole("button", { name: "创建工作空间" })).toBeDisabled();
      }
    } finally {
      responseGate.resolve();
    }
    await expect(page).toHaveURL("/login");
    await expect(page.locator('input[name="username"]')).toBeVisible();
    expect(await page.evaluate(() => sessionStorage.getItem("session-check-flash"))).toBeNull();
  });
}

test("the home entry offers retry when the session check fails", async ({ page, context, baseURL }) => {
  await context.addCookies([{ name: "artifactory_session", value: "fixture-session", url: baseURL!, httpOnly: true }]);
  await fixtureAPI(page);
  let accountAvailable = false;
  await page.route("**/api/v1/auth/me", route => accountAvailable
    ? route.fallback()
    : route.fulfill({ status: 503, json: { error: "Account unavailable" } }));
  await page.goto("/");
  const retry = page.getByRole("button", { name: "重试", exact: true });
  await expect(retry).toBeVisible();
  await expect(page).toHaveURL("/");
  await expect(page.locator(".workspace-hall")).toHaveCount(0);
  accountAvailable = true;
  await retry.click();
  await expect(page).toHaveURL("/workspaces");
  await expect(page.getByRole("heading", { name: "工作空间", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Build Team", exact: true })).toBeVisible();
});

test("workspace creation works on an ordinary HTTP origin and keeps retries idempotent", async ({ page, context, baseURL }) => {
    const origin = "http://artifactory-http.test";
    await context.route(`${origin}/**`, async route => {
      const url = new URL(route.request().url());
      await route.fulfill({ response: await route.fetch({ url: `${baseURL}${url.pathname}${url.search}` }) });
    });
    await fixtureAPI(page);
    const keys: string[] = [];
    await page.route("**/api/v1/workspaces", async route => {
      if (route.request().method() === "GET") return route.fulfill({ json: [] });
      keys.push(route.request().postDataJSON().idempotency_key);
      if (keys.length === 1) return route.abort("failed");
      return route.fulfill({ json: { id: workspaceId, slug: workspaceSlug } });
    });
    await page.goto(`${origin}/workspaces`);
    expect(await page.evaluate(() => window.isSecureContext)).toBe(false);
    expect(await page.evaluate(() => typeof crypto.randomUUID)).toBe("undefined");
    await page.getByRole("main").getByRole("button", { name: "创建工作空间", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "创建工作空间", exact: true });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("textbox", { name: "工作空间名称", exact: true }).fill("HTTP Team");
    await dialog.getByRole("button", { name: "创建工作空间", exact: true }).click();
    await expect(page.locator('[data-notify][data-kind="error"]')).toContainText("无法连接服务");
    await expect(dialog.getByRole("textbox")).toHaveValue("HTTP Team");
    await dialog.getByRole("button", { name: "创建工作空间", exact: true }).click();
    await expect(page).toHaveURL(`${origin}/workspaces/${workspaceSlug}/projects`);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(keys[1]).toBe(keys[0]);
});

test("workspace hall preserves its layout through the account and directory reads", async ({ page }, info) => {
  await fixtureAPI(page);
  const account = Promise.withResolvers<void>();
  const directory = Promise.withResolvers<void>();
  await page.route("**/api/v1/auth/me", async route => {
    await account.promise;
    await route.fallback();
  });
  await page.route("**/api/v1/workspaces", async route => {
    await directory.promise;
    await route.fulfill({ json: workspaces });
  });
  const hall = page.locator(".workspace-hall");
  const loading = hall.locator(".loading-state");
  const firstRow = hall.locator(".hall-workspace-row").first();
  const search = hall.getByRole("searchbox");
  const create = hall.getByRole("button", { name: "创建工作空间", exact: true });
  const layout = () => Promise.all([
    hall.locator(".hall-header").boundingBox(),
    hall.locator(".hall-title").boundingBox(),
    hall.locator(".hall-search").boundingBox(),
    hall.locator(".hall-results").boundingBox(),
    firstRow.boundingBox(),
  ]);
  let initial: Awaited<ReturnType<typeof layout>>;
  try {
    await page.goto("/workspaces");
    await expect(loading).toHaveAttribute("aria-busy", "true");
    await expect(firstRow).toBeVisible();
    await expect(create).toBeDisabled();
    await expect(search).toHaveCount(0);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    initial = await layout();
    expect(initial.every(Boolean)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.screenshot({ path: info.outputPath("workspace-hall-loading.png") });

    const readingDirectory = page.waitForRequest("**/api/v1/workspaces");
    account.resolve();
    await readingDirectory;
    await expect(create).toBeEnabled();
    await expect(search).toBeVisible();
    await expect(loading).toBeVisible();
    expect(await layout()).toEqual(initial);
  } finally {
    account.resolve();
    directory.resolve();
  }
  await expect(loading).toHaveCount(0);
  await expect(hall.getByRole("link", { name: "Build Team", exact: true })).toBeVisible();
  expect(await layout()).toEqual(initial);
  await page.screenshot({ path: info.outputPath("workspace-hall-ready.png") });
});

test("workspace hall stacks full-width rows with one project entry per workspace", async ({ page }, info) => {
  await fixtureAPI(page);
  await page.route("**/api/v1/workspaces", route => route.fulfill({ json: workspaces }));
  await page.route("**/api/v1/operations", route => route.fulfill({ json: [{
    id: "old-operation", workspace_id: workspaceId, project_id: null, slug: "removed-workspace",
    action: "delete", state: "succeeded", phase: "done", blockers: [], counts: {},
    error: null, created_at: "2026-11-20T00:00:00Z", updated_at: "2026-11-20T00:00:00Z",
  }] }));
  await page.goto("/workspaces");
  const directory = page.getByRole("region", { name: "工作空间", exact: true });
  const rows = directory.getByRole("listitem");
  const search = directory.getByRole("searchbox", { name: "搜索工作空间", exact: true });
  const resultCount = directory.getByRole("status");
  await expect(rows).toHaveCount(2);
  await expect(resultCount).toHaveText("2 个工作空间");
  await expect(rows.locator(".status")).toHaveCount(0);
  await expect(rows.getByText(/^(所有者|成员)$/)).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "操作进度", exact: true })).toHaveCount(0);
  await expect(page.getByText("removed-workspace", { exact: true })).toHaveCount(0);
  const first = (await rows.nth(0).boundingBox())!;
  const second = (await rows.nth(1).boundingBox())!;
  const searchBox = (await directory.locator(".hall-search").boundingBox())!;
  const heading = page.getByRole("heading", { name: "工作空间", exact: true, level: 1 });
  const headingBox = (await heading.boundingBox())!;
  expect(headingBox.y + headingBox.height).toBeLessThan(searchBox.y);
  expect(searchBox.y + searchBox.height).toBeLessThan(first.y);
  expect(first.x).toBeCloseTo(searchBox.x, 0);
  expect(first.width).toBeCloseTo(searchBox.width, 0);
  expect(second.x).toBeCloseTo(first.x, 0);
  expect(second.width).toBeCloseTo(first.width, 0);
  expect(second.y).toBeGreaterThanOrEqual(first.y + first.height);
  for (const [index, workspace] of workspaces.entries()) {
    const row = rows.nth(index);
    const entry = row.getByRole("link", { name: workspace.name, exact: true });
    await expect(row.getByRole("link")).toHaveCount(1);
    await expect(entry).toHaveAttribute("href", `/workspaces/${workspace.slug}/projects`);
    await expect(entry).toHaveAccessibleDescription(workspace.slug);
    const rowBox = (await row.boundingBox())!;
    const entryBox = (await entry.boundingBox())!;
    expect(entryBox.width).toBeCloseTo(rowBox.width, 0);
    expect(rowBox.height - entryBox.height).toBeLessThan(2);
  }
  await search.fill("BETA-LIBRARY");
  await expect(rows).toHaveCount(1);
  await expect(resultCount).toHaveText("显示 1 个工作空间，共 2 个。");
  await expect(page.getByRole("link", { name: workspaces[1].name, exact: true })).toBeVisible();
  await search.fill("unknown-workspace");
  await expect(page.getByRole("heading", { name: "没有匹配的结果", exact: true })).toBeVisible();
  await directory.getByRole("button", { name: "清除搜索", exact: true }).first().click();
  await expect(search).toBeFocused();
  await expect(rows).toHaveCount(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await heading.click();
  await page.screenshot({ path: info.outputPath("workspace-hall-directory.png"), fullPage: true });
  await rows.first().click({ position: { x: first.width - 4, y: 10 } });
  await expect(page).toHaveURL(workspaceURL("/projects"));
  await page.goBack();
  await search.focus();
  await page.keyboard.press("Tab");
  await expect(rows.first().getByRole("link")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(workspaceURL("/projects"));
});

test("workspace hall ends the initial skeleton on failure and offers retry", async ({ page }) => {
  await fixtureAPI(page);
  let fail = true;
  await page.route("**/api/v1/workspaces", route => fail
    ? route.fulfill({ status: 503, json: { error: "Workspace list unavailable" } })
    : route.fulfill({ json: workspaces }));
  await page.goto("/workspaces");
  await expect(page.locator('[data-notify][data-kind="error"]')).toContainText("Workspace list unavailable");
  await expect(page.locator(".hall-main .loading-state")).toHaveCount(0);
  fail = false;
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await expect(page.getByRole("link", { name: "Build Team", exact: true })).toBeVisible();
});
