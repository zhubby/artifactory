/**
 * [INPUT]: 依赖 Playwright、延迟 API 夹具和真实工作空间导航。
 * [OUTPUT]: 验证前台并发进度、静默轮询和未保存导航取消。
 * [POS]: 全局顶部加载条的浏览器回归边界。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { fixtureAPI, openNavigation, project, workspaceId, workspaceSlug, workspaceURL } from "./fixtures";

const workspace = { id: workspaceId, slug: workspaceSlug, name: "Build Team", role: "owner", status: "active", archived_at: null, owner_id: "user-main", created_at: "2026-11-10T08:30:00Z" };

test("top progress waits for every foreground request and releases failed reads", async ({ page }) => {
  await fixtureAPI(page);
  let releaseContext!: () => void;
  let releaseProjects!: () => void;
  const context = new Promise<void>(resolve => { releaseContext = resolve; });
  const projects = new Promise<void>(resolve => { releaseProjects = resolve; });
  await page.route("**/api/v1/workspace", async route => {
    await context;
    await route.fulfill({ json: { workspace, project_roles: { [project.id]: "admin" } } });
  });
  await page.route("**/api/v1/projects", async route => {
    await projects;
    await route.fulfill({ status: 503, json: { error: "Temporarily unavailable" } });
  });
  try {
    await page.goto(workspaceURL("/"));
    const progress = page.getByRole("progressbar", { name: "页面加载" });
    await expect(progress).toBeVisible();
    releaseContext();
    await expect(progress).toBeVisible();
    releaseProjects();
    await expect(page.locator('[data-notify][data-kind="error"]')).toContainText("Temporarily unavailable");
    await expect(progress).toBeHidden();
    await expect(page.locator(".loading-state")).toHaveCount(0);
  } finally {
    releaseContext();
    releaseProjects();
  }
});

test("workspace polling preserves cards without flashing foreground progress", async ({ page }) => {
  await fixtureAPI(page);
  let reads = 0;
  let pollStarted!: () => void;
  let releasePoll!: () => void;
  const started = new Promise<void>(resolve => { pollStarted = resolve; });
  const pending = new Promise<void>(resolve => { releasePoll = resolve; });
  await page.route("**/api/v1/workspaces", async route => {
    if (++reads > 1) {
      pollStarted();
      await pending;
    }
    await route.fulfill({ json: [workspace] });
  });
  try {
    await page.goto("/workspaces");
    await expect(page.getByRole("link", { name: "Build Team", exact: true })).toBeVisible();
    await expect(page.getByRole("progressbar")).toBeHidden();
    await started;
    // 持续超过进度条的显示延迟，确认轮询保持静默。
    await page.waitForTimeout(350);
    await expect(page.getByRole("progressbar")).toBeHidden();
    await expect(page.getByRole("link", { name: "Build Team", exact: true })).toBeVisible();
    await expect(page.locator(".loading-state")).toHaveCount(0);
  } finally {
    releasePoll();
  }
});

test("rejecting an unsaved navigation leaves no progress behind", async ({ page }) => {
  await fixtureAPI(page);
  const settings = workspaceURL("/settings/general");
  await page.goto(workspaceURL("/"));
  await openNavigation(page);
  await page.locator(".sidebar").getByRole("link", { name: "基本信息", exact: true }).click();
  await page.getByRole("button", { name: "修改工作空间资料", exact: true }).click();
  const draft = page.getByRole("dialog", { name: "修改工作空间资料" }).locator('input[name="name"]');
  await draft.fill("Keep the current workspace draft");
  await expect(page.getByRole("progressbar")).toBeHidden();
  const cdp = await page.context().newCDPSession(page);
  const { entries, currentIndex } = await cdp.send("Page.getNavigationHistory");
  await cdp.send("Page.navigateToHistoryEntry", { entryId: entries[currentIndex - 1].id });
  await page.getByRole("alertdialog", { name: "未保存的修改" })
    .getByRole("button", { name: "继续编辑", exact: true }).click();
  await expect(page).toHaveURL(settings);
  await expect(draft).toHaveValue("Keep the current workspace draft");
  await page.waitForTimeout(350);
  await expect(page.getByRole("progressbar")).toBeHidden();
});

test("leaving a workspace releases progress while its workspace lookup is still pending", async ({ page }) => {
  await fixtureAPI(page);
  let releaseLookup!: () => void;
  const lookup = new Promise<void>(resolve => { releaseLookup = resolve; });
  await page.route(`**/api/v1/workspaces/${workspaceSlug}`, async route => {
    await lookup;
    await route.fulfill({ json: workspace });
  });
  try {
    await page.goto(workspaceURL("/"));
    await expect(page.getByRole("progressbar")).toBeVisible();
    await openNavigation(page);
    await page.locator(".sidebar .brand").click();
    await expect(page).toHaveURL(/\/workspaces$/);
    await expect(page.getByRole("link", { name: "Build Team", exact: true })).toBeVisible();
    // 旧工作空间解析仍挂起，页面已离开，不得继续占用进度。
    await expect(page.getByRole("progressbar")).toBeHidden();
  } finally {
    releaseLookup();
  }
});
