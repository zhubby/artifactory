/**
 * [INPUT]: 依赖源码引用查询和构建自定义建议列表。
 * [OUTPUT]: 验证万级引用搜索、有限渲染、显式确认和异步读取。
 * [POS]: 构建独立源码入口的交互回归。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test, type Page } from "@playwright/test";
import { fixtureAPI, release, repositoryRefs, workspaceURL } from "./fixtures";

async function openWizard(page: Page) {
  await page.goto(workspaceURL(`/projects/desktop-client/releases/${release.id}`));
  await page.getByRole("button", { name: "发起构建", exact: true }).click();
}
const sourceInput = (page: Page) => page.locator('input[name="ref"]');

test("10,000 repository refs stay searchable with a bounded list of rendered options", async ({ page }, testInfo) => {
  const events = await fixtureAPI(page);
  const branches = Array.from({ length: 9997 }, (_, index) => ({
    name: `topic/${index}`, ref: `refs/heads/topic/${index}`, oid: "a".repeat(40),
  }));
  const tags = ["topic/9996", "topic/9996-final", "stable/topic/9996"].map(name => ({
    name, ref: `refs/tags/${name}`, oid: "b".repeat(40),
  }));
  let reads = 0;
  await page.route("**/api/v1/projects/project-main/refs", route => {
    reads += 1;
    return route.fulfill({ json: { default_ref: "refs/heads/topic/8450", branches, tags } });
  });
  await openWizard(page);
  const source = sourceInput(page);
  const next = page.getByRole("button", { name: "继续", exact: true });
  await expect(source).toHaveValue("");
  await expect(next).toBeDisabled();
  await expect(page.locator("datalist")).toHaveCount(0);
  await expect(source).toHaveAttribute("role", "combobox");
  await source.click();
  const list = page.getByRole("listbox");
  const options = list.getByRole("option");
  await expect(options.first()).toHaveText("topic/8450默认分支");
  await expect(options.first()).toHaveAttribute("aria-setsize", "10000");
  expect(await options.count()).toBeLessThanOrEqual(13);
  await expect(source).toHaveValue("");
  await expect(next).toBeDisabled();
  // 用滚轮或触摸滑动浏览，再用键盘定位至最后一项。
  if (testInfo.project.name === "mobile") {
    const bounds = (await list.boundingBox())!;
    const client = await page.context().newCDPSession(page);
    const x = Math.round(bounds.x + bounds.width / 2);
    const y = Math.round(bounds.y + bounds.height - 20);
    await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    for (const distance of [40, 85, 135, 185]) {
      await client.send("Input.dispatchTouchEvent", {
        type: "touchMove", touchPoints: [{ x, y: y - distance }],
      });
    }
    await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await client.detach();
  } else {
    await options.first().hover();
    await page.mouse.wheel(0, 5000);
  }
  await expect.poll(async () => Number(await options.first().getAttribute("aria-posinset"))).toBeGreaterThan(1);
  expect(await options.count()).toBeLessThanOrEqual(13);
  await source.press("ArrowDown");
  await source.press("End");
  const lastID = await source.getAttribute("aria-activedescendant");
  const last = page.locator(`[id="${lastID}"]`);
  await expect(last).toHaveText("stable/topic/9996标签");
  await expect(last).toBeInViewport({ ratio: 1 });
  await expect(last).toHaveAttribute("aria-posinset", "10000");
  expect(await options.count()).toBeLessThanOrEqual(13);
  await source.press("Enter");
  await expect(source).toHaveValue("refs/tags/stable/topic/9996");
  await expect(next).toBeEnabled();
  await source.fill("TOPIC/999");
  await source.fill("TOPIC/9996");
  await expect(next).toBeDisabled();
  await expect(options).toHaveText([
    "topic/9996分支", "topic/9996标签", "topic/9996-final标签",
    "stable/topic/9996标签", "使用此引用TOPIC/9996",
  ]);
  const tagFilter = page.getByRole("button", { name: "标签", exact: true });
  await tagFilter.click();
  await expect(tagFilter).toHaveAttribute("aria-pressed", "true");
  await expect(source).toBeFocused();
  await expect(options.first()).toHaveText("topic/9996标签");
  await expect(options).toHaveCount(4);
  await source.fill("refs/TAGS/topic/9996-final");
  await expect(options.first()).toHaveText("topic/9996-final标签");
  await expect(options).toHaveCount(2);
  await expect(list).toBeVisible();
  const bounds = await list.locator("..").boundingBox();
  const inputBounds = await source.boundingBox();
  expect(bounds).not.toBeNull();
  expect(inputBounds).not.toBeNull();
  expect(Math.abs(bounds!.width - inputBounds!.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(bounds!.x - inputBounds!.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(bounds!.x + bounds!.width - inputBounds!.x - inputBounds!.width)).toBeLessThanOrEqual(1);
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  expect(bounds!.y).toBeGreaterThanOrEqual(0);
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(page.viewportSize()!.height);
  await page.screenshot({ path: testInfo.outputPath("source-suggestions.png") });
  await list.getByRole("option", { name: "topic/9996-final 标签", exact: true }).click();
  await expect(source).toHaveValue("refs/tags/topic/9996-final");
  await expect(next).toBeEnabled();
  await expect(source).toBeFocused();
  await expect(list).toHaveCount(0);
  expect(reads).toBe(1);
  expect(events.writes).toEqual([]);
});

test("source keyboard navigation selects explicitly and preserves ordinary text cursor", async ({ page }) => {
  const events = await fixtureAPI(page);
  await openWizard(page);
  const source = sourceInput(page);
  await expect(source).toHaveValue("");
  await source.click();
  await expect(page.getByRole("option")).toHaveCount(3);
  await source.press("ArrowDown");
  await source.press("End");
  const active = await source.getAttribute("aria-activedescendant");
  await expect(page.locator(`[id="${active}"]`)).toHaveText("v1.2.0标签");
  await source.press("Home");
  const first = await source.getAttribute("aria-activedescendant");
  await expect(page.locator(`[id="${first}"]`)).toHaveText("main默认分支");
  await source.press("ArrowDown");
  await source.press("Enter");
  await expect(source).toHaveValue("refs/heads/release/v1");
  await expect(source).toHaveAttribute("aria-expanded", "false");
  expect(events.writes).toEqual([]);
  await source.fill("custom-ref");
  const next = page.getByRole("button", { name: "继续", exact: true });
  await expect(next).toBeDisabled();
  await source.evaluate(element => {
    element.addEventListener("keydown", event => {
      if (!["Home", "End"].includes((event as KeyboardEvent).key)) return;
      queueMicrotask(() => { (element as HTMLElement).dataset.cursorPrevented = String(event.defaultPrevented); });
    });
  });
  await source.press("Home");
  await expect(source).toHaveAttribute("data-cursor-prevented", "false");
  await source.press("End");
  await expect(source).toHaveAttribute("data-cursor-prevented", "false");
  const mac = await page.evaluate(() => /Mac/.test(navigator.platform));
  await source.press(mac ? "Meta+ArrowLeft" : "Home");
  await expect.poll(() => source.evaluate(element => (element as HTMLInputElement).selectionStart)).toBe(0);
  await source.press(mac ? "Meta+ArrowRight" : "End");
  await expect.poll(() => source.evaluate(element => (element as HTMLInputElement).selectionStart)).toBe(10);
  await source.press("Enter");
  await expect(source).toHaveValue("custom-ref");
  await expect(source).toHaveAttribute("aria-expanded", "false");
  await expect(next).toBeEnabled();
  expect(events.writes).toEqual([]);
  await source.press("ArrowDown");
  await source.press("Escape");
  await expect(source).toHaveAttribute("aria-expanded", "false");
  await expect(source).toHaveValue("custom-ref");
  expect(events.writes).toEqual([]);
});

test("a late source lookup never replaces an explicit source selection", async ({ page }) => {
  const events = await fixtureAPI(page);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  await page.route("**/api/v1/projects/project-main/refs", async route => {
    await pending; await route.fulfill({ json: repositoryRefs });
  });
  const requested = page.waitForRequest("**/api/v1/projects/project-main/refs");
  await openWizard(page);
  await requested;
  const source = sourceInput(page);
  const loading = page.getByRole("dialog").locator(".guide-refs-loading");
  const animation = loading.locator(".status-spin");
  try {
    await expect(loading).toBeVisible();
    await expect(page.getByRole("dialog").getByRole("status").filter({
      hasText: "正在读取仓库引用",
    })).toBeVisible();
    await expect(loading).toContainText("正在读取仓库引用");
    await expect(loading).toContainText(/分支.*标签/);
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await expect(animation).not.toHaveCSS("animation-name", "none");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(animation).toHaveCSS("animation-name", "none");
    await expect(loading).toBeVisible();
    await source.fill("refs/tags/custom");
    await expect(page.getByRole("listbox").locator("..").getByRole("status")).toBeVisible();
    await expect(page.getByRole("button", { name: "继续", exact: true })).toBeDisabled();
    await page.getByRole("option", { name: "使用此引用 refs/tags/custom" }).click();
    await expect(page.getByRole("button", { name: "继续", exact: true })).toBeEnabled();
  } finally {
    finish();
  }
  await expect(loading).toHaveCount(0);
  await expect(source).toHaveValue("refs/tags/custom");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await source.clear();
  await expect(page.getByRole("listbox").getByRole("option")).toHaveCount(3);
  expect(events.writes).toEqual([]);
});

test("failed suggestions retain arbitrary input and explicit retry restores the list", async ({ page }) => {
  const events = await fixtureAPI(page);
  let finishRetry!: () => void;
  const retry = new Promise<void>(resolve => { finishRetry = resolve; });
  let attempts = 0;
  await page.route("**/api/v1/projects/project-main/refs", async route => {
    attempts += 1;
    if (attempts === 1) {
      await route.fulfill({ status: 502, json: { error: "Source lookup unavailable" } });
      return;
    }
    await retry;
    await route.fulfill({ json: repositoryRefs });
  });
  await openWizard(page);
  const source = sourceInput(page);
  await source.fill("unlisted/ref");
  await expect(page.getByRole("listbox").locator("..").getByRole("status")).toHaveText("请求未能完成");
  await source.press("ArrowDown");
  await source.press("Enter");
  await expect(source).toHaveValue("unlisted/ref");
  expect(events.writes).toEqual([]);
  const loading = page.getByRole("dialog").locator(".guide-refs-loading");
  await expect(loading).toHaveCount(0);
  try {
    await page.getByRole("button", { name: "重试", exact: true }).click();
    await expect(loading).toContainText("正在读取仓库引用");
    await expect(source).toHaveValue("unlisted/ref");
  } finally {
    finishRetry();
  }
  await expect(loading).toHaveCount(0);
  await source.click();
  await expect(source).toHaveValue("unlisted/ref");
  await source.clear();
  await expect(page.getByRole("listbox").getByRole("option")).toHaveCount(3);
  expect(events.writes).toEqual([]);
});
