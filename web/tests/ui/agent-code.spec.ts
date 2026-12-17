/**
 * [INPUT]: 依赖 agent-chat-fixture 的已保存消息、草稿和提交记录。
 * [OUTPUT]: 核对长代码吸顶、收放、查找、选段和原文复制。验证短代码与缺少结束围栏时的边界。
 * [POS]: 普通和展开对话的代码阅读回归。流式接续由 agent-preview 覆盖。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { openChat } from "./agent-chat-fixture";

for (const en of [false, true]) test(`inline code controls stay under the toolbar while reading and finding (${en ? "en" : "zh"})`, async ({ page }, info) => {
  if (info.project.use.hasTouch) await page.setViewportSize({ width: 320, height: 560 });
  const code = ["release:", ...Array.from({ length: 100 }, (_, i) => "  - target: desktop-" + i)].join("\n");
  const end = en ? "Check the archive." : "确认归档内容。";
  const reply = ["```yaml", code, "```", end].join("\n");
  const sent = await openChat(page, { dark: en, reply });
  const draft = page.locator("textarea[name=answer]");
  await draft.fill("arm64");
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true,
    value: { writeText: async (text: string) => { document.documentElement.dataset.copied = text; } } }));
  const snippet = page.locator(".agent-code-fold");
  const toggle = snippet.locator("summary");
  const copy = snippet.getByRole("button", { name: en ? "Copy code" : "复制代码" });
  const pinned = () => snippet.evaluate(node => {
    const top = document.querySelector(".agent-reading-bar")!.getBoundingClientRect().bottom;
    const bar = node.querySelector("summary")!.getBoundingClientRect();
    const button = node.querySelector("button")!.getBoundingClientRect();
    const count = node.querySelector(".agent-code-title > span:last-child")!.getBoundingClientRect();
    return Math.abs(top - bar.top) < 1 && Math.abs(button.top - bar.top) < 1 &&
      button.right <= bar.right && count.right < button.left && node.scrollWidth <= node.clientWidth + 1;
  });
  await toggle.click();
  await expect(snippet.locator("pre")).toBeVisible();
  await page.mouse.move(2, 2);
  await page.evaluate(() => window.scrollBy({ top: 720, behavior: "instant" }));
  await expect.poll(pinned).toBe(true);
  const y = await page.evaluate(() => scrollY);
  await copy.click();
  await expect(page.locator("html")).toHaveAttribute("data-copied", code);
  expect(await page.evaluate(() => scrollY)).toBe(y);
  await expect(snippet.locator("pre")).toBeVisible();
  await page.locator(".notification-close").first().click();
  await toggle.click();
  await expect(snippet.locator("pre")).toBeHidden();
  await expect(toggle).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".agent-turn").getByText(end)).toBeInViewport({ ratio: 1 });
  await page.getByRole("button", { name: en ? "Find in chat" : "查找对话" }).click();
  await page.getByRole("combobox").fill("desktop-56");
  await page.getByRole("option").click();
  const mark = snippet.locator("pre mark");
  await expect(mark).toBeInViewport({ ratio: 1 });
  await expect.poll(pinned).toBe(true);
  expect((await mark.boundingBox())!.y).toBeGreaterThan(await toggle.evaluate(el => el.getBoundingClientRect().bottom));
  await copy.press("Escape");
  await expect(toggle).toBeFocused();
  await expect(snippet.locator("pre")).toBeHidden();
  await expect(toggle).toBeInViewport({ ratio: 1 });
  await expect(draft).toHaveValue("arm64");
  expect(sent).toEqual([]);
});

for (const en of [false, true]) test(`a long code block keeps the conclusion, full copy and search in reach (${en ? "en" : "zh"})`, async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 680 });
  const count = en ? 400 : 40;
  const code = [
    "build:", "  target: macos-arm64", "  files:",
    ...Array.from({ length: count - 4 }, (_, index) => "    - apps/desktop/generated/assets/module-" + index + ".js"),
    "  profile: release-final",
  ].join("\n");
  const lead = en ? "Use this configuration for the desktop build." : "桌面端构建可以使用这份配置。";
  const end = en ? "Keep the debug symbols in the archive." : "归档时记得保留调试符号。";
  const reply = [lead, "```yaml", code, "```", end].join("\n");
  const sent = await openChat(page, { dark: en, reply });
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true,
    value: { writeText: async (text: string) => { document.documentElement.dataset.copied = text; } } }));
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const stream = page.locator(".agent-stream");
  const turn = stream.locator(".agent-turn").filter({ hasText: lead });
  const draft = page.getByRole("textbox", { name: en ? "Additional information" : "补充说明" });
  const suffix = en ? "-dark" : "";
  await page.screenshot({ path: info.outputPath("agent-long-code" + suffix + ".png"), scale: "css" });
  await expect(turn.getByText(end)).toBeInViewport({ ratio: 1 });
  await expect(turn.getByText(lead)).toBeInViewport({ ratio: 1 });
  const copy = turn.getByRole("button", { name: en ? "Copy code" : "复制代码", exact: true });
  const toggle = turn.locator("summary");
  await expect(copy).toBeInViewport({ ratio: 1 });
  await expect(toggle).toContainText(en ? "400 lines" : "40 行");
  await expect(turn.locator("pre")).toBeHidden();
  await copy.press("Enter");
  await expect(page.locator("html")).toHaveAttribute("data-copied", code);
  await toggle.press("Enter");
  await expect(turn.locator("pre")).toBeInViewport();
  await expect(toggle).toBeFocused();
  await expect(page.locator(".agent-selection")).toHaveCount(0);
  await expect(turn.locator("pre code")).toHaveText(code);
  await stream.evaluate(node => { node.scrollTop += 450; });
  await expect(toggle).toBeInViewport({ ratio: 1 });
  await expect(copy).toBeInViewport({ ratio: 1 });
  if (info.project.name === "mobile") {
    const toast = page.locator(".notification").first();
    await expect.poll(() => toast.evaluate(node => node.getBoundingClientRect().top)).toBeGreaterThanOrEqual(
      await toggle.evaluate(node => node.getBoundingClientRect().bottom));
  }
  await page.locator(".notification-close").first().click();
  await page.screenshot({ path: info.outputPath("agent-code-open" + suffix + ".png"), scale: "css" });
  const position = await stream.evaluate(node => node.scrollTop);
  await copy.click();
  await expect(page.locator(".notification").first()).toBeVisible();
  expect(await stream.evaluate(node => node.scrollTop)).toBe(position);
  await page.locator(".notification-close").first().click();
  await toggle.press("Escape");
  await expect(toggle).toBeFocused();
  await expect(toggle).toBeInViewport({ ratio: 1 });
  await expect(turn.locator("pre")).toBeHidden();
  await expect(page.getByRole("button", { name: en ? "Collapse chat" : "收起对话" })).toBeVisible();
  await draft.fill("arm64");
  await page.getByRole("button", { name: en ? "Find in chat" : "查找对话" }).click();
  await page.getByRole("combobox").fill("release-final");
  await page.getByRole("option").click();
  const mark = turn.locator("pre mark");
  await expect(mark).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath("agent-code-found" + suffix + ".png"), scale: "css" });
  await mark.evaluate(node => window.getSelection()?.selectAllChildren(node));
  await page.getByRole("button", { name: en ? "Quote" : "引用", exact: true }).click();
  await expect(page.locator(".agent-quote .record-line")).toHaveText("release-final");
  await expect(draft).toHaveValue("arm64");
  await expect(draft).toBeFocused();
  expect(await stream.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  expect(sent).toEqual([]);
});

test("folds long lines and unfinished blocks independently while keeping small snippets visible", async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 680 });
  const short = Array.from({ length: 8 }, (_, i) => "file_" + i).join("\n");
  const long = "x".repeat(481);
  const unfinished = short + "\nfile_8";
  await openChat(page, { reply: ["```", short, "```", "```text", long, "```", "```", unfinished].join("\n") });
  const blocks = page.locator(".agent-snippet");
  await expect(blocks).toHaveCount(3);
  await expect(blocks.first().locator("pre")).toBeVisible();
  const line = blocks.nth(1);
  await expect(line.locator("summary")).toContainText("1 行");
  await expect(line.locator("pre")).toBeHidden();
  await expect(line.getByRole("button", { name: "复制代码" })).toBeVisible();
  await expect(blocks.last().locator("summary")).toContainText("9 行");
  await expect(blocks.last().getByRole("button")).toHaveCount(0);
  await line.locator("summary").click();
  await expect(line.locator("pre")).toHaveText(long);
  await expect(line.locator("pre")).toBeVisible();
  await expect(blocks.last().locator("pre")).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  const report = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(report.violations.map(v => v.id)).toEqual([]);
});

test("numbered steps and fenced snippets keep whole-message copy, code copy and selection separate", async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 680 });
  const snippet = "build:\n  target: macos-arm64\n  symbols: true";
  const reply = [
    "接下来分两步完成打包。", "1. 使用 `macos-arm64` 构建。", "2. 保留**调试符号**，方便定位崩溃。",
    "", "```yaml", snippet, "```", "", "配置文件位于 `release.yml`。"
  ].join("\n");
  const sent = await openChat(page, { reply });
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true,
    value: { writeText: async (text: string) => { document.documentElement.dataset.copied = text; } } }));
  await page.getByRole("button", { name: "展开对话" }).click();
  const turn = page.locator(".agent-turn").filter({ hasText: "接下来分两步" });
  await expect(turn.locator("ol > li")).toHaveCount(2);
  await expect(turn.locator("ol strong")).toHaveText("调试符号");
  const copy = turn.getByRole("button", { name: "复制代码", exact: true });
  await expect(copy).toBeInViewport();
  await expect(turn.locator("pre code")).toHaveText(snippet);
  await page.screenshot({ path: info.outputPath("agent-steps.png"), scale: "css" });
  const report = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(report.violations.map(v => v.id)).toEqual([]);
  await copy.press("Enter");
  await expect(page.locator("html")).toHaveAttribute("data-copied", snippet);
  await expect(page.locator(".agent-selection")).toHaveCount(0);
  await turn.getByText("调试符号", { exact: true }).click();
  await page.getByRole("button", { name: "复制", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-copied", reply);
  await page.keyboard.press("Escape");
  await turn.locator("pre code").evaluate(node => window.getSelection()?.selectAllChildren(node));
  await page.getByRole("button", { name: "引用", exact: true }).click();
  await expect(page.locator(".agent-quote blockquote .record-line")).toHaveText(snippet);
  expect(sent).toEqual([]);
  expect(await page.locator(".agent-stream").evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
});
