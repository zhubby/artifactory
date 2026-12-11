/**
 * [INPUT]: 依赖工作空间审计分页夹具与共享下拉。
 * [OUTPUT]: 验证可读名称、列序、服务端组合筛选和窄屏布局。
 * [POS]: 工作空间审计目录浏览器回归。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { fixtureAPI, workspaceURL } from "./fixtures";
import { chooseOption } from "./select-helpers";

const actor = { id: "bc63edab-8353-42bf-9189-cf250b990123", name: "Alex Chen" };
const resourceId = "7ee3fb50-3ca5-4dcc-b799-d85abcf10005";
const entries = Array.from({ length: 53 }, (_, index) => ({
  id: 53 - index,
  actor: actor.id,
  actor_name: actor.name,
  actor_type: "user",
  action: index % 2 ? "project_updated" : "project_created",
  resource_id: resourceId,
  resource_name: `Kubeease ${index} ${"very-long-project-name-".repeat(7)}`,
  resource_type: "project",
  created_at: "2026-12-08T08:30:00Z",
}));

test("workspace audit names, paging, filters and responsive layout", async ({ page }, testInfo) => {
  await fixtureAPI(page);
  await page.context().addCookies([{ name: "artifactory-locale", value: "zh-CN", url: "http://127.0.0.1:3100" }]);
  const requests: URLSearchParams[] = [];
  let fail = false;
  await page.route("**/api/v1/audit?*", async route => {
    const query = new URL(route.request().url()).searchParams;
    requests.push(query);
    if (fail) return route.fulfill({ status: 503, json: { error: "Temporary error" } });
    const filtered = entries.filter(entry =>
      (!query.get("action") || entry.action === query.get("action")) &&
      (!query.get("actor") || entry.actor === query.get("actor")) &&
      (!query.get("resource_type") || entry.resource_type === query.get("resource_type")) &&
      (!query.get("q") || entry.resource_name.toLowerCase().includes(query.get("q")!.toLowerCase())));
    const offset = Number(query.get("offset"));
    const limit = Number(query.get("limit"));
    return route.fulfill({ json: {
      items: filtered.slice(offset, offset + limit), total: filtered.length,
      actions: ["project_created", "project_updated"], actors: [actor], resource_types: ["project"],
    } });
  });
  await page.goto(workspaceURL("/settings/audit"));
  const audit = page.locator(".workspace-audit");
  const rows = audit.locator("tbody tr");
  await expect(rows).toHaveCount(20);
  await expect(rows.first()).toContainText("创建项目");
  await expect(rows.first()).toContainText(actor.name);
  await expect(rows.first()).toContainText("Kubeease 0");
  await expect(audit.locator("thead th")).toHaveText(["操作", "操作者", "资源", "时间"]);
  await expect(rows.first().locator("td:last-child time")).toHaveAttribute("datetime", entries[0].created_at);
  await expect(audit.getByRole("button", { name: "上一页" })).toBeDisabled();
  await audit.getByRole("button", { name: "下一页" }).click();
  await expect(rows.first()).toContainText("Kubeease 20");
  expect(requests.at(-1)?.get("offset")).toBe("20");
  await chooseOption(audit.getByRole("combobox", { name: "每页", exact: true }), "50");
  await expect(rows).toHaveCount(50);
  expect(requests.at(-1)?.get("offset")).toBe("0");
  await chooseOption(audit.getByRole("combobox", { name: "操作", exact: true }), "project_updated");
  await expect(rows).toHaveCount(26);
  await chooseOption(audit.getByRole("combobox", { name: "操作者", exact: true }), actor.id);
  await chooseOption(audit.getByRole("combobox", { name: "资源", exact: true }), "project");
  await chooseOption(audit.getByRole("combobox", { name: "时间范围", exact: true }), "7");
  await audit.getByRole("textbox", { name: "搜索操作者、资源或标识" }).fill("Kubeease 51 ");
  await expect(rows).toHaveCount(1);
  expect(Object.fromEntries(requests.at(-1)!)).toMatchObject({ limit: "50", offset: "0", q: "Kubeease 51", action: "project_updated", actor: actor.id, resource_type: "project", days: "7" });
  await rows.first().getByRole("button", { name: "修改项目" }).click();
  const dialog = page.getByRole("dialog", { name: "审计详情" });
  await expect(dialog).toContainText(resourceId);
  await expect(dialog).toContainText(actor.id);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await audit.getByRole("textbox").fill("missing-record");
  await expect(audit.getByText("暂无匹配的审计记录")).toBeVisible();
  await audit.locator(".directory-toolbar button").last().click();
  await expect(rows).toHaveCount(50);
  fail = true;
  await audit.getByRole("button", { name: "刷新", exact: true }).click();
  await expect(page.locator("#app-notifications [data-kind=error]")).toBeVisible();
  fail = false;
  await audit.getByRole("button", { name: "刷新", exact: true }).click();
  await expect(page.locator("#app-notifications [data-kind=error]")).toHaveCount(0);
  await chooseOption(audit.getByRole("combobox", { name: "每页", exact: true }), "20");
  await expect(rows).toHaveCount(20);
  await page.screenshot({ path: testInfo.outputPath("audit.png") });
  if (testInfo.project.name === "mobile") await page.setViewportSize({ width: 320, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(await audit.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
});
