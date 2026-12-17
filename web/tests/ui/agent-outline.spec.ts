/**
 * [INPUT]: 依赖对话夹具中的已保存消息、草稿、预览和模拟回执。
 * [OUTPUT]: 验证主步骤与子项的归属、收放、查找定位和原文引用。
 * [POS]: 对话多层列表的浏览器回归。只访问本地模拟接口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { note, openChat, openPreview } from "./agent-chat-fixture";

const plan = [
  "### 打包计划", "", "1. **准备客户端**", "   - 按锁文件安装依赖", "   - 构建 `arm64` 应用",
  "   - 保留调试符号", "", "2. **签名安装包**", "   - 使用项目证书", "   - 核对时间戳",
  "   - 检查签名身份", "3. **收集制品**", "   - 归档 DMG 安装包", "   - 生成 SHA-256 校验文件",
  "", "ZIP 文件只保留在工作空间。",
].join("\n");

test("one outline preserves the step hierarchy, conclusion, draft and full source", async ({ page }, info) => {
  const mobile = info.project.name === "mobile";
  if (mobile) await page.setViewportSize({ width: 320, height: 680 });
  const sent = await openChat(page, { reply: plan });
  await page.getByRole("button", { name: "展开对话" }).click();
  const draft = page.locator("textarea[name=answer]");
  await draft.fill(note);
  const turn = page.locator(".agent-turn").filter({ hasText: "打包计划" });
  const steps = turn.locator("ol > li");
  await expect(turn.locator("ol")).toHaveCount(1);
  await expect(steps).toHaveCount(3);
  await expect(steps.first().locator("ul > li")).toHaveCount(3);
  await expect(steps.first().locator("code")).toHaveText("arm64");
  await expect(steps.nth(1).locator("ul")).toContainText("核对时间戳");
  await expect(steps.last().locator("ul")).toContainText("生成 SHA-256 校验文件");
  const main = (await steps.first().locator("strong").boundingBox())!;
  const child = (await steps.first().locator("ul li").first().boundingBox())!;
  expect(child.x).toBeGreaterThan(main.x);
  const toggle = turn.getByRole("button", { name: "收起子项" });
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const heading = (await turn.getByRole("heading", { name: "打包计划" }).boundingBox())!;
  const control = (await toggle.boundingBox())!;
  expect(control.x - heading.x - heading.width).toBeLessThan(24);
  if (mobile) expect((await toggle.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  const before = (await turn.boundingBox())!.height;
  if (mobile) await toggle.tap();
  else await toggle.press("Enter");
  const show = turn.getByRole("button", { name: "展开 8 个子项" });
  await expect(show).toHaveAttribute("aria-expanded", "false");
  await expect(show).toBeInViewport();
  await expect(steps).toHaveCount(3);
  await expect(turn.getByText("核对时间戳")).toBeHidden();
  await expect(turn.getByText("ZIP 文件只保留在工作空间。")).toBeInViewport();
  expect(before - (await turn.boundingBox())!.height).toBeGreaterThan(120);
  await expect(page.locator(".agent-selection")).toHaveCount(0);
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true,
    value: { writeText: async (text: string) => { document.documentElement.dataset.copied = text; } } }));
  await turn.getByText("准备客户端").click();
  await page.locator(".agent-selection").getByRole("button", { name: "复制" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-copied", plan);
  await page.keyboard.press("Escape");
  await show.click();
  await expect(toggle).toBeInViewport();
  await expect(steps.first().locator("ul")).toBeVisible();
  await expect(draft).toHaveValue(note);
  expect(sent).toEqual([]);
  const audit = await new AxeBuilder({ page }).include(".agent-transcript").withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(audit.violations.map(v => v.id)).toEqual([]);
});

test("search reveals a folded detail for quoting without losing the current draft", async ({ page }) => {
  const sent = await openChat(page, { reply: plan });
  await page.getByRole("button", { name: "展开对话" }).click();
  const draft = page.locator("textarea[name=answer]");
  await draft.fill(note);
  await page.getByRole("button", { name: "收起子项" }).click();
  await page.getByRole("button", { name: "查找对话" }).click();
  await page.getByRole("combobox").fill("核对时间戳");
  await page.getByRole("option").click();
  const mark = page.locator(".agent-turn mark");
  await expect(mark).toBeInViewport();
  await mark.evaluate(node => window.getSelection()?.selectAllChildren(node));
  await expect(page.getByText("已选片段")).toBeVisible();
  await page.locator(".agent-selection").getByRole("button", { name: "引用" }).click();
  await expect(page.locator(".agent-quote .record-line")).toHaveText("核对时间戳");
  await expect(page.getByRole("button", { name: "展开 8 个子项" })).toBeVisible();
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue(note);
  expect(sent).toEqual([]);
});

test("finding a detail leaves the other outline in the same message folded", async ({ page }) => {
  const reply = [plan, "", "### 归档检查", "1. 客户端", "   - 文件名", "   - 文件大小",
    "2. 调试信息", "   - 版本号", "   - 归档标识"].join("\n");
  await openChat(page, { reply });
  await page.getByRole("button", { name: "展开对话" }).click();
  const hide = page.getByRole("button", { name: "收起子项" });
  await hide.first().click();
  await hide.click();
  await page.getByRole("button", { name: "查找对话" }).click();
  await page.getByRole("combobox").fill("归档标识");
  await page.getByRole("option").click();
  await expect(page.locator(".agent-turn mark")).toBeInViewport();
  await expect(page.getByText("核对时间戳", { exact: true })).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "展开 4 个子项" })).toBeVisible();
  await expect(page.getByRole("button", { name: "展开 8 个子项" })).toBeVisible();
});

test("indented explanations stay with the right step and a plain paragraph ends the list", async ({ page }) => {
  const reply = ["1. **准备环境**", "   - 安装依赖", "     保留 `lockfile`", "   - 确认版本",
    "2. **收集制品**", "   - 生成摘要", "   - 保留调试包", "", "结束检查。"].join("\n");
  await openChat(page, { reply });
  const body = page.locator(".agent-turn .audit-document").filter({ hasText: "结束检查" });
  await expect(body.locator(":scope > ol")).toHaveCount(1);
  await expect(body.locator("ul li").first().locator("code")).toHaveText("lockfile");
  await expect(body.locator(":scope > p")).toHaveText("结束检查。");
  const first = (await body.getByText("准备环境").boundingBox())!;
  const toggle = body.getByRole("button", { name: "收起子项" });
  const box = (await toggle.boundingBox())!;
  expect(Math.abs(first.y + first.height / 2 - box.y - box.height / 2)).toBeLessThan(14);
  await toggle.click();
  await expect(body.getByText("lockfile")).toHaveCount(0);
  await expect(body.locator(":scope > p")).toBeVisible();
});

test("short mixed lists preserve nesting, numbering and boundaries without extra controls", async ({ page }) => {
  const reply = [
    "3) 验证", "   * 校验文件", "     1. 比对摘要", "     2. 核对大小", "4) 交付",
    "", "- 最新版本", "- 变更日志", "", "```txt", "1. 保留原样", "   - 这段是代码", "```",
  ].join("\n");
  await openChat(page, { reply });
  const body = page.locator(".agent-turn .audit-document").filter({ hasText: "验证" });
  await expect(body.locator(":scope > ol")).toHaveAttribute("start", "3");
  await expect(body.locator(":scope > ol > li")).toHaveCount(2);
  await expect(body.locator(":scope > ol > li > ul > li > ol li")).toHaveCount(2);
  await expect(body.locator(":scope > ul > li")).toHaveCount(2);
  await expect(body.locator("pre")).toHaveText("1. 保留原样\n   - 这段是代码");
  await expect(body.locator("button[aria-expanded]")).toHaveCount(0);
});

test("opening a long outline on a short screen keeps its first step in view", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 420 });
  const rows = Array.from({ length: 24 }, (_, index) => "   - 校验目标 " + (index + 1));
  const reply = ["### 构建检查", "1. 核对配置", ...rows, "2. 打包应用", "", "检查完成。"].join("\n");
  await openChat(page, { reply });
  await page.getByRole("button", { name: "展开对话" }).click();
  const toggle = page.getByRole("button", { name: "收起子项" });
  await toggle.scrollIntoViewIfNeeded();
  await toggle.click();
  const open = page.getByRole("button", { name: "展开 24 个子项" });
  await expect(open).toBeInViewport({ ratio: 1 });
  await open.press("Enter");
  await expect(toggle).toBeFocused();
  await expect(toggle).toBeInViewport({ ratio: 1 });
  await expect(page.getByText("校验目标 1", { exact: true })).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".agent-selection")).toHaveCount(0);
});

test("a streaming list becomes collapsible only when saved", async ({ page }) => {
  await page.context().addCookies([{ name: "artifactory-locale", value: "en", url: "http://127.0.0.1" }]);
  const { state } = await openPreview(page, 1, true, true);
  await page.getByRole("button", { name: "Expand chat" }).click();
  state.preview = { text: plan.split("3. **收集制品**")[0].trimEnd(), revision: 3 };
  await page.clock.fastForward(600);
  const cursor = page.locator(".agent-preview ol li").filter({ hasText: /^检查签名身份$/ });
  await expect(cursor).toBeVisible();
  await expect.poll(() => cursor.evaluate(node => getComputedStyle(node, "::after").width)).toBe("2px");
  state.preview = { text: plan, revision: 4 };
  await page.clock.fastForward(600);
  const preview = page.locator(".agent-preview");
  await expect(preview.locator("ol > li > ul")).toHaveCount(3);
  await expect(preview.getByRole("button")).toHaveCount(0);
  state.finalText = plan;
  state.complete = true;
  state.preview = undefined;
  await page.clock.fastForward(600);
  await expect(preview).toHaveCount(0);
  await page.getByRole("button", { name: "Hide subitems" }).click();
  await expect(page.getByRole("button", { name: "Show 8 subitems" })).toBeInViewport();
  await expect(page.locator(".agent-quote")).toHaveCount(0);
});
