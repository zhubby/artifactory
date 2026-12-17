/**
 * [INPUT]: 依赖延迟 API 夹具、交付历史分页响应与真实控制台组件。
 * [OUTPUT]: 比对目录行高、交付表格列、概览布局、失败收尾与日志分页。
 * [POS]: 加载界面的行为回归，不替代后台接口验收。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { build, fixtureAPI, project, release, workspaceURL } from "./fixtures";

for (const entry of [
  { path: "/projects", request: "/projects", layout: ".project-grid", row: ".project-card" },
  { path: "/nodes", request: "/nodes", layout: ".node-grid", row: ".node-card" },
  { path: "/pools", request: "/pools", layout: ".node-pool-grid", row: ".node-pool-card" },
]) {
  test(`${entry.path} skeleton uses the directory row layout`, async ({ page }, info) => {
    await fixtureAPI(page);
    const pending = Promise.withResolvers<void>();
    await page.route(url => url.pathname === `/api/v1${entry.request}`, async route => {
      await pending.promise;
      await route.fallback();
    });
    const content = page.locator("#workspace-content");
    const loading = content.locator(`.loading-state ${entry.layout}`);
    const first = loading.locator(entry.row).first();
    let height = 0;
    try {
      await page.goto(workspaceURL(entry.path));
      await expect(loading).toHaveClass(/\bis-list\b/);
      await expect(first).toBeVisible();
      if (entry.path !== "/projects") {
        await page.getByRole("button", { name: "卡片视图", exact: true }).click();
        await expect(loading).not.toHaveClass(/\bis-list\b/);
        await page.getByRole("button", { name: "列表视图", exact: true }).click();
        await expect(loading).toHaveClass(/\bis-list\b/);
      }
      height = (await first.boundingBox())!.height;
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await page.screenshot({ path: info.outputPath("loading.png") });
    } finally {
      pending.resolve();
    }
    await expect(loading).toHaveCount(0);
    const realRow = content.locator(`${entry.layout}.is-list ${entry.row}`).first();
    await expect(realRow).toBeVisible();
    expect((await realRow.boundingBox())!.height).toBe(height);
    await page.screenshot({ path: info.outputPath("ready.png") });
  });
}

for (const entry of [
  { section: "releases", table: ".delivery-release-table", columns: 5 },
  { section: "builds", table: ".delivery-build-table", columns: 7 },
  { section: "artifacts", table: ".delivery-artifact-table", columns: 5 },
  { section: "images", table: ".delivery-image-table", columns: 5 },
]) {
  test(`${entry.section} keeps the table columns in the first read`, async ({ page }) => {
    await fixtureAPI(page);
    const pending = Promise.withResolvers<void>();
    await page.route(url => url.pathname === `/api/v1/${entry.section}`, async route => {
      await pending.promise;
      if (entry.section === "images") return route.fulfill({ json: { total: 1, statuses: [], items: [{
        id: "image-1", project_slug: project.slug, release_id: release.id, release_version: release.version,
        name: "Runtime", repository: "project/runtime", digest: "sha256:abc", platforms: [],
        build_number: build.number, created_at: release.created_at,
      }] } });
      await route.fallback();
    });
    const table = page.locator(entry.table);
    let heading: string[] = [];
    try {
      await page.goto(workspaceURL(`/projects/desktop-client/${entry.section}`));
      await expect(table.locator("tbody.loading-state tr").first().locator("td")).toHaveCount(entry.columns);
      heading = await table.locator("th").allTextContents();
      expect(heading).toHaveLength(entry.columns);
    } finally {
      pending.resolve();
    }
    await expect(table.locator(".loading-state")).toHaveCount(0);
    expect(await table.locator("th").allTextContents()).toEqual(heading);
  });
}

test("overview uses the metric, chart and activity layout during first read", async ({ page }, info) => {
  await fixtureAPI(page);
  const pending = Promise.withResolvers<void>();
  await page.route("**/api/v1/dashboard?*", async route => {
    await pending.promise;
    await route.fallback();
  });
  const overview = page.locator(".dashboard");
  const shell = overview.locator('[data-skeleton="dashboard"]');
  try {
    await page.goto(workspaceURL("/"));
    await expect(shell.locator(".dashboard-metric")).toHaveCount(4);
    await expect(shell.locator(".dashboard-chart-panel")).toHaveCount(2);
    await expect(shell.locator(".dashboard-activity-list > li")).toHaveCount(3);
    await page.screenshot({ path: info.outputPath("overview-loading.png"), fullPage: true });
  } finally {
    pending.resolve();
  }
  await expect(overview.locator(".loading-state")).toHaveCount(0);
  await expect(overview.locator(".dashboard-metric")).toHaveCount(4);
  await expect(overview.locator(".dashboard-chart-panel")).toHaveCount(2);
  await page.screenshot({ path: info.outputPath("overview-ready.png"), fullPage: true });
});

test("node reads show a skeleton without visible reading text and settle on failure", async ({ page }) => {
  await fixtureAPI(page);
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  await page.route("**/api/v1/nodes?*", async route => {
    await pending;
    await route.fulfill({ status: 503, json: { error: "Node query unavailable" } });
  });
  await page.goto(workspaceURL("/nodes"));
  const content = page.locator("#workspace-content");
  const skeleton = content.locator(".loading-state");
  try {
    await expect(content.getByRole("heading", { name: "原生节点", exact: true, level: 1 })).toBeVisible();
    await expect(skeleton).toHaveAttribute("aria-busy", "true");
    await expect(skeleton).toBeVisible();
    expect(await skeleton.evaluate(node => Array.from(node.childNodes)
      .filter(child => child.nodeType === Node.TEXT_NODE).map(child => child.textContent).join(""))).not.toContain("正在读取");
    await expect(skeleton.locator(".sr-only")).toHaveText("正在读取控制平面…");
    await expect(skeleton.locator(".skeleton-block").first()).toBeVisible();
  } finally {
    finish();
  }
  await expect(page.locator('[data-notify][data-kind="error"]')).toContainText("Node query unavailable");
  await expect(skeleton).toHaveCount(0);
});

test("history starts with a log skeleton and keeps existing output while paging", async ({ page }) => {
  await fixtureAPI(page);
  await page.route("**/api/v1/projects/by-slug/desktop-client/builds/128", route => route.fulfill({ json: {
    ...build, status: "succeeded", publish_status: "succeeded", finished_at: "2026-11-10T08:32:30Z",
    jobs: build.jobs?.map(job => ({ ...job, status: "succeeded" })),
  } }));
  let finishInitial!: () => void;
  let finishPage!: () => void;
  const initial = new Promise<void>(resolve => { finishInitial = resolve; });
  const older = new Promise<void>(resolve => { finishPage = resolve; });
  await page.route("**/api/v1/builds/build-main/logs?*", async route => {
    const paging = new URL(route.request().url()).searchParams.has("before");
    await (paging ? older : initial);
    await route.fulfill({ json: {
      logs: [{ id: paging ? 10 : 20, attempt_id: "attempt-main", step: "compile", text: paging ? "earlier output\n" : "current output\n" }],
      next_before: paging ? null : 20,
    } });
  });
  await page.goto(workspaceURL("/projects/desktop-client/builds/128"));
  await page.getByRole("tab", { name: "执行", exact: true }).click();
  const log = page.getByRole("log");
  try {
    await expect(log.locator(".loading-state")).toBeVisible();
  } finally {
    finishInitial();
  }
  await expect(log).toContainText("current output");
  await expect(log.locator(".loading-state")).toHaveCount(0);
  const loadOlder = page.getByRole("button", { name: "加载更早日志", exact: true });
  await loadOlder.click();
  try {
    await expect(loadOlder).toBeDisabled();
    await expect(log).toContainText("current output");
    await expect(log.locator(".loading-state")).toHaveCount(0);
  } finally {
    finishPage();
  }
  await expect(log).toContainText("earlier output");
});
