/**
 * [INPUT]: 依赖shadcn/ui 控件、授权项目快照与隔离 API 夹具。
 * [OUTPUT]: 验证项目直达、搜索恢复、分页、首屏目录与响应式布局。
 * [POS]: 原型设计语言进入生产界面后的跨页面回归。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { fixtureAPI, project, workspaceURL } from "./fixtures";
import { chooseOption } from "./select-helpers";

test("project directory exposes the first result and keeps row, settings and latest build distinct", async ({ page }, info) => {
  const events = await fixtureAPI(page);
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 740 });
  const path = workspaceURL(`/projects/${project.slug}`);
  await page.goto(workspaceURL("/projects"));
  const card = page.locator(".project-card");
  await expect(card.getByRole("link", { name: project.name, exact: true })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await expect(card).toBeInViewport({ ratio: 1 });
  await card.click({ position: { x: 10, y: 20 } });
  await expect(page).toHaveURL(path);
  await page.goBack();
  await card.getByRole("link", { name: "管理项目 Desktop Client" }).click();
  await expect(page).toHaveURL(path + "/settings");
  await page.goBack();
  const activity = page.getByRole("region", { name: "最近构建活动" }).getByRole("link");
  await expect(activity).toContainText("#128");
  await activity.press("Enter");
  await expect(page).toHaveURL(path + "/builds/128");
  await expect(page.getByRole("heading", { level: 1, name: "构建 #128" })).toBeVisible();
  expect(events.writes).toEqual([]);
});

test("clearing the directory search returns focus and preserves the other filters", async ({ page }) => {
  await fixtureAPI(page);
  await page.goto(workspaceURL("/projects"));
  const search = page.getByRole("textbox", { name: "搜索项目", exact: true });
  const status = page.getByRole("combobox", { name: "筛选项目状态" });
  const order = page.getByRole("combobox", { name: "项目排序" });
  const clear = page.getByRole("button", { name: "清除搜索", exact: true });
  await chooseOption(status, "active");
  await chooseOption(order, "name");
  for (const method of ["button", "keyboard"]) {
    await search.fill("not-a-project");
    await expect(page.locator(".project-card-title")).toHaveCount(0);
    if (method === "keyboard") await search.press("Escape");
    else await clear.click();
    await expect(search).toBeFocused();
    await expect(search).toHaveValue("");
    await expect(clear).toHaveCount(0);
    await expect(status).toHaveAttribute("data-value", "active");
    await expect(order).toHaveAttribute("data-value", "name");
    await expect(page.locator(".project-card-title")).toHaveText(project.name);
  }
});

test("project search, lifecycle, ordering and views preserve authorized snapshots", async ({ page }) => {
  const events = await fixtureAPI(page);
  const projects = [
    { ...project, id: "older", slug: "alpha", name: "Alpha Desktop", build_count: 0, last_build: null },
    { ...project, id: "latest", slug: "zeta", name: "Zeta Service", status: "archived", build_count: 17, effective_role: "viewer" },
  ];
  await page.route("**/api/v1/projects", route => route.fulfill({ json: projects }));
  await page.goto(workspaceURL("/projects"));
  const cards = page.locator(".project-card");
  await expect(cards).toHaveCount(2);
  await expect(cards.first()).toContainText("Zeta Service");
  await expect(cards.first().getByRole("link", { name: /设置/ })).toHaveCount(0);
  await expect(cards.last().getByRole("link", { name: "管理项目 Alpha Desktop", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "列表视图", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".project-grid")).toHaveClass(/\bis-list\b/);
  await page.getByRole("button", { name: "卡片视图", exact: true }).click();
  await expect(page.locator(".project-grid")).not.toHaveClass(/\bis-list\b/);
  await chooseOption(page.getByRole("combobox", { name: "项目排序", exact: true }), "name");
  await expect(cards.first()).toContainText("Alpha Desktop");
  await page.getByRole("textbox", { name: "搜索项目", exact: true }).fill("ZETA");
  await expect(cards).toHaveCount(1);
  await chooseOption(page.getByRole("combobox", { name: "筛选项目状态", exact: true }), "active");
  await expect(cards).toHaveCount(0);
  await page.getByRole("button", { name: "清除筛选", exact: true }).click();
  await expect(cards).toHaveCount(2);
  await expect(page.getByRole("textbox", { name: "搜索项目", exact: true })).toHaveValue("");
  expect(events.writes).toEqual([]);
});

test("project pagination applies to the full filtered directory and follows its refreshes", async ({ page }, info) => {
  const events = await fixtureAPI(page);
  await page.clock.install();
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 680 });
  const projects = Array.from({ length: 26 }, (_, index) => {
    const suffix = String(index + 1).padStart(2, "0");
    return {
      ...project,
      id: `project-${suffix}`,
      slug: `project-${suffix}`,
      name: `项目 ${suffix}`,
      status: index === 25 ? "archived" : "active",
      last_build: index === 25 ? project.last_build : null,
    };
  });
  let snapshot = projects;
  await page.route("**/api/v1/projects", route => route.fulfill({ json: snapshot }));
  await page.goto(workspaceURL("/projects"));

  const titles = page.locator(".project-card-title");
  const pagination = page.getByRole("navigation", { name: "项目分页" });
  const next = pagination.getByRole("button", { name: "下一页", exact: true });
  const previous = pagination.getByRole("button", { name: "上一页", exact: true });
  const results = page.locator(".directory-count");
  await expect(titles).toHaveCount(12);
  await expect(titles.first()).toHaveText("项目 26");
  await expect(previous).toBeDisabled();
  await next.press("Enter");
  await expect(page.getByRole("heading", { name: "全部项目", exact: true })).toBeFocused();
  await expect(results).toHaveText("显示第 13–24 个项目，共 26 个");

  await page.getByRole("button", { name: "卡片视图", exact: true }).click();
  await expect(pagination).toContainText("第 2 / 3 页");
  await expect(titles.first()).toHaveText("项目 12");
  await expect(next).toHaveCSS("min-height", "44px");
  await pagination.screenshot({ path: info.outputPath("project-pagination.png"), animations: "disabled" });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);

  await next.click();
  await expect(titles).toHaveText(["项目 24", "项目 25"]);
  await expect(next).toBeDisabled();
  await previous.click();
  await chooseOption(page.getByRole("combobox", { name: "项目排序", exact: true }), "name");
  await expect(titles.first()).toHaveText("项目 01");
  await expect(previous).toBeDisabled();

  await next.click();
  const search = page.getByRole("textbox", { name: "搜索项目", exact: true });
  await search.fill("PROJECT-26");
  await expect(titles).toHaveText(["项目 26"]);
  await expect(pagination).toHaveCount(0);
  await search.clear();
  await next.click();
  await chooseOption(page.getByRole("combobox", { name: "筛选项目状态", exact: true }), "active");
  await expect(results).toHaveText("显示第 1–12 个项目，共 25 个");
  await next.click();
  await next.click();
  await expect(titles).toHaveText(["项目 25"]);

  snapshot = projects.slice(0, 13);
  await page.clock.fastForward(10_001);
  await expect(pagination).toContainText("第 2 / 2 页");
  await expect(titles).toHaveText(["项目 13"]);
  expect(events.writes).toEqual([]);
});

test("project directory keeps a shared content edge and room beside the sidebar", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Desktop sidebar layout");
  await fixtureAPI(page);
  for (const width of [1024, 1280, 1440, 1600]) {
    await page.setViewportSize({ width, height: 768 });
    await page.goto(workspaceURL("/projects"));
    const title = page.getByRole("heading", { name: "项目", exact: true, level: 1 });
    const activity = page.getByRole("region", { name: "最近构建活动", exact: true });
    await expect(title).toBeVisible();
    await expect(activity).toBeVisible();
    const titleBounds = (await title.boundingBox())!;
    const sidebar = page.locator(".sidebar");
    const brand = sidebar.getByRole("link", { name: "Artifactory", exact: true });
    const topbar = page.locator(".workspace-topbar");
    const sidebarBounds = (await sidebar.boundingBox())!;
    const brandBounds = (await brand.boundingBox())!;
    const topbarBounds = (await topbar.boundingBox())!;
    expect(brandBounds.y, `${width}px header top`).toBe(topbarBounds.y);
    expect(brandBounds.height, `${width}px header height`).toBe(topbarBounds.height);
    expect(brandBounds.x).toBe(sidebarBounds.x);
    expect(brandBounds.x + brandBounds.width + 1).toBe(topbarBounds.x);
    await expect(sidebar).toHaveCSS("border-right-width", "1px");
    await expect(brand).toHaveCSS("border-bottom-width", "1px");
    await expect(topbar).toHaveCSS("border-bottom-width", "1px");
    expect(titleBounds.x - (sidebarBounds.x + sidebarBounds.width), `${width}px sidebar gap`).toBeGreaterThanOrEqual(24);
    expect(titleBounds.x - topbarBounds.x, `${width}px title inset`).toBeGreaterThanOrEqual(24);
    for (const section of [activity, page.getByRole("heading", { name: "全部项目", exact: true }), page.locator(".directory-toolbar")]) {
      expect((await section.boundingBox())!.x).toBeCloseTo(titleBounds.x, 0);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    if (width === 1280) {
      await page.addStyleTag({ content: "nextjs-portal{display:none!important}" });
      await page.screenshot({ path: info.outputPath("neutral-projects-1280.png") });
    }
  }
});

test("entry, projects and devices remain readable on a small phone and in landscape", async ({ page }, info) => {
  await fixtureAPI(page);
  for (const viewport of [{ width: 375, height: 812 }, { width: 812, height: 375 }, { width: 1440, height: 1000 }]) {
    await page.setViewportSize(viewport);
    for (const path of ["/login", "/workspaces", workspaceURL("/projects"), workspaceURL("/nodes")]) {
      await page.goto(path);
      await expect(page.locator("h1")).toBeVisible();
      await expect(page.locator(".loading-state")).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), JSON.stringify(await page.locator('body *').evaluateAll(nodes => nodes.map(n => ({tag:n.tagName,cls:n.className,x:n.getBoundingClientRect().x,right:n.getBoundingClientRect().right})).filter(n => n.right > innerWidth + 1 && n.x >= 0)))).toBeLessThanOrEqual(1);
      if (path.endsWith("/projects")) {
        const search = page.getByRole("textbox", { name: "搜索项目", exact: true });
        expect((await search.boundingBox())!.width).toBeGreaterThan(120);
        const filters=await page.locator('.directory-toolbar .select-trigger').evaluateAll(nodes=>nodes.map(node=>node.getBoundingClientRect().toJSON()));
        expect(Math.abs(filters[0].y-filters[1].y)).toBeLessThanOrEqual(1);
        expect(filters[1].x).toBeGreaterThan(filters[0].x+filters[0].width);
        await page.addStyleTag({ content: "nextjs-portal{display:none!important}" });
        await page.screenshot({ path: info.outputPath(`neutral-projects-${viewport.width}.png`), fullPage: true });
      }
    }
  }
});
