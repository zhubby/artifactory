/**
 * [INPUT]: 依赖 agent-chat-fixture 的已保存对话、规划活动、触摸手势和两类提交回执。
 * [OUTPUT]: 验证宽屏悬停操作、窄屏点选后引用、表格横滑与右滑引用、查找入场后的输入位置与匹配、展开相似消息后的键盘首尾定位、输入时滚动后点选旧消息的长草稿收放、选中旧消息后返回末尾、引用替换与超限改短后的焦点、短屏跟随、手写后展开候选与等高变窄后的选区、引文核对、多行原文复制与通知避让、跨页选段定位。
 * [POS]: 分开核对所选答案和手写说明。构建 Agent 对话的阅读与回复回归。只访问本地模拟接口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { expectReply, first, last, note, openChat, run, touchMessage } from "./agent-chat-fixture";

test("a narrower reply keeps the active end of a note visible at the same height", async ({ page }) => {
  await page.setViewportSize({ width: 520, height: 360 });
  const choice = "Include debug symbols for signed Apple builds and checksums";
  const sent = await openChat(page, { dark: true, prompt: { question: "Which installer?", choices: [choice, "ARM only"] } });
  await page.getByRole("button", { name: "Expand chat" }).click();
  const input = page.locator("textarea[name=answer]");
  const text = "Keep logs for troubleshooting. ".repeat(5).trim();
  await input.fill(text);
  await input.press("Shift+ArrowLeft");
  await page.getByRole("button", { name: "Show 2 options" }).press("Enter");
  await expect(page.getByRole("button", { name: choice })).toBeFocused();
  await page.keyboard.press("Enter");
  await page.evaluate(() => document.fonts.ready);
  const height = await input.evaluate(node => node.clientHeight);
  await page.setViewportSize({ width: 320, height: 360 });
  await expect(input).toBeFocused();
  await expectReply(input, choice, text);
  await expect.poll(() => input.evaluate(node => node.scrollHeight - node.clientHeight)).toBeGreaterThan(0);
  await expect.poll(() => input.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeLessThanOrEqual(1);
  expect(await input.evaluate((el: HTMLTextAreaElement) => [
    el.clientHeight, el.selectionDirection, el.value.slice(el.selectionStart, el.selectionEnd),
  ])).toEqual([height, "backward", "."]);
  expect(sent).toEqual([]);
});

for (const en of [false, true]) test(`review a long quote without displacing the draft or the replan action (${en ? "en" : "zh"})`, async ({ page }, info) => {
  const mobile = info.project.name === "mobile";
  const quote = en ? "Keep **debug symbols** for the signed macOS package.\n" + "Check `release.yml`.\n".repeat(20) + "Include the crash report."
    : "签名后的 macOS 安装包要保留 **调试符号**。\n" + "核对 `release.yml` 中的配置。\n".repeat(20) + "附上崩溃报告。";
  const sent = await openChat(page, { planning: true, dark: en, reply: quote });
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true,
    value: { writeText: async (text: string) => { document.documentElement.dataset.copied = text; } } }));
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const stream = page.locator(".agent-stream");
  const input = page.getByRole("textbox", { name: en ? "Add requirements" : "补充要求" });
  const send = page.getByRole("button", { name: en ? "Send and replan" : "补充并重新规划" });
  const message = en ? "Keep debug symbols" : note;
  await input.fill(message);
  const body = stream.getByText(en ? "debug symbols" : "调试符号", { exact: true });
  await body.click();
  await page.getByRole("button", { name: en ? "Quote" : "引用", exact: true }).click();
  await expect(input).toBeFocused();
  const bottomGap = () => stream.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop);
  await expect.poll(bottomGap).toBeLessThanOrEqual(1);
  if (mobile) {
    await page.setViewportSize({ width: 320, height: 360 });
    await expect.poll(bottomGap).toBeLessThanOrEqual(1);
  }
  const remove = page.getByRole("button", { name: en ? "Remove quote" : "移除引用" });
  const current = page.locator(".agent-current");
  const suffix = en ? "-dark" : "";
  await page.screenshot({ path: info.outputPath("agent-compose" + suffix + ".png"), scale: "css" });
  expect(await current.evaluate(node => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(1);
  await expect(remove).toBeInViewport({ ratio: 1 });
  await expect(input).toBeInViewport({ ratio: 1 });
  await expect(send).toBeInViewport({ ratio: 1 });
  await expect(input).toHaveAccessibleDescription(en ? /calls the model again.*source and targets/i : /结束本轮规划.*再次调用模型.*源码和目标/);
  const open = page.getByRole("button", { name: en ? /Review quote/ : /查看引用/ });
  await expect(open).toBeInViewport({ ratio: 1 });
  await open.press("Enter");
  const dialog = page.getByRole("dialog", { name: en ? "Review quote" : "查看引用" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(en ? "Include the crash report." : "附上崩溃报告。");
  await page.screenshot({ path: info.outputPath("agent-review-quote" + suffix + ".png"), scale: "css" });
  const text = dialog.locator("[data-modal-scroll]");
  expect(await text.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await text.locator("[tabindex='0']").press("End");
  await expect.poll(() => text.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeLessThanOrEqual(1);
  const copy = dialog.getByRole("button", { name: en ? "Copy" : "复制", exact: true });
  await expect(copy).toBeInViewport({ ratio: 1 });
  const historyHeight = await stream.evaluate(node => node.clientHeight);
  await copy.press("Enter");
  await expect(page.locator("html")).toHaveAttribute("data-copied", quote);
  await expect(copy).toBeFocused();
  const success = page.locator(".notification[data-kind=success]");
  await expect(success).toBeVisible();
  await expect.poll(() => success.evaluate(node => node.getAnimations().filter(a => a.playState === "running").length)).toBe(0);
  expect(await success.evaluate(node => node.getBoundingClientRect().bottom)).toBeLessThanOrEqual((await dialog.boundingBox())!.y);
  expect(await stream.evaluate(node => node.clientHeight)).toBe(historyHeight);
  expect(await text.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeLessThanOrEqual(1);
  const audit = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(audit.violations.map(v => [v.id, v.nodes.map(node => node.target)])).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(open).toBeFocused();
  await expect.poll(bottomGap).toBeLessThanOrEqual(1);
  await expect(input).toHaveValue(message);
  await expect(page.getByRole("button", { name: en ? "Collapse chat" : "收起对话" })).toBeVisible();
  expect(sent).toEqual([]);
  // 粘贴时输入框先增高，浏览器可能在尺寸通知之前派发历史区的滚动事件。
  await input.evaluate(node => node.addEventListener("input", () => {
    document.querySelector(".agent-stream")?.dispatchEvent(new Event("scroll"));
  }, { once: true }));
  await input.fill("字".repeat(2600));
  await expect(input).toHaveAttribute("aria-invalid", "true");
  await expect(send).toBeDisabled();
  await expect(page.getByText(/8,000/)).toBeInViewport({ ratio: 1 });
  await expect(send).toBeInViewport({ ratio: 1 });
  await expect.poll(bottomGap).toBeLessThanOrEqual(1);
  await input.fill(message);
  await expect(send).toBeEnabled();
  await expect(remove).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  await send.click();
  const author = en ? "Build agent" : "构建 Agent";
  const payload = "> " + author + "\n> " + quote.replaceAll("\n", "\n> ") + "\n\n" + message;
  await expect.poll(() => sent).toEqual([{ message: payload, run_id: run }]);
  const receipt = stream.locator('.agent-turn[data-role="supplement"]');
  await expect(receipt.locator("p")).toHaveText(message);
  await page.screenshot({ path: info.outputPath("agent-quoted-sent" + suffix + ".png"), scale: "css" });
  await expect(receipt).toBeInViewport({ ratio: 1 });
  const review = receipt.getByRole("button", { name: en ? /Review quote/ : /查看引用/ });
  await review.click();
  await expect(dialog).toContainText(en ? "Include the crash report." : "附上崩溃报告。");
  await dialog.locator("[data-modal-scroll]").click();
  await page.keyboard.press("Escape");
  await expect(review).toBeFocused();
  await expect(receipt).toHaveAttribute("data-selected", "false");
  expect(sent).toHaveLength(1);
});

test("saved quotes preserve cross-language search and full copy while agent text stays inline", async ({ page }) => {
  const quote = "> 构建 Agent\n> " + "核对 `release.yml`。\n> ".repeat(15) + "保留签名凭据。";
  const answer = quote + "\n\n请继续。";
  const reply = "> 构建 Agent\n> 保持展开\n\n这是 Agent 的正文。";
  const sent = await openChat(page, { viewer: true, dark: true, reply, answer });
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true,
    value: { writeText: async (text: string) => { document.documentElement.dataset.copied = text; } } }));
  await page.getByRole("button", { name: "Expand chat" }).click();
  const history = page.getByRole("region", { name: "Chat history" });
  const saved = history.locator('.agent-turn[data-role="user"]').last();
  const review = saved.getByRole("button", { name: /Review quote/ });
  await expect(review).toBeVisible();
  await expect(history.locator('.agent-turn[data-role="agent"] blockquote')).toHaveText("构建 Agent\n保持展开");
  await page.getByRole("button", { name: "Find in chat" }).click();
  await page.getByRole("combobox").fill("签名凭据");
  await page.getByRole("option").click();
  await expect(saved.locator("mark")).toBeInViewport();
  await expect(review).toHaveCount(0);
  await page.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-copied", answer);
  await page.keyboard.press("Escape");
  await expect(review).toBeVisible();
  await expect(page.getByRole("button", { name: "Quote", exact: true })).toHaveCount(0);
  expect(sent).toEqual([]);
});

test("ordinary multiline blockquotes in user messages remain readable inline", async ({ page }) => {
  const answer = "> electron-builder\n> --mac\n\n沿用旧命令。";
  await openChat(page, { answer });
  const block = page.locator('.agent-turn[data-role="user"] blockquote');
  await expect(block).toHaveText("electron-builder\n--mac");
  await expect(block.getByRole("button")).toHaveCount(0);
});

test("find an older reply then quote it without replacing a choice or a note", async ({ page }, info) => {
  const sent = await openChat(page);
  await page.getByRole("button", { name: "展开对话" }).click();
  const answer = page.getByRole("textbox", { name: "补充说明" });
  await answer.fill(note);
  await page.getByRole("button", { name: "使用默认证书" }).click();
  const find = page.getByRole("button", { name: "查找对话" });
  await find.click();
  const dialog = page.getByRole("dialog", { name: "查找对话" });
  const search = dialog.getByRole("combobox", { name: "搜索已加载的对话正文" });
  await expect(search).toBeFocused();
  await expect(dialog).toHaveCSS("opacity", "1");
  const y = () => search.evaluate(node => node.getBoundingClientRect().top);
  const searchTop = await y();
  await search.fill("tool-only");
  await expect(dialog.getByText("已加载的对话中没有匹配的消息")).toBeVisible();
  await search.fill("MACOS");
  await expect(dialog.getByRole("option")).toHaveCount(2);
  await expect(dialog.getByRole("option", { selected: true })).toContainText(last);
  await search.press("ArrowDown");
  await expect(dialog.getByRole("option", { selected: true })).toContainText("release.yml");
  await page.screenshot({ path: info.outputPath("agent-search.png"), scale: "css" });
  expect(await y()).toBeCloseTo(searchTop, 0);
  const list = dialog.getByRole("listbox");
  const used = await list.getByRole("option").evaluateAll(items => items.reduce((sum, item) => sum + item.clientHeight, 0));
  expect(await list.evaluate(node => node.clientHeight) - used).toBeLessThanOrEqual(24);
  const audit = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(audit.violations.map(v => [v.id, v.nodes.map(node => node.target)])).toEqual([]);
  await search.press("Enter");
  const selected = page.locator(".agent-turn[data-selected=true]");
  await expect(selected.locator("mark")).toBeInViewport();
  await expect(selected.locator("mark")).toHaveText("macOS");
  await page.screenshot({ path: info.outputPath("agent-located.png"), scale: "css" });
  await page.getByRole("button", { name: "引用", exact: true }).click();
  await expect(answer).toBeFocused();
  await expectReply(answer, "使用默认证书", note);
  const quote = page.locator(".agent-quote");
  await expect(quote).toContainText("签名配置位于 release.yml。");
  await page.getByRole("button", { name: "暂不签名" }).click();
  await expectReply(answer, "暂不签名", note);
  await expect(quote).toBeInViewport();
  await page.screenshot({ path: info.outputPath("agent-quote.png"), scale: "css" });
  await page.keyboard.press("Escape");
  await page.getByRole("tab", { name: "计划", exact: true }).click();
  await expect(quote).toContainText("签名配置位于 release.yml。");
  expect(sent).toEqual([]);
  await page.getByRole("button", { name: "发送并继续" }).click();
  await expect.poll(() => sent).toEqual([{ answer: "> 构建 Agent\n> " + first.replace("\n", "\n> ") + "\n\n暂不签名\n" + note, run_id: run }]);
});

test("a viewer can copy raw text and dismiss search without losing the reading position", async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 640 });
  await openChat(page, { viewer: true, dark: true });
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true,
    value: { writeText: async (text: string) => { document.documentElement.dataset.copied = text; } } }));
  const bar = page.locator(".agent-reading-bar");
  await expect(bar).toBeInViewport();
  expect(await bar.evaluate(node => node.getBoundingClientRect().height)).toBeLessThan(74);
  await page.getByRole("button", { name: "Expand chat" }).click();
  const history = page.getByRole("region", { name: "Chat history" });
  await history.locator(".agent-updates summary").press("Enter");
  await history.press("Home");
  await expect.poll(() => history.evaluate(node => node.scrollTop)).toBe(0);
  const jump = page.getByRole("button", { name: "Current question" });
  await expect(jump).toBeVisible();
  await history.press("End");
  await expect(jump).toBeHidden();
  await expect.poll(() => history.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeLessThanOrEqual(1);
  await history.press("Home");
  await expect(jump).toBeVisible();
  await expect(history).toBeFocused();
  expect(await history.evaluate(node => node.scrollTop)).toBe(0);
  const find = page.getByRole("button", { name: "Find in chat" });
  await find.click();
  await page.getByRole("combobox").fill("apple");
  await page.keyboard.press("Escape");
  await expect(find).toBeFocused();
  expect(await history.evaluate(node => node.scrollTop)).toBe(0);
  await history.getByRole("list", { name: "Agent chat" }).getByText("release.yml", { exact: true }).click();
  await expect(page.getByRole("button", { name: "Quote" })).toHaveCount(0);
  await page.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-copied", first);
  await page.keyboard.press("Escape");
  await expect(find).toBeInViewport();
  await expect(history).toBeVisible();
  await find.click();
  await page.getByRole("combobox").fill("macos");
  await expect(page.getByText("Copied", { exact: true })).toBeHidden();
  await page.screenshot({ path: info.outputPath("agent-search-dark.png"), scale: "css" });
  await page.getByRole("option").first().click();
  await expect(history.locator("mark")).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});

test("browse matches in place then return directly to the question with the choice and draft intact", async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 520 });
  const sent = await openChat(page);
  await page.getByRole("button", { name: "展开对话" }).click();
  const editor = page.getByRole("textbox", { name: "补充说明" });
  await editor.fill(note);
  const choice = page.getByRole("button", { name: "使用默认证书" });
  await choice.click();
  await page.locator(".agent-updates summary").press("Enter");
  await page.getByRole("button", { name: "查找对话" }).click();
  const query = page.getByRole("combobox");
  await query.fill("macOS");
  await query.press("Enter");
  const selected = page.locator(".agent-turn[data-selected=true]");
  await expect(selected).toContainText(last);
  const bar = page.locator(".agent-selection");
  const older = bar.getByRole("button", { name: "较早的匹配消息" });
  const newer = bar.getByRole("button", { name: "较新的匹配消息" });
  await expect(bar.getByRole("status")).toHaveText("1 / 2");
  await older.press("Enter");
  await expect(older).toBeFocused();
  await expect(bar.getByRole("status")).toHaveText("2 / 2");
  await expect(selected.locator("mark")).toBeInViewport();
  await expect(selected).toContainText("release.yml");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const jump = page.getByRole("button", { name: "当前问题", exact: true });
  await expect(jump).toBeInViewport({ ratio: 1 });
  await expect(jump).toContainText("需要签名吗？");
  await expect(bar.getByRole("button", { name: "引用", exact: true })).toBeInViewport();
  expect(await bar.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: info.outputPath("agent-matches.png"), scale: "css" });
  const report = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(report.violations.map(v => v.id)).toEqual([]);
  await newer.click();
  await expect(selected).toContainText(last);
  await newer.click();
  await expect(selected).toContainText("release.yml");
  await jump.click();
  await expect(bar).toHaveCount(0);
  await expect(editor).toBeFocused();
  await expectReply(editor, "使用默认证书", note);
  await expect(choice).toHaveAttribute("aria-pressed", "true");
  await expect(choice).toBeInViewport();
  await expect(jump).toHaveCount(0);
  expect(sent).toEqual([]);
});

test("inline search navigates across multiple matches and quotes the visible hit only", async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 640 });
  const writes = await openChat(page, { dark: true });
  await page.getByRole("button", { name: "Find in chat" }).click();
  const query = page.getByRole("combobox");
  await query.fill("平台的依赖");
  await query.press("Enter");
  const selection = page.locator(".agent-selection");
  await expect(selection.getByRole("status")).toHaveText("1 / 24");
  const newer = selection.getByRole("button", { name: "Newer matching message" });
  await newer.press("Enter");
  await expect(newer).toBeFocused();
  await expect(selection.getByRole("status")).toHaveText("24 / 24");
  const mark = page.locator(".agent-turn[data-selected=true] mark");
  await expect(mark).toBeInViewport();
  expect(await mark.evaluate(node => node.getBoundingClientRect().top)).toBeGreaterThanOrEqual(
    await selection.evaluate(node => node.getBoundingClientRect().bottom));
  await expect(selection.getByRole("button", { name: "Quote" })).toBeInViewport({ ratio: 1 });
  expect(await selection.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: info.outputPath("agent-inline-matches.png"), scale: "css" });
  await selection.getByRole("button", { name: "Quote" }).click();
  await expect(page.locator(".agent-quote")).toContainText("已检查第 1 个平台的依赖。");
  await expect(page.getByRole("textbox", { name: "Additional information" })).toBeFocused();
  await expect(selection).toHaveCount(0);
  expect(writes).toEqual([]);
});

test("quoting a saved message reopens a collapsed supplement and allows removal without sending", async ({ page }) => {
  const sent = await openChat(page, { planning: true });
  const thread = page.getByRole("list", { name: "Agent 对话" });
  await expect(thread).toContainText("暂时预览");
  await page.getByRole("button", { name: "收起补充框" }).click();
  await expect(page.getByRole("textbox", { name: "补充要求" })).toHaveCount(0);
  await page.getByRole("button", { name: "查找对话" }).click();
  await page.getByRole("combobox").fill("暂时预览");
  await expect(page.getByRole("option")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await thread.getByText(last).click();
  await page.getByRole("button", { name: "引用", exact: true }).click();
  const input = page.getByRole("textbox", { name: "补充要求" });
  const send = page.getByRole("button", { name: "补充并重新规划" });
  await expect(input).toBeFocused();
  await expect(send).toBeDisabled();
  await input.fill(note);
  await page.getByRole("button", { name: "移除引用" }).click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(note);
  expect(sent).toEqual([]);
  await send.click();
  await expect.poll(() => sent).toEqual([{ message: note, run_id: run }]);
});

test("locating a match past the text fold expands only that reply and rejects oversized quotes", async ({ page }) => {
  await openChat(page, { long: true });
  const answer = page.getByRole("textbox", { name: "补充说明" });
  await answer.fill(note);
  await page.getByRole("button", { name: "查找对话" }).click();
  await page.getByRole("combobox").fill("末尾标记");
  await page.getByRole("option").click();
  await expect(page.locator(".agent-turn mark")).toBeInViewport();
  await page.getByRole("button", { name: "引用", exact: true }).click();
  const limit = page.getByText(/引用后将超过/);
  await expect(limit).toBeInViewport();
  if (test.info().project.name === "mobile") {
    const barBottom = await page.locator(".agent-selection").evaluate(node => node.getBoundingClientRect().bottom);
    await expect.poll(() => limit.evaluate(node => node.getBoundingClientRect().top)).toBeGreaterThan(barBottom);
  }
  await expect(answer).toHaveValue(note);
  await expect(page.locator(".agent-quote")).toHaveCount(0);
  await page.locator(".agent-turn mark").evaluate(node => {
    const range = document.createRange();
    range.selectNodeContents(node);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  });
  await expect(page.getByText("已选片段", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "引用", exact: true }).click();
  await expect(page.locator(".agent-quote blockquote .record-line")).toHaveText("末尾标记");
  await expect(limit).toHaveCount(0);
  await expect(answer).toHaveValue(note);
  await expect(answer).toBeFocused();
});

test("horizontal table swipes keep the first column and never quote the message", async ({ page, browserName }, info) => {
  test.skip(browserName !== "chromium" || info.project.name !== "mobile", "触屏手势使用 Chromium 手机模拟");
  await page.setViewportSize({ width: 320, height: 640 });
  const reply = "目标 | 包 | 架构 | 签名 | 标识\n---|---|---|---|---\nmacOS | DMG | arm64 | 是 | 291";
  const sent = await openChat(page, { reply });
  await page.getByRole("button", { name: "展开对话" }).click();
  const pane = page.locator(".agent-table");
  await expect(pane).toBeInViewport();
  const forward = await touchMessage(page, pane, 245);
  await forward.move(-120);
  await forward.release();
  await expect.poll(() => pane.evaluate(el => el.scrollLeft)).toBeGreaterThan(60);
  await expect(pane.getByRole("cell", { name: "macOS" })).toBeInViewport({ ratio: 1 });
  const backward = await touchMessage(page, pane, 130);
  await backward.move(120);
  await backward.release();
  await expect.poll(() => pane.evaluate(el => el.scrollLeft)).toBeLessThan(100);
  await expect(page.locator(".agent-quote")).toHaveCount(0);
  expect(sent).toEqual([]);
});

test("message actions keep the draft and quote the original without sending", async ({ page, browserName }, info) => {
  const touch = info.project.name === "mobile";
  const dark = info.project.name === "tablet";
  if (touch) await page.setViewportSize({ width: 320, height: 590 });
  if (dark) await page.setViewportSize({ width: 1060, height: 690 });
  const reply = "保留 **调试符号**，检查 `release.yml`。";
  const sent = await openChat(page, { dark, reply });
  await page.getByRole("button", { name: dark ? "Expand chat" : "展开对话" }).click();
  const field = page.getByRole("textbox", { name: dark ? "Additional information" : "补充说明" });
  await field.fill("arm64");
  await page.getByRole("button", { name: "使用默认证书" }).click();
  const body = page.locator(".agent-turn p").filter({ hasText: "保留 调试符号" });
  const position = await body.evaluate(node => node.getBoundingClientRect().top);
  if (touch && browserName === "chromium") {
    const gesture = await touchMessage(page, body);
    await gesture.move(24);
    await gesture.move(83);
    const bar = page.locator(".agent-reading-bar");
    await expect(bar.getByText("松开引用", { exact: true })).toBeInViewport({ ratio: 1 });
    expect(await bar.evaluate(node => node.getBoundingClientRect().bottom)).toBeLessThanOrEqual(
      await page.locator(".agent-stream").evaluate(node => node.getBoundingClientRect().top));
    await page.screenshot({ path: info.outputPath("agent-swipe.png"), scale: "css" });
    await expect(page.locator(".agent-quote")).toHaveCount(0);
    await gesture.release();
  } else if (touch || page.viewportSize()!.width < 976) {
    if (touch) await body.tap();
    else await body.click();
    const selection = page.locator(".agent-selection");
    const quote = selection.getByRole("button", { name: dark ? "Quote" : "引用", exact: true });
    await expect(quote).toBeInViewport({ ratio: 1 });
    if (touch) await quote.tap();
    else await quote.click();
  } else {
    await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true,
      value: { writeText: async (text: string) => { document.documentElement.dataset.copied = text; } } }));
    await body.hover();
    await page.screenshot({ path: info.outputPath("agent-hover.png"), scale: "css" });
    const copy = page.getByRole("button", { name: dark ? "Copy message" : "复制消息", exact: true });
    const quote = page.getByRole("button", { name: dark ? "Quote message" : "引用消息", exact: true });
    await expect(copy).toBeInViewport({ ratio: 1 });
    await copy.click();
    await expect(page.locator("html")).toHaveAttribute("data-copied", reply);
    expect(await body.evaluate(node => node.getBoundingClientRect().top)).toBe(position);
    await quote.click();
  }
  await expect(field).toBeFocused();
  await expectReply(field, "使用默认证书", "arm64");
  await expect(page.locator(".agent-selection")).toHaveCount(0);
  await expect(page.locator(".agent-quote .record-line")).toContainText("调试符号");
  await page.screenshot({ path: info.outputPath("agent-quick-quote.png"), scale: "css" });
  expect(sent).toEqual([]);
  await field.press("Control+Enter");
  const author = dark ? "Build agent" : "构建 Agent";
  await expect.poll(() => sent).toEqual([{ answer: "> " + author + "\n> " + reply + "\n\n使用默认证书\narm64", run_id: run }]);
});

test("retracting a swipe, scrolling and interacting with code leave the reply alone", async ({ page }, info) => {
  if (info.project.name !== "mobile") await page.setViewportSize({ width: 1100, height: 740 });
  const reply = "配置示例\n```yaml\n  target: macos-arm64\n```";
  const sent = await openChat(page, { reply });
  await page.getByRole("button", { name: "展开对话" }).click();
  const input = page.getByRole("textbox", { name: "补充说明" });
  await input.fill("不要改变");
  const body = page.locator(".agent-turn").getByText("配置示例", { exact: true });
  const code = page.locator(".agent-snippet pre");
  const quote = page.getByRole("button", { name: "引用消息", exact: true });
  if (info.project.name === "mobile") {
    const edge = await touchMessage(page, body, 3);
    await edge.move(88);
    await edge.release();
    const cancelled = await touchMessage(page, body);
    await cancelled.move(88);
    await expect(page.getByText("松开引用")).toBeVisible();
    await cancelled.release(true);
    await expect(page.getByText("松开引用")).toBeHidden();
    const swipe = await touchMessage(page, body);
    await swipe.move(86);
    await expect(page.getByText("松开引用")).toBeVisible();
    await swipe.move(24);
    await expect(page.getByText("右滑引用")).toBeVisible();
    await swipe.release();
    for (const [dx, dy] of [[30, 0], [80, -82], [-28, 0]]) {
      const gesture = await touchMessage(page, body);
      await gesture.move(dx, dy);
      await gesture.release();
    }
    const block = await touchMessage(page, code);
    await block.move(88);
    await block.release();
    await expect(page.locator(".agent-swipe")).toBeHidden();
  } else {
    await body.hover();
    await expect(quote).toBeVisible();
    await page.getByRole("button", { name: "复制代码" }).hover();
    await page.setViewportSize({ width: 820, height: 680 });
    await expect(quote).toBeHidden();
  }
  await expect(page.locator(".agent-selection")).toHaveCount(0);
  await expect(page.locator(".agent-quote")).toHaveCount(0);
  await expect(input).toHaveValue("不要改变");
  await code.evaluate(node => window.getSelection()?.selectAllChildren(node));
  await expect(page.getByText("已选片段")).toBeVisible();
  await body.hover();
  await expect(quote).toBeHidden();
  await page.getByRole("button", { name: "引用", exact: true }).click();
  await expect(page.locator(".agent-quote .record-line")).toHaveText("target: macos-arm64");
  expect(sent).toEqual([]);
});

test("viewers can copy saved messages but cannot quick quote or act on a live preview", async ({ page }, info) => {
  const sent = await openChat(page, { viewer: true, planning: true, reply: "保留符号。" });
  await page.getByRole("button", { name: "展开对话" }).click();
  const body = page.locator(".agent-turn").getByText("保留符号。", { exact: true });
  const preview = page.locator(".agent-preview");
  await expect(preview).toBeVisible();
  if (info.project.name === "mobile") {
    for (const row of [body, preview]) {
      const gesture = await touchMessage(page, row);
      await gesture.move(88);
      await gesture.release();
    }
    await expect(page.locator(".agent-swipe")).toBeHidden();
  } else {
    await page.setViewportSize({ width: 1060, height: 700 });
    await body.hover();
    await expect(page.getByRole("button", { name: "复制消息" })).toBeVisible();
    await expect(page.getByRole("button", { name: "引用消息" })).toHaveCount(0);
    await preview.hover();
    await expect(page.locator(".agent-quick")).toHaveCount(0);
  }
  await expect(page.locator(".agent-quote")).toHaveCount(0);
  await expect(page.locator('textarea[name="answer"]')).toHaveCount(0);
  expect(sent).toEqual([]);
});

test("quick quote from earlier history returns to the editor and skips the preview", async ({ page }, info) => {
  const sent = await openChat(page, { planning: true });
  const touch = info.project.name === "mobile";
  if (!touch) await page.setViewportSize({ width: 1120, height: 720 });
  await page.getByRole("button", { name: "展开对话" }).click();
  const history = page.getByRole("region", { name: "对话历史" });
  const preview = history.locator(".agent-preview");
  await expect(preview).toBeVisible();
  if (touch) {
    const gesture = await touchMessage(page, preview);
    await gesture.move(88);
    await gesture.release();
  } else {
    await preview.hover();
    await expect(preview.locator(".agent-quick")).toHaveCount(0);
  }
  await expect(page.locator(".agent-quote")).toHaveCount(0);
  const collapse = page.getByRole("button", { name: "收起补充框" });
  await collapse.click();
  await history.press("Home");
  await expect.poll(() => history.evaluate(node => node.scrollTop)).toBe(0);
  const earlier = history.locator(".agent-turn").getByText("桌面端支持", { exact: false });
  await expect(earlier).toBeInViewport({ ratio: 1 });
  if (touch) {
    const gesture = await touchMessage(page, earlier);
    await gesture.move(24);
    await gesture.move(88);
    await expect(page.getByText("松开引用")).toBeVisible();
    await gesture.release();
  } else {
    await earlier.hover();
    await page.getByRole("button", { name: "引用消息", exact: true }).click();
  }
  await expect(page.locator(".agent-quote .record-line")).toContainText("桌面端支持");
  await expect(page.getByRole("textbox", { name: "补充要求" })).toBeFocused();
  await expect(preview).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("button", { name: "补充并重新规划" })).toBeDisabled();
  expect(sent).toEqual([]);
});

test("oversized quick quote keeps the prior quote, draft and reading position", async ({ page }, info) => {
  const touch = info.project.name === "mobile";
  if (!touch) await page.setViewportSize({ width: 1150, height: 720 });
  const sent = await openChat(page, { reply: "超长回复\n\n" + "环境检查。".repeat(650) });
  await page.getByRole("button", { name: "展开对话" }).click();
  const input = page.getByRole("textbox", { name: "补充说明" });
  await input.fill(note);
  const history = page.getByRole("region", { name: "对话历史" });
  await history.locator(".agent-turn").getByText(last).click();
  await page.getByRole("button", { name: "引用", exact: true }).click();
  const body = history.locator(".agent-turn").getByText("超长回复", { exact: true });
  await body.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
  const top = () => history.evaluate(node => node.scrollTop);
  const position = await top();
  if (touch) {
    const gesture = await touchMessage(page, body);
    await gesture.move(84);
    await expect(page.getByText("松开引用")).toBeVisible();
    await gesture.release();
  } else {
    await body.hover();
    await page.getByRole("button", { name: "引用消息", exact: true }).click();
  }
  await expect(page.getByText(/引用后将超过/)).toBeInViewport();
  await expect(input).toHaveValue(note);
  await expect(page.locator(".agent-quote .record-line")).toContainText(last);
  expect(await top()).toBe(position);
  expect(sent).toEqual([]);
});

test("native selections stay within one saved message and preserve the user's text", async ({ page }) => {
  const sent = await openChat(page);
  await page.getByRole("button", { name: "展开对话" }).click();
  const thread = page.getByRole("list", { name: "Agent 对话" });
  const answer = page.getByRole("textbox", { name: "补充说明" });
  await answer.fill(note);
  await thread.evaluate(list => {
    const bodies = list.querySelectorAll(".agent-turn .audit-document");
    const selection = window.getSelection();
    selection?.setBaseAndExtent(bodies[0], 0, bodies[1], 1);
  });
  await expect(page.getByRole("button", { name: "引用", exact: true })).toHaveCount(0);
  await thread.getByText(last).evaluate(node => {
    window.getSelection()?.setBaseAndExtent(node.firstChild!, 4, node.firstChild!, 9);
  });
  await expect(page.getByText("已选片段", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "引用", exact: true }).click();
  await expect(page.locator(".agent-quote blockquote .record-line")).toHaveText("macOS");
  await expect(answer).toHaveValue(note);
  expect(sent).toEqual([]);
  await answer.press("Control+Enter");
  await expect.poll(() => sent).toEqual([{ answer: "> 构建 Agent\n> macOS\n\n" + note, run_id: run }]);
});

test("inline chat quotes an earlier user reply and keeps the editor visible", async ({ page }, info) => {
  const sent = await openChat(page, { dark: true });
  const input = page.getByRole("textbox", { name: "Additional information" });
  await input.fill("arm64");
  const body = page.locator(".agent-turn[data-role=user]").getByText("只需要 Apple 芯片版本。", { exact: true });
  await body.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
  if (info.project.name === "mobile") {
    const gesture = await touchMessage(page, body, 16);
    await gesture.move(76);
    await expect(page.getByText("Release to quote")).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath("agent-inline-swipe.png"), scale: "css" });
    await gesture.release();
  } else if (info.project.name === "desktop") {
    await body.hover();
    const button = page.getByRole("button", { name: "Quote message", exact: true });
    await expect(button).toBeInViewport({ ratio: 1 });
    const audit = await new AxeBuilder({ page }).include(".agent-quick").withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
    expect(audit.violations).toEqual([]);
    await button.click();
  } else {
    await body.click();
    await page.getByRole("button", { name: "Quote", exact: true }).click();
  }
  await expect(page.locator(".agent-quote")).toContainText("User reply");
  await expect(page.locator(".agent-quote .record-line")).toHaveText("只需要 Apple 芯片版本。");
  await expect(input).toBeFocused();
  await expect(input).toBeInViewport({ ratio: 1 });
  await expect(input).toHaveValue("arm64");
  expect(sent).toEqual([]);
});

for (const en of [false, true]) test(`manual history reading makes room for a long quoted draft (${en ? "en" : "zh"})`, async ({ page }, info) => {
  await page.setViewportSize({ width: 360, height: 640 });
  const question = en ? "Which installer do you need?" : "这次需要哪种安装包？";
  const reply = en ? "DMG includes an installation window." : "DMG 带安装界面。";
  const note = en ? "Keep the arm64 build." : "只需保留 arm64 版本。";
  const draft = note + "\n" + Array.from({ length: 14 }, (_, i) => "desktop-" + i + ".zip").join("\n");
  const sent = await openChat(page, { dark: en, prompt: { question, choices: ["DMG", "ZIP"] }, reply,
    answer: (en ? "Keep the release profile. " : "保留项目现有的打包配置。").repeat(35) });
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const field = page.locator("textarea[name=answer]");
  const stream = page.locator(".agent-stream");
  const jump = page.getByRole("button", { name: en ? "Current question" : "当前问题", exact: true });
  const back = page.locator(".agent-return-draft");
  const gap = () => stream.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight);
  await page.getByRole("button", { name: en ? "Find in chat" : "查找对话" }).click();
  const search = page.getByRole("combobox");
  await search.fill(en ? "installation" : "安装界面");
  await search.press("Shift+Enter");
  await expect(field).toBeFocused();
  await field.fill(draft);
  await field.press("Shift+ArrowLeft");
  await expect(page.locator(".agent-draft-open")).toBeVisible();
  await expect.poll(gap).toBeLessThanOrEqual(1);
  const height = await stream.evaluate(el => el.clientHeight);
  await stream.press("Home");
  await expect(field).toBeHidden();
  await expect(back).toBeInViewport({ ratio: 1 });
  await expect(jump).toHaveAccessibleDescription(new RegExp(note));
  await expect(back).toContainText(question);
  await expect.poll(() => stream.evaluate(el => el.clientHeight)).toBeGreaterThan(height + 100);
  await page.setViewportSize({ width: 360, height: 390 });
  const earlier = stream.locator(".agent-turn").getByText("release.yml", { exact: true });
  await expect(earlier).toBeInViewport({ ratio: 1 });
  if (info.project.use.hasTouch) await earlier.tap();
  else await earlier.click();
  await expect(page.locator(".agent-selection")).toBeVisible();
  await expect(earlier).toBeInViewport({ ratio: 1 });
  await expect(back).toBeInViewport({ ratio: 1 });
  expect(await stream.evaluate(el => el.clientHeight)).toBeGreaterThan(240);
  expect(await stream.evaluate(el => el.scrollTop)).toBe(0);
  if (info.project.use.hasTouch) await back.tap();
  else await back.press("Enter");
  const check = async () => {
    await expect(field).toBeFocused();
    await expect(field).toHaveValue(draft);
    await expect.poll(gap).toBeLessThanOrEqual(1);
    await expect.poll(() => field.evaluate((el: HTMLTextAreaElement) =>
      [el.selectionStart, el.selectionEnd, el.selectionDirection])).toEqual([draft.length - 1, draft.length, "backward"]);
  };
  await check();
  await expect(page.locator(".agent-quote")).toContainText(reply);
  if (info.project.use.hasTouch) {
    await stream.press("Home");
  } else {
    await stream.hover();
    await page.mouse.wheel(0, -3000);
    await expect.poll(() => stream.evaluate(el => el.scrollTop)).toBe(0);
    await expect(field).toBeFocused();
  }
  await earlier.click();
  await expect(page.locator(".agent-selection")).toBeVisible();
  await expect(back).toBeVisible();
  await stream.press("End");
  await expect(field).toBeVisible();
  await expect(stream).toBeFocused();
  await expect.poll(gap).toBeLessThanOrEqual(1);
  await expect(page.locator(".agent-selection")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect.poll(gap).toBeLessThanOrEqual(1);
  await stream.press("Home");
  await back.press("Enter");
  await check();
  await stream.press("Home");
  await expect(back).toBeVisible();
  await earlier.click();
  await page.locator(".agent-selection").getByRole("button", { name: en ? "Quote" : "引用", exact: true }).click();
  await check();
  await expect(page.locator(".agent-quote")).toContainText("release.yml");
  expect(sent).toEqual([]);
  await field.press("Control+Enter");
  await expect.poll(() => sent).toEqual([{ run_id: run, answer: "> " + (en ? "Build agent" : "构建 Agent") +
    "\n> " + first.replace("\n", "\n> ") + "\n\n" + draft }]);
});

test("manual history reading leaves short, focused and over-limit answers editable", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 430 });
  const sent = await openChat(page, { long: true });
  await page.getByRole("button", { name: "展开对话" }).click();
  const stream = page.locator(".agent-stream");
  const field = page.locator("textarea[name=answer]");
  await field.fill(note);
  await stream.press("Home");
  await expect(page.locator(".agent-return")).toBeVisible();
  await expect(field).toBeVisible();
  await stream.press("End");
  await field.fill("保留日志。\n".repeat(20));
  await stream.evaluate(node => { node.scrollTop = 0; });
  await expect(page.locator(".agent-return")).toBeVisible();
  await expect(field).toBeFocused();
  await stream.locator(".agent-turn").getByText("release.yml", { exact: true }).click();
  const back = page.locator(".agent-return-draft");
  await expect(back).toBeVisible();
  await back.click();
  await expect(field).toBeFocused();
  await field.fill("x".repeat(8001));
  await stream.press("Home");
  await expect(page.locator(".agent-limit-action")).toBeVisible();
  await expect(field).toBeVisible();
  await expect(page.locator(".agent-return-draft")).toHaveCount(0);
  await field.fill(note);
  await expect(field).toBeFocused();
  await expect(field).toHaveValue(note);
  await expect(page.locator(".agent-return-draft")).toHaveCount(0);
  expect(sent).toEqual([]);
});
