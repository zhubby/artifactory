/**
 * [INPUT]: 依赖 Playwright、工作空间夹具与真实控制台组件。
 * [OUTPUT]: 验证节点池搜索、双视图、可见设备数、写入流程与只读权限。
 * [POS]: 节点池管理的浏览器回归入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { fixtureAPI, nodes, openNavigation, workspaceURL } from "./fixtures";

test("workspace sidebar opens node pools and administrators create, rename and delete a pool", async ({ page }) => {
  await fixtureAPI(page);
  let pools = [{ id: "pool-main", name: "default", is_default: true, node_count: 2, online_count: 1 }];
  await page.route("**/api/v1/pools{,/*}", async route => {
    const method = route.request().method();
    if (method === "GET") return route.fulfill({ json: pools });
    const id = route.request().url().split("/").at(-1);
    if (method === "POST") pools.push({ id: "pool-new", name: route.request().postDataJSON().name, is_default: false, node_count: 0, online_count: 0 });
    if (method === "PATCH") pools = pools.map(pool => pool.id === id ? { ...pool, name: route.request().postDataJSON().name } : pool);
    if (method === "DELETE") pools = pools.filter(pool => pool.id !== id);
    return route.fulfill({ json: { id: "pool-new", ok: true } });
  });
  await page.goto(workspaceURL("/"));
  await openNavigation(page);
  await page.locator(".sidebar").getByRole("link", { name: "节点池", exact: true }).click();
  await expect(page).toHaveURL(workspaceURL("/pools"));
  await expect(page.getByRole("heading", { name: "节点池", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "创建节点池", exact: true }).click();
  let dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "节点池名称" }).fill("Linux builders");
  await dialog.getByRole("button", { name: "创建节点池", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  let card = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Linux builders", exact: true }) });
  await card.getByRole("button", { name: "重命名", exact: true }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "节点池名称" }).fill("macOS builders");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  card = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "macOS builders", exact: true }) });
  await card.getByRole("button", { name: "删除", exact: true }).click();
  dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("macOS builders");
  await dialog.getByRole("button", { name: "删除节点池", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "macOS builders", exact: true })).toHaveCount(0);
  await expect(page.getByRole("article").filter({ hasText: "default" }).getByRole("button", { name: "删除", exact: true })).toBeDisabled();
});

test("members can inspect pools and follow an exact device filter without administrative actions", async ({ page }) => {
  const events = await fixtureAPI(page, "viewer");
  await page.goto(workspaceURL("/pools"));
  await expect(page.getByRole("heading", { name: "节点池", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /创建节点池|重命名|^删除$/ })).toHaveCount(0);
  await page.getByRole("link", { name: "查看设备", exact: true }).click();
  await expect(page).toHaveURL(workspaceURL("/nodes?pool=pool-main"));
  await expect(page.getByRole("article", { name: nodes[0].name, exact: true })).toBeVisible();
  const requests: string[] = [];
  page.on("request", request => { if (request.url().includes("/api/v1/nodes?")) requests.push(request.url()); });
  await page.reload();
  await expect.poll(() => requests.some(url => new URL(url).searchParams.get("pool_id") === "pool-main")).toBe(true);
  expect(events.writes).toEqual([]);
});

test("pool cards count visible devices and keep deletion blocked by revoked records", async ({ page }) => {
  await fixtureAPI(page);
  await page.route("**/api/v1/pools", route => route.fulfill({ json: [
    { id: "pool-main", name: "Default", is_default: true, node_count: 3, visible_node_count: 2, online_count: 2 },
    { id: "pool-revoked", name: "Retired", is_default: false, node_count: 1, visible_node_count: 0, online_count: 0 },
  ] }));
  await page.goto(workspaceURL("/pools"));
  const current = page.getByRole("article", { name: "Default", exact: true });
  const retired = page.getByRole("article", { name: "Retired", exact: true });
  await expect(current.locator("dd")).toHaveText(["2", "2"]);
  await expect(retired.locator("dd")).toHaveText(["0", "0"]);
  await expect(retired.getByRole("button", { name: "删除", exact: true })).toBeDisabled();
});

test("pool search matches partial names and IDs in both views", async ({ page }) => {
  await fixtureAPI(page, "viewer");
  await page.route("**/api/v1/pools", route => route.fulfill({ json: [
    { id: "pool-main", name: "Primary Builders", is_default: true, node_count: 2, online_count: 1 },
    { id: "pool-mixed-02", name: "Mixed Builders", is_default: false, node_count: 2, online_count: 2 },
    { id: "pool-empty", name: "Empty Builders", is_default: false, node_count: 0, online_count: 0 },
  ] }));
  await page.goto(workspaceURL("/pools"));
  const list = page.getByRole("button", { name: "列表视图", exact: true });
  const grid = page.getByRole("button", { name: "卡片视图", exact: true });
  const cards = page.getByRole("article");
  const search = page.getByRole("textbox", { name: "搜索节点池名称或 ID", exact: true });
  await expect(page.getByRole("combobox")).toHaveCount(0);
  await expect(list).toHaveAttribute("aria-pressed", "true");
  await expect(cards).toHaveCount(3);

  await search.fill("  IMARY  ");
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toHaveAccessibleName("Primary Builders");
  await grid.click();
  await expect(grid).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".node-pool-grid")).not.toHaveClass(/\bis-list\b/);
  await expect(cards).toHaveCount(1);
  await list.click();
  await expect(page.locator(".node-pool-grid")).toHaveClass(/\bis-list\b/);

  await search.fill("ED-02");
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toHaveAccessibleName("Mixed Builders");
  const devices = cards.first().getByRole("link", { name: "查看设备", exact: true });
  await expect(devices).toHaveAttribute("href", workspaceURL("/nodes?pool=pool-mixed-02"));

  await search.fill("no-match");
  await expect(cards).toHaveCount(0);
  await page.getByRole("button", { name: "清除搜索", exact: true }).click();
  await expect(cards).toHaveCount(3);
  await expect(search).toHaveValue("");
});

test("failed pool writes preserve drafts and failed first reads offer retry", async ({ page }) => {
  await fixtureAPI(page);
  let failed = true;
  await page.route("**/api/v1/pools", route => route.fulfill(failed || route.request().method() !== "GET"
    ? { status: 503, json: { error: "Pool service unavailable" } }
    : { json: [] }));
  await page.goto(workspaceURL("/pools"));
  await page.getByRole("button", { name: "重试", exact: true }).click();
  failed = false;
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await page.getByRole("button", { name: "创建节点池", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const input = dialog.getByRole("textbox", { name: "节点池名称" });
  await input.fill("Persistent draft");
  await dialog.getByRole("button", { name: "创建节点池", exact: true }).click();
  await expect(input).toHaveValue("Persistent draft");
  await expect(dialog.getByRole("button", { name: "创建节点池", exact: true })).toBeEnabled();
});

test("pool names and actions remain accessible at narrow widths in both languages", async ({ page, baseURL }, info) => {
  await fixtureAPI(page);
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 800 });
  for (const locale of ["zh-CN", "en"]) {
    await page.context().addCookies([{ name: "artifactory-locale", value: locale, url: baseURL! }]);
    await page.route("**/api/v1/pools", route => route.fulfill({ json: [{
      id: "pool-main", name: "Linux构建设备池".repeat(5), is_default: true, node_count: 1501, online_count: 1200,
    }] }));
    await page.goto(workspaceURL("/pools"));
    await expect(page.getByRole("heading", { name: locale === "en" ? "Node pools" : "节点池", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: locale === "en" ? "View devices" : "查看设备", exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    const audit = await new AxeBuilder({ page }).include(".workspace").withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
    expect(audit.violations.map(item => ({ id: item.id, targets: item.nodes.map(node => node.target) }))).toEqual([]);
    await page.screenshot({ path: info.outputPath(`pools-${locale}.png`), fullPage: true });
  }
});
