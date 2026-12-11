/**
 * [INPUT]: 依赖节点、Emissary 目标版本 API 与升级夹具。
 * [OUTPUT]: 验证固定产品版本、历史空态、键盘滚动和操作边界。
 * [POS]: 运维设置和节点升级的浏览器回归。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test, type Page } from "@playwright/test";
import { fixtureAPI, nodes, workspaceURL } from "./fixtures";

const version = { product_version: "0.2.0", release_id: "current", release_version: "0.2.0", release_status: "ready" };

test("empty update history explains the next step without rendering an empty table", async ({ page }) => {
  await fixtureAPI(page);
  await page.goto(workspaceURL("/settings/emissary"));
  await page.getByRole("tab", { name: "升级执行记录", exact: true }).click();
  const history = page.locator("section.panel").filter({ has: page.getByRole("heading", { name: "升级执行记录", exact: true }) });
  await expect(history.getByRole("heading", { name: "尚无升级记录", exact: true })).toBeVisible();
  await expect(history).toContainText("管理员从设备详情发起升级后");
  await expect(history.getByRole("table")).toHaveCount(0);
});

test("populated update history provides a named keyboard scroll region", async ({ page }) => {
  await fixtureAPI(page);
  await page.route("**/api/v1/emissary-updates", route => route.fulfill({ json: [{
    id: "history-entry", node_id: nodes[0].id, node_name: "Mac Studio", release_id: "current", previous_version: "0.1.0", version: "0.2.0",
    status: "succeeded", finished_at: "2026-11-25T00:00:00Z", updated_at: "2026-11-25T00:00:00Z",
  }] }));
  await page.goto(workspaceURL("/settings/emissary"));
  await page.getByRole("tab", { name: "升级执行记录", exact: true }).click();
  const history = page.getByRole("region", { name: "升级执行记录", exact: true });
  await expect(history).toHaveAttribute("tabindex", "0");
  await expect(history.getByRole("row").filter({ hasText: "Mac Studio" }).getByRole("img", { name: "升级成功", exact: true })).toBeVisible();
  await history.focus();
  await expect(history).toBeFocused();
  if (await history.evaluate(element => element.scrollWidth > element.clientWidth)) {
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => history.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
  }
});
async function operations(page: Page) {
  await page.goto(workspaceURL("/nodes"));
  await page.getByRole("button", { name: "查看 Mac Studio 的详情", exact: true }).click();
  await page.getByRole("tab", { name: "运维", exact: true }).click();
  return page.getByTestId("node-ota");
}

for (const role of ["admin", "viewer"] as const) {
  test(`${role}: Emissary OTA controls respect role and remove manual version targets`, async ({ page }) => {
    const events = await fixtureAPI(page, role);
    const panel = await operations(page);
    await expect(panel.getByRole("img", { name: /需要安装 OTA 支持/ })).toBeVisible();
    await expect(panel).toContainText("Emissary 目标版本");
    await expect(panel).toContainText("0.2.0");
    await expect(page.getByRole("button", { name: "指定版本 / 回退版本" })).toHaveCount(0);
    await page.goto(workspaceURL("/settings/emissary"));
    if (role === "admin") {
      const settings = page.getByTestId("emissary-settings");
      await expect(page.getByRole("heading", { name: "Emissary", exact: true })).toBeVisible();
      const tabs = settings.getByRole("tablist", { name: "Emissary" });
      const installation = tabs.getByRole("tab", { name: "节点安装", exact: true });
      await expect(installation).toHaveAttribute("aria-selected", "true");
      await expect(settings.getByTestId("node-installation-settings")).toBeVisible();
      await expect(settings.getByTestId("product-version")).toBeHidden();
      await installation.focus();
      await page.keyboard.press("ArrowRight");
      const versions = tabs.getByRole("tab", { name: "版本", exact: true });
      await expect(versions).toBeFocused();
      await expect(versions).toHaveAttribute("aria-selected", "true");
      const content = settings.getByRole("tabpanel", { name: "版本" });
      await expect(content.getByTestId("product-version")).toBeVisible();
      await expect(content.getByTestId("product-version")).toHaveText("0.2.0");
      await expect(content.getByRole("img", { name: /尚未导入 Emissary 0.2.0 对应的签名发行/ })).toBeVisible();
      await expect(settings.getByTestId("node-installation-settings")).toBeHidden();
      await expect(content.getByRole("combobox")).toHaveCount(0);
      await expect(content.getByRole("spinbutton", { name: "同时升级节点数" })).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
      await expect(content.locator("form")).toHaveCount(0);
      await content.getByRole("button", { name: "导入版本", exact: true }).click();
      const importDialog = page.getByRole("dialog", { name: "导入版本" });
      await importDialog.getByRole("textbox", { name: "GitHub Release 标签" }).fill("emissary-v0.2.0");
      await importDialog.getByRole("button", { name: "导入版本", exact: true }).click();
      await expect(page.locator('[data-notify][data-kind="error"]')).toContainText("UI fixtures do not accept writes");
      expect(events.writes).toEqual(["POST /emissary-releases"]);
    } else {
      await expect(page.getByText("此页面需要管理员权限。", { exact: true })).toBeVisible();
      await expect(page.getByTestId("emissary-settings")).toHaveCount(0);
      expect(events.writes).toEqual([]);
    }
  });
}

for (const current of ["0.2.0", "v0.2.0", "emissary-v0.2.0", "0.2.0+terminal.123"]) {
  test(`${current} matches the Emissary target version`, async ({ page }) => {
    const events = await fixtureAPI(page);
    await page.route("**/api/v1/emissary-version", route => route.fulfill({ json: version }));
    await page.route("**/api/v1/nodes?*", route => route.fulfill({ json: [{ ...nodes[0], capabilities: ["emissary-ota-v1"], emissary_current_version: current }] }));
    await page.route("**/api/v1/emissary-updates", route => route.fulfill({ json: [{ id: "current-failed", release_id: "current", node_id: nodes[0].id, version: "0.2.0", status: "failed", finished_at: "2026-11-25T00:00:00Z" }] }));
    const panel = await operations(page);
    await expect(panel.getByRole("img", { name: /已是当前版本/ })).toBeVisible();
    await expect(panel.getByRole("combobox")).toHaveCount(0);
    await expect(panel.getByRole("button", { name: "重试", exact: true })).toHaveCount(0);
    expect(events.writes).toEqual([]);
  });
}

for (const status of ["ready", "missing", "ambiguous"] as const) {
  test(`${status}: a mismatched node reports the matching release readiness`, async ({ page }) => {
    await fixtureAPI(page);
    await page.route("**/api/v1/emissary-version", route => route.fulfill({ json: { ...version, release_status: status, release_id: status === "ready" ? "current" : null } }));
    await page.route("**/api/v1/nodes?*", route => route.fulfill({ json: [{ ...nodes[0], capabilities: ["emissary-ota-v1"], emissary_current_version: "0.1.0" }] }));
    const panel = await operations(page);
    await expect(panel.getByRole("img", { name: status === "ready" ? "有可用升级，等待管理员操作" : "等待对应安装包", exact: true })).toBeVisible();
    await expect(panel.getByTestId("emissary-release-status").getByRole("img", { name: status === "ready" ? /签名发行已就绪/ : status === "missing" ? /尚未导入 Emissary 0\.2\.0/ : /存在多个对应发行/ })).toBeVisible();
  });
}

for (const current of ["0.2.00", "0.2.0+", "0.2.0-rc.1"]) {
  test(`${current} does not falsely match the product version`, async ({ page }) => {
    await fixtureAPI(page);
    await page.route("**/api/v1/emissary-version", route => route.fulfill({ json: version }));
    await page.route("**/api/v1/nodes?*", route => route.fulfill({ json: [{ ...nodes[0], capabilities: ["emissary-ota-v1"], emissary_current_version: current }] }));
    const panel = await operations(page);
    await expect(panel.getByRole("img", { name: /有可用升级，等待管理员操作/ })).toBeVisible();
    await expect(panel.getByRole("img", { name: "已是当前版本", exact: true })).toHaveCount(0);
  });
}

test("a node above the configured target is never offered a downgrade", async ({ page }) => {
  await fixtureAPI(page);
  await page.route("**/api/v1/emissary-version", route => route.fulfill({ json: version }));
  await page.route("**/api/v1/nodes?*", route => route.fulfill({ json: [{ ...nodes[0], capabilities: ["emissary-ota-v1"], emissary_current_version: "emissary-v0.3.0+build.1" }] }));
  const panel = await operations(page);
  await expect(panel.getByRole("img", { name: /高于目标版本/ })).toBeVisible();
  await expect(panel.getByRole("button", { name: "升级至 0.2.0" })).toHaveCount(0);
});

test("pool policy saves only concurrency and pause while following the configured Emissary version", async ({ page }) => {
  await fixtureAPI(page);
  const writes: unknown[] = [];
  await page.route("**/api/v1/pools/pool-main/emissary-update", route => {
    writes.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto(workspaceURL("/settings/emissary"));
  await page.getByRole("tab", { name: "节点池升级策略", exact: true }).click();
  const policy = page.locator("section.panel").filter({ has: page.getByRole("heading", { name: "节点池升级策略", exact: true }) });
  await expect(policy.locator("form")).toHaveCount(0);
  await policy.getByRole("button", { name: "修改升级策略" }).click();
  const edit = page.getByRole("dialog", { name: "修改升级策略" });
  await edit.getByRole("spinbutton", { name: "同时升级节点数" }).fill("3");
  await edit.getByRole("checkbox", { name: "暂停新的升级操作" }).check();
  await edit.getByRole("button", { name: "保存", exact: true }).click();
  await expect(edit).toBeHidden();
  expect(writes).toEqual([{ release_id: null, concurrency: 3, paused: true }]);
});

test("a paused mismatched node keeps the fixed product version", async ({ page }) => {
  await fixtureAPI(page);
  await page.route("**/api/v1/emissary-version", route => route.fulfill({ json: version }));
  await page.route("**/api/v1/nodes?*", route => route.fulfill({ json: [{ ...nodes[0], capabilities: ["emissary-ota-v1"], emissary_current_version: "0.1.0", emissary_pool_paused: true }] }));
  const panel = await operations(page);
  await expect(panel.getByRole("img", { name: /后续升级已暂停/ })).toBeVisible();
  await expect(panel.getByText("0.2.0", { exact: true })).toBeVisible();
});

test("an in-flight historical update stays frozen and only the current release can retry", async ({ page }) => {
  await fixtureAPI(page);
  await page.route("**/api/v1/emissary-version", route => route.fulfill({ json: version }));
  await page.route("**/api/v1/nodes?*", route => route.fulfill({ json: [{ ...nodes[0], capabilities: ["emissary-ota-v1"], emissary_current_version: "0.1.0", ota_draining: true }] }));
  await page.route("**/api/v1/emissary-updates", route => route.fulfill({ json: [{ id: "retry", release_id: "old", node_id: nodes[0].id, version: "0.1.5", status: "activating", finished_at: null }] }));
  const panel = await operations(page);
  await expect(panel.getByText("0.1.5", { exact: true })).toBeVisible();
  await expect(panel.getByText("0.2.0", { exact: true })).toBeVisible();
  await expect(panel).toContainText("正在验证新版本");
  await expect(panel.getByRole("button", { name: "重试", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.route("**/api/v1/emissary-updates", route => route.fulfill({ json: [
    { id: "old-failed", release_id: "old", node_id: nodes[0].id, node_name: "Old failure", previous_version: "0.1.0", version: "0.1.5", status: "failed", finished_at: "2026-11-25T00:00:00Z", updated_at: "2026-11-25T00:00:00Z" },
    { id: "current-failed", release_id: "current", node_id: nodes[0].id, node_name: "Current failure", previous_version: "0.1.0", version: "0.2.0", status: "failed", finished_at: "2026-11-25T00:00:00Z", updated_at: "2026-11-25T00:00:00Z" },
  ] }));
  await page.goto(workspaceURL("/settings/emissary"));
  await page.getByRole("tab", { name: "升级执行记录", exact: true }).click();
  await expect(page.getByRole("row").filter({ hasText: "Old failure" }).getByRole("button", { name: "重试", exact: true })).toHaveCount(0);
  await expect(page.getByRole("row").filter({ hasText: "Current failure" }).getByRole("button", { name: "重试", exact: true })).toBeVisible();
});
