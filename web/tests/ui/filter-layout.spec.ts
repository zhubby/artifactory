/**
 * [INPUT]: 依赖真实控件、业务夹具和三种视口的 Playwright 配置。
 * [OUTPUT]: 验证筛选断点、交付行高、首屏构建状态和下拉焦点。
 * [POS]: 跨列表、概览和通知页面的筛选布局回归。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { ImageArtifact } from "../../src/lib/types";
import { artifact, build, fixtureAPI, project, release, workspaceId, workspaceURL } from "./fixtures";
import { chooseOption } from "./select-helpers";

async function expectSingleRow(group: Locator, count: number) {
  const controls = group.locator(".workspace-filter, .select-trigger");
  await expect(controls).toHaveCount(count);
  const boxes = await controls.evaluateAll(elements => elements.map(element => {
    const box = element.getBoundingClientRect();
    return { top: box.top, height: box.height };
  }));
  for (const box of boxes) {
    expect(Math.abs(box.top - boxes[0].top)).toBeLessThanOrEqual(1);
    expect(Math.abs(box.height - boxes[0].height)).toBeLessThanOrEqual(1);
  }
  expect(boxes[0].height).toBe(group.page().viewportSize()!.width < 768 ? 44 : 40);
  await expectNoPageOverflow(group.page());
}

async function expectNoPageOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
}

async function expectDeliveryFilters(toolbar: Locator, count: number) {
  const width = toolbar.page().viewportSize()!.width;
  if (width >= 1200) {
    await expectSingleRow(toolbar, count);
    return;
  }
  const search = toolbar.locator(".workspace-filter");
  const filters = toolbar.getByRole("combobox");
  await expect(filters).toHaveCount(count - 1);
  const searchBox = (await search.boundingBox())!;
  const height = width < 768 ? 44 : 40;
  expect(searchBox.height).toBe(height);
  for (const filter of await filters.all()) {
    const box = (await filter.boundingBox())!;
    expect(box.y).toBeGreaterThan(searchBox.y + height);
    expect(box.height).toBe(height);
    await expect(filter).toBeInViewport({ ratio: 1 });
  }
  if (count === 3) {
    const [first, second] = await filters.evaluateAll(elements => elements.map(element => element.getBoundingClientRect().top));
    expect(Math.abs(first - second)).toBeLessThanOrEqual(1);
  }
  await expectNoPageOverflow(toolbar.page());
}

test("delivery lists share directory filters and center their row contents", async ({ page }, info) => {
  await fixtureAPI(page);
  const longText = "Production delivery descriptor ".repeat(12).trim();
  const longFilename = `${"artifactory-release-".repeat(12)}.zip`;
  const image: ImageArtifact = {
    id: "image-main", name: "Desktop Client Runtime", target: "container",
    repository: "desktop-client/runtime", digest: `sha256:${"a".repeat(64)}`,
    platforms: [{ platform: "linux/amd64", digest: `sha256:${"b".repeat(64)}` }],
    release_id: release.id, release_version: release.version, project_id: project.id,
    project_slug: project.slug, build_number: build.number, created_at: artifact.created_at,
  };
  await page.route("**/api/v1/releases?*", route => route.fulfill({ json: [
    { ...release, notes: longText },
    { ...release, id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", version: "1.1.0", notes: "" },
  ] }));
  await page.route("**/api/v1/builds?*", route => route.fulfill({ json: { total: 2, statuses: [], items: [
    build,
    { ...build, id: "build-long", number: 129, project_name: longText, requested_ref: `refs/heads/${"feature-release-".repeat(16)}` },
  ] } }));
  await page.route("**/api/v1/artifacts?*", route => route.fulfill({ json: { total: 2, statuses: [], items: [
    artifact,
    {
      ...artifact, id: "artifact-long", delivery_filename: longFilename,
      signing: { path: artifact.path, sha256: artifact.sha256, profile: longText, version_id: "signing-version", fingerprint_sha256: "c".repeat(64), notarized: true },
    },
  ] } }));
  await page.route("**/api/v1/images?*", route => route.fulfill({ json: { total: 2, statuses: [], items: [
    image,
    { ...image, id: "image-long", name: longText, repository: `registry.example.com/${"production-delivery/".repeat(9)}runtime` },
  ] } }));
  for (const [path, count, tables] of [
    ["/releases", 3, [".delivery-release-table"]],
    ["/builds", 3, [".delivery-build-table"]],
    ["/artifacts", 2, [".delivery-artifact-table"]],
    ["/images", 2, [".delivery-image-table"]],
  ] as const) {
    await page.goto(workspaceURL(`/projects/${project.slug}${path}`));
    const toolbar = page.locator(".directory-toolbar");
    await expect(toolbar.locator("+ .directory-count")).toHaveText(/\d/);
    await expectDeliveryFilters(toolbar, count);
    for (const table of tables) {
      const rows = page.locator(`${table} tbody tr:not(.record-detail)`);
      await expect(rows).toHaveCount(2);
      const geometry = await rows.evaluateAll(elements => elements.map(element => {
        const rowBox = element.getBoundingClientRect();
        const rowCenter = rowBox.y + rowBox.height / 2;
        const offsets = Array.from(element.children, cell => {
          const content = document.createRange();
          content.selectNodeContents(cell);
          const box = content.getBoundingClientRect();
          return Math.abs(box.y + box.height / 2 - rowCenter);
        });
        return { height: rowBox.height, offsets };
      }));
      expect(Math.abs(geometry[0].height - geometry[1].height), `${table} row height`).toBeLessThanOrEqual(1);
      for (const row of geometry) {
        for (const [column, offset] of row.offsets.entries()) {
          expect(offset, `${table} column ${column + 1}`).toBeLessThanOrEqual(4);
        }
      }
    }
    if (path === "/releases") {
      await page.screenshot({ path: info.outputPath("release-filters.png"), fullPage: true });
    }
  }
});

test("build number, version and status fit together at 320px before scrolling", async ({ page }) => {
  await fixtureAPI(page);
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto(workspaceURL(`/projects/${project.slug}/builds`));
  const table = page.locator(".delivery-build-table");
  const row = table.locator("tbody tr").first();
  const number = row.getByRole("link", { name: /#128/ });
  await expect(number).toBeInViewport({ ratio: 1 });
  await expect(number).toContainText(build.release_version!);
  await expect(row.getByRole("img", { name: "执行中" })).toBeInViewport({ ratio: 1 });
  expect(await table.evaluate(node => node.scrollLeft)).toBe(0);
  await number.click();
  await expect(page).toHaveURL(workspaceURL(`/projects/${project.slug}/releases/${build.release_id}/builds/128`));
});

test("native node and pool directory controls fit in the viewport", async ({ page }) => {
  await fixtureAPI(page);
  for (const [path, count] of [["/nodes", 6], ["/pools", 3]] as const) {
    await page.goto(workspaceURL(path));
    const toolbar = page.locator(".directory-toolbar");
    const controls = toolbar.locator(".workspace-filter, .select-trigger, .directory-view button");
    await expect(controls).toHaveCount(count);
    for (const control of await controls.all()) await expect(control).toBeInViewport({ ratio: 1 });
    await expectNoPageOverflow(page);
  }
});

test("scrolling filters keep keyboard focus and the dropdown visible", async ({ page }) => {
  await fixtureAPI(page);
  await page.goto(workspaceURL("/projects/desktop-client/releases"));
  const sort = page.getByRole("combobox", { name: "排序", exact: true });
  await page.getByRole("textbox", { name: "筛选当前列表", exact: true }).focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(sort).toBeFocused();
  const triggerBox = (await sort.boundingBox())!;
  await page.keyboard.press("Space");
  const menu = page.getByRole("listbox");
  await expect(menu).toBeVisible();
  await expect.poll(async () => {
    const box = await menu.boundingBox();
    if (!box) return false;
    return Math.abs(box.width - triggerBox.width) <= 1
      && box.x >= 11
      && box.x + box.width <= page.viewportSize()!.width - 11;
  }).toBe(true);
  await page.keyboard.press("Escape");
  await expect(sort).toBeFocused();
  await chooseOption(sort, "oldest");
  await expect(sort).toHaveAttribute("data-value", "oldest");
  await page.getByRole("textbox", { name: "筛选当前列表", exact: true }).fill("no-result");
  await expect(page.locator("tbody tr")).toHaveCount(0);
  await expect(page.locator(".directory-count")).toHaveText(/0/);
  await expectDeliveryFilters(page.locator(".directory-toolbar"), 3);
});

test("notification scope filters remain aligned with long project names", async ({ page }, info) => {
  const events = await fixtureAPI(page);
  await page.route("**/api/v1/notifications/scopes", route => route.fulfill({ json: {
    workspaces: [{ id: workspaceId, name: "Build Team", slug: "build-team" }],
    projects: [{ id: project.id, name: "Desktop Client with an exceptionally long project name", slug: project.slug, workspace_id: workspaceId }],
  } }));
  await page.goto("/notifications");
  const filters = page.locator(".inbox-filters");
  await expectSingleRow(filters, 3);
  await chooseOption(filters.getByRole("combobox").nth(2), project.id);
  await expectSingleRow(filters, 3);
  expect((await filters.getByRole("combobox").nth(2).boundingBox())!.width).toBeLessThanOrEqual(220);
  await page.screenshot({ path: info.outputPath("notification-filters.png"), fullPage: true });
  expect(events.writes).toEqual([]);
});

test("standalone searches and dashboard ranges share control sizing", async ({ page }) => {
  await fixtureAPI(page);
  const height = page.viewportSize()!.width < 768 ? 44 : 40;
  for (const path of [workspaceURL("/projects"), "/workspaces"]) {
    await page.goto(path);
    const search = page.locator(path === "/workspaces" ? ".hall-search" : ".workspace-filter").first();
    await expect(search).toBeVisible();
    await expect.poll(async () => (await search.boundingBox())?.height).toBe(path === "/workspaces" ? 44 : height);
    await expectNoPageOverflow(page);
  }
  await page.goto(workspaceURL("/"));
  const range = page.getByRole("combobox", { name: "统计时间范围", exact: true });
  await expect(range).toBeVisible();
  expect((await range.boundingBox())!.height).toBe(44);
  await expectNoPageOverflow(page);
  if (test.info().project.name === "desktop") {
    await page.setViewportSize({ width: 680, height: 1000 });
    await expect.poll(async () => (await range.boundingBox())?.height).toBe(44);
    await expectNoPageOverflow(page);
  }
});
