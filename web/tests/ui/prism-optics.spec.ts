/**
 * [INPUT]: 依赖已打包的 Glass-HQ 渲染器与隔离 API 夹具。
 * [OUTPUT]: 验证真实 Worker、选项弹层命中、画布清理和无 GPU 时的实底。
 * [POS]: 生产控制台玻璃材质的浏览器回归。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { fixtureAPI, tenantURL } from "./fixtures";

test("the glass worker draws the workspace and preserves portaled controls", async ({ page }, info) => {
  test.skip(!process.env.ARTIFACTORY_UI_CHANNEL, "Run with a hardware-accelerated Chromium channel");
  await fixtureAPI(page);
  const workerStarted = page.waitForEvent("worker", worker => worker.url().startsWith("blob:"));
  await page.goto(tenantURL("/projects"));
  await workerStarted;
  const topbar = page.locator(".workspace-topbar");
  const layer = topbar.locator(".liquid-glass-layer");
  const canvas = layer.locator("[data-lg-canvas]");
  await expect(layer).toHaveAttribute("data-lg-surface", "");
  await expect(layer).not.toHaveAttribute("data-lg-fallback");
  await expect(canvas).toHaveCSS("pointer-events", "none");
  await expect.poll(() => canvas.evaluate((element: HTMLCanvasElement) => {
    const sample = document.createElement("canvas");
    sample.width = sample.height = 1;
    const context = sample.getContext("2d")!;
    context.drawImage(element, 0, 0, 1, 1);
    return context.getImageData(0, 0, 1, 1).data[3];
  })).toBeGreaterThan(0);
  const painted = await topbar.screenshot({ path: info.outputPath("liquid-glass-workspace.png"), scale: "css" });
  await page.evaluate(() => { document.documentElement.dataset.transparency = "reduce"; });
  await expect(layer).toHaveCount(0);
  const solid = await topbar.screenshot({ scale: "css" });
  expect(painted.equals(solid)).toBe(false);
  await page.evaluate(() => { delete document.documentElement.dataset.transparency; });

  const filter = page.getByRole("combobox", { name: "项目排序", exact: true });
  await filter.click();
  const options = page.getByRole("listbox");
  await expect(options).toBeVisible();
  await expect(options).toHaveCSS("background-color", /^rgb\(/);
  await expect(options.locator("[data-lg-canvas]")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(options).toBeHidden();
  await expect(filter).toBeFocused();

  await page.getByRole("button", { name: "接入项目", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveCSS("background-color", /^rgb\(/);
  await expect(dialog.locator("[data-lg-canvas]")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("liquid-glass-dialog.png"), scale: "css" });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("a missing OffscreenCanvas keeps controls on a solid surface", async ({ page }) => {
  await fixtureAPI(page);
  await page.addInitScript(() => { Reflect.deleteProperty(window, "OffscreenCanvas"); });
  await page.goto(tenantURL("/projects"));
  const topbar = page.locator(".workspace-topbar");
  await expect(topbar).toHaveCSS("background-color", /^rgb\(/);
  await expect(topbar.locator("[data-lg-canvas]")).toHaveCount(0);
  await page.getByRole("button", { name: "接入项目", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(page.workers()).toHaveLength(0);
});
