/**
 * [INPUT]: 依赖本地构建、提问、连续短消息、分代记录和 agent-chat-fixture 的可配置项目名与回复预览。
 * [OUTPUT]: 验证回读时的顶栏问题、片段提示、消息点选与返回后的草稿焦点。验证多轮回复共用可见署名并逐条保留引用来源。验证操作记录的消息区分度、返回后的回读、草稿、跟随与未读。区分工具和新回复。核对跨宽度的顶栏进度、三位数已确认调用次数、右滑与收放草稿时的阅读空间。验证长回复首行、返回末尾、预览撤回与正式回复接续。核对相似消息计数、查找、引用、选中状态与分组边界。检查三位数切换时的按钮位置。
 * [POS]: 对话展示层的浏览器回归。操作记录仍按逐条原文验证。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { build, fixtureAPI, project, workspaceURL } from "./fixtures";
import { openChat, openPreview, start, touchMessage } from "./agent-chat-fixture";

for (const en of [false, true]) test(`question shortcut shares the toolbar without resizing history (${en ? "en" : "zh"})`, async ({ page }, info) => {
  const question = en ? "Which version of the desktop client should we publish first for `macOS`?"
    : "这次要先发布哪个架构的 `macOS` 客户端？";
  const sent = await openChat(page, { long: true, dark: en, prompt: { question, choices: ["Apple silicon", "Intel"] } });
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const history = page.locator(".agent-stream");
  const bar = page.locator(".agent-reading-bar");
  const back = page.getByRole("button", { name: en ? "Current question" : "当前问题", exact: true });
  const field = page.locator("textarea[name=answer]");
  const touch = !!info.project.use.hasTouch;
  const note = "Keep symbols";
  await field.fill(note);
  await page.evaluate(() => document.fonts.ready);
  for (const width of [390, 320, 768, 980, 1440]) {
    await page.setViewportSize({ width, height: 720 });
    await history.press("End");
    await expect(back).toHaveCount(0);
    const before = await history.boundingBox();
    const tools = await bar.locator(".agent-reading-actions").boundingBox();
    await history.press("Home");
    await expect(back).toBeInViewport({ ratio: 1 });
    await expect(back).toHaveAccessibleDescription(question);
    expect(await history.boundingBox()).toEqual(before);
    expect(await bar.locator(".agent-reading-actions").boundingBox()).toEqual(tools);
    const check = async (minimum = 90) => {
      const box = (await back.boundingBox())!;
      const other = (await bar.locator(".agent-reading-actions:visible, .agent-selection:visible").boundingBox())!;
      expect(box.y + box.height).toBeLessThanOrEqual(before!.y);
      expect(box.x + box.width).toBeLessThanOrEqual(other.x + 1);
      expect(box.width).toBeGreaterThanOrEqual(minimum);
      expect(await bar.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    };
    await check();
    const target = history.locator(".agent-turn").getByText("release.yml", { exact: true });
    await target.evaluate(node => window.getSelection()?.selectAllChildren(node));
    const label = bar.getByText(en ? "Selected text" : "已选片段", { exact: true });
    await expect(label).toBeInViewport({ ratio: 1 });
    await check(44);
    await page.keyboard.press("Escape");
    await expect(label).toHaveCount(0);
    if (touch) await target.tap();
    else await target.click();
    await expect(bar.locator(".agent-selection")).toBeVisible();
    await check();
    expect(await history.boundingBox()).toEqual(before);
    if (touch) await back.tap();
    else await back.press("Enter");
    await expect(back).toHaveCount(0);
    await expect(history.locator(".agent-question")).toBeInViewport({ ratio: 1 });
    await expect(field).toBeFocused();
    await expect(field).toHaveValue(note);
    expect(sent).toEqual([]);
  }
});

for (const en of [false, true]) test(`one visible agent label keeps every reply attributable (${en ? "en" : "zh"})`, async ({ page }, info) => {
  await page.setViewportSize({ width: info.project.use.hasTouch ? 320 : 1180, height: 760 });
  const author = en ? "Build agent" : "构建 Agent";
  const reply = en ? "The installer supports Apple silicon." : "安装包支持 Apple 芯片。";
  const sent = await openChat(page, { dark: en, reply });
  const thread = page.locator(".agent-transcript");
  const names = thread.locator(":scope > .agent-turn[data-role=agent] > .agent-author");
  const check = async () => {
    const labels = await names.evaluateAll(items => items.map(item => ({
      author: item.textContent, visible: item.getBoundingClientRect().width > 1,
    })));
    expect(labels.length).toBeGreaterThan(2);
    expect(labels.filter(label => label.visible)).toEqual([{ author, visible: true }]);
    expect(labels[0].visible).toBe(true);
    for (const label of labels) expect(label.author).toBe(author);
    await expect(thread.locator(".agent-turn").filter({ hasText: reply })).toHaveCount(1);
  };
  await check();
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  await check();
  const field = page.locator("textarea[name=answer]");
  await field.fill("arm64");
  await thread.getByText(reply, { exact: true }).click();
  await page.getByRole("button", { name: en ? "Quote" : "引用", exact: true }).click();
  await expect(page.locator(".agent-quote")).toContainText(author);
  await expect(page.locator(".agent-quote .record-line")).toHaveText(reply);
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("arm64");
  expect(sent).toEqual([]);
});

const line = (n: number, en = false) => en ? `Checked dependencies for target ${n}.` : `已核对第 ${n} 个目标的依赖。`;
const agent = (content: string) => ({ role: "assistant", content });
const series = (count: number, en = false) => Array.from({ length: count }, (_, i) => agent(line(i + 1, en)));

for (const en of [false, true]) test(`action log returns to the same open message and keeps new replies unread (${en ? "en" : "zh"})`, async ({ page }, info) => {
  const mobile = info.project.name === "mobile";
  if (mobile) await page.setViewportSize({ width: 320, height: 540 });
  if (en) {
    await page.context().addCookies([{ name: "artifactory-locale", value: "en", url: "http://127.0.0.1" }]);
    await page.addInitScript(() => localStorage.setItem("artifactory-theme", "dark"));
  }
  const { state, events } = await openPreview(page, 42, false, en);
  const draft = page.locator("textarea[name=answer]");
  await draft.fill("macOS arm64");
  const thread = page.locator(".agent-transcript");
  const updates = thread.locator(".agent-updates");
  await updates.locator("summary").press("Enter");
  const row = updates.getByText(en ? line(15, true) : "已检查第 15 个构建目标。", { exact: true });
  await row.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
  const offset = () => row.evaluate(node => Math.round(node.getBoundingClientRect().top -
    document.querySelector(".agent-reading-bar")!.getBoundingClientRect().bottom));
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const chat = button(en ? "Chat" : "对话");
  const records = button(en ? "Action log" : "操作记录");
  const bottom = button(en ? "Jump to bottom" : "回到底部");
  const unread = button(en ? "New messages" : "新消息");
  const shot = (step: string) => page.screenshot({ path: info.outputPath("switch-" + step + (en ? "-dark" : "") + ".png"), scale: "css" });
  await expect(bottom).toBeInViewport();
  const before = await offset();
  expect(before).toBeGreaterThan(0);
  await shot("reading");
  await records.click();
  await expect(thread).toBeHidden();
  await expect(page.getByRole("searchbox")).toBeInViewport();
  await shot("records");
  const record = page.locator(".audit-action-list .audit-action").nth(14);
  await expect(record).toHaveAccessibleName(en ? /Model message.*target 15/ : /模型消息.*第 15 个构建目标/);
  const subject = record.locator(".audit-action-copy > span");
  expect(await subject.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1)).toBe(true);
  if (mobile) {
    await page.locator(".audit-mobile-jump").first().getByRole("button").tap();
    await expect(page.locator(".audit-inspector-anchor")).toBeFocused();
    await expect(chat).toBeInViewport({ ratio: 1 });
    const back = page.locator(".audit-inspector-anchor .audit-mobile-jump");
    await expect(back).toBeInViewport({ ratio: 1 });
    expect((await back.boundingBox())!.y).toBeGreaterThanOrEqual((await chat.boundingBox())!.y + (await chat.boundingBox())!.height);
  }
  const reads = state.previewReads;
  state.preview = undefined;
  state.complete = true;
  state.finalText = en ? "The signing profile is ready." : "已确认签名配置。";
  await page.clock.fastForward(3100);
  await expect(page.locator(".audit-action-list")).toContainText(state.finalText);
  expect(state.previewReads).toBe(reads);
  if (mobile) await chat.tap();
  else await chat.press("Enter");
  await expect(chat).toBeFocused();
  await expect(draft).toHaveValue("macOS arm64");
  await shot("returned");
  await expect(updates).toHaveAttribute("open", "");
  await expect(unread).toHaveAccessibleDescription(state.finalText);
  expect(Math.abs(await offset() - before)).toBeLessThanOrEqual(1);
  await unread.click();
  const reply = thread.getByText(state.finalText);
  await expect(reply).toBeInViewport();
  await records.click();
  await chat.click();
  await expect(reply).toBeInViewport();
  await expect(bottom.or(unread)).toHaveCount(0);
  await expect(draft).toHaveValue("macOS arm64");
  expect(events.writes).toEqual([]);
});

for (const en of [false, true]) test(`the unread reply shows its latest paragraph without moving the reader (${en ? "en" : "zh"})`, async ({ page }, info) => {
  const mobile = info.project.name === "mobile";
  if (mobile) await page.setViewportSize({ width: 320, height: 540 });
  if (en) {
    await page.context().addCookies([{ name: "artifactory-locale", value: "en", url: "http://127.0.0.1" }]);
    await page.addInitScript(() => localStorage.setItem("artifactory-theme", "dark"));
  }
  const { state, events } = await openPreview(page, 42, false, en);
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const history = page.locator(".agent-stream");
  const input = page.locator("textarea[name=answer]");
  await input.fill("arm64");
  await history.locator(".agent-updates summary").press("Enter");
  await history.press("Home");
  const bottom = page.getByRole("button", { name: en ? "Jump to bottom" : "回到底部" });
  const jump = page.getByRole("button", { name: en ? "New messages" : "新消息", exact: true });
  const shot = (step: string) => page.screenshot({ path: info.outputPath("glance-" + step + (en ? "-dark" : "") + ".png"), scale: "css" });
  await expect(bottom).toBeVisible();
  const first = en ? "Found the signing profile." : "已找到签名配置。";
  state.preview = { text: start + "\n\n**" + first + "**", revision: 3 };
  await page.clock.fastForward(1100);
  await expect(jump).toBeInViewport({ ratio: 1 });
  await shot("live");
  await expect(jump).toHaveAccessibleDescription(first);
  await expect(jump.getByText(first)).toBeVisible();
  const initial = await jump.boundingBox();
  const next = en ? "Verifying release.yml" : "正在核对 release.yml";
  state.preview = { text: first + "\n\n" + next + " " + "x".repeat(180), revision: 4 };
  await page.clock.fastForward(1100);
  await expect(jump).toContainText(next);
  await expect(jump).not.toContainText(first);
  expect(await jump.boundingBox()).toEqual(initial);
  expect(await jump.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await expect(history).toBeFocused();
  expect(await history.evaluate(el => el.scrollTop)).toBe(0);
  await shot("long");
  if (mobile) {
    await page.setViewportSize({ width: 320, height: 360 });
    await expect(jump).toBeInViewport({ ratio: 1 });
    await expect(jump.getByText(next, { exact: false })).toBeHidden();
    await expect(jump).toHaveAccessibleDescription(/release.yml/);
    await shot("short");
    await page.setViewportSize({ width: 320, height: 540 });
  }
  state.preview = undefined;
  state.complete = true;
  state.finalText = en ? "The DMG is ready for signing." : "可以为 DMG 签名。";
  await page.clock.fastForward(1100);
  await expect(jump).toHaveAccessibleDescription(state.finalText);
  await page.getByRole("button", { name: en ? "Collapse chat" : "收起对话" }).click();
  await expect(jump).toHaveAccessibleDescription(state.finalText);
  await expect(jump).toBeInViewport({ ratio: 1 });
  await shot("inline");
  await jump.click();
  await expect(history.locator(".agent-transcript").getByText(state.finalText)).toBeInViewport();
  await expect(input).toHaveValue("arm64");
  await expect(input).not.toBeFocused();
  expect(events.writes).toEqual([]);
});

for (const en of [false, true]) test(`live toolbar keeps the draft and unread reply in view (${en ? "en" : "zh"})`, async ({ page, browserName }, info) => {
  await page.setViewportSize({ width: 320, height: 480 });
  if (en) {
    await page.context().addCookies([{ name: "artifactory-locale", value: "en", url: "http://127.0.0.1" }]);
    await page.addInitScript(() => localStorage.setItem("artifactory-theme", "dark"));
  }
  const { state, events } = await openPreview(page, 42, false, en);
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const stream = page.locator(".agent-stream");
  const input = page.locator(".agent-live textarea");
  const toggle = page.locator(".agent-live > button[aria-expanded]");
  const layout = () => page.locator(".planning-audit").evaluate(root => {
    const rect = (selector: string) => root.querySelector(selector)!.getBoundingClientRect();
    const title = rect(".agent-chat-title h1");
    const number = rect(".agent-chat-title span:last-child");
    const status = rect(".agent-progress-copy");
    const toggle = rect(".agent-live > button[aria-expanded=true]");
    const actions = rect(".agent-reading-actions");
    const history = rect(".agent-stream");
    return title.right < number.left && title.bottom <= status.top + 1 && status.bottom <= history.top &&
      Math.max(number.right, status.right) <= toggle.left && toggle.right <= actions.left &&
      toggle.bottom <= history.top && Math.min(toggle.width, toggle.height) >= 44 &&
      history.height >= 260 && [...root.querySelectorAll(".agent-progress-detail,.agent-chat-title span:last-child")]
        .every(node => node.scrollWidth <= node.clientWidth + 1);
  });
  await input.fill("arm64");
  await input.press("Shift+ArrowLeft");
  await page.evaluate(() => document.fonts.ready);
  await expect.poll(layout).toBe(true);
  const editor = await input.boundingBox();
  await toggle.click();
  await expect(toggle).toContainText("arm64");
  await toggle.click();
  await expect(input).toBeFocused();
  expect(await input.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])).toEqual([4, 5]);
  await stream.locator(".agent-updates summary").press("Enter");
  await stream.press("Home");
  state.preview = { revision: 3, text: "macOS arm64" };
  await page.clock.fastForward(1100);
  const unread = page.getByRole("button", { name: en ? "New messages" : "新消息" });
  await expect(unread).toBeInViewport({ ratio: 1 });
  await expect.poll(layout).toBe(true);
  if (browserName === "chromium" && info.project.name === "mobile") {
    const before = await stream.boundingBox();
    const gesture = await touchMessage(page, stream.locator(".agent-turn[data-role=agent]").first());
    await gesture.move(24);
    await gesture.move(83);
    await expect(page.locator(".agent-swipe")).toBeVisible();
    expect.soft(await stream.boundingBox()).toEqual(before);
    await gesture.release(true);
    await expect(page.locator(".agent-swipe")).toBeHidden();
    await expect(page.locator(".agent-quote")).toHaveCount(0);
  }
  for (const width of [375, 380, 480, 767, 768, 820, 1280, 320]) {
    await page.setViewportSize({ width, height: 480 });
    await expect.poll(layout).toBe(true);
    await expect(unread).toBeInViewport({ ratio: 1 });
    expect(await stream.evaluate(node => node.scrollTop)).toBe(0);
  }
  expect(await input.boundingBox()).toEqual(editor);
  await unread.click();
  await expect(stream.locator(".agent-preview")).toBeInViewport({ ratio: 1 });
  await expect(input).toHaveValue("arm64");
  await expect(input).not.toBeFocused();
  expect(events.writes).toEqual([]);
});

for (const en of [false, true]) test(`wide live toolbar keeps the build number clear of the draft toggle (${en ? "en" : "zh"})`, async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 480 });
  if (en) await page.context().addCookies([{ name: "artifactory-locale", value: "en", url: "http://127.0.0.1" }]);
  const projectName = (en ? "Desktop Release Package " : "桌面构建客户端").repeat(10);
  const { events, state } = await openPreview(page, 42, false, en, { confirmedCalls: 123, projectName });
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  await expect(page.locator(".agent-chat-title .record-line")).toHaveText(projectName);
  await page.evaluate(() => document.fonts.ready);
  const toggle = page.locator(".agent-live > button[aria-expanded]");
  const field = page.locator(".agent-live textarea");
  const history = page.locator(".agent-stream");
  await field.fill("arm64");
  await field.press("Shift+ArrowLeft");
  for (const [width, height] of [[768, 480], [1024, 480], [1440, 480], [820, 360], [768, 459]]) {
    await page.setViewportSize({ width, height });
    const number = await page.locator(".agent-chat-title span:last-child").boundingBox();
    const action = await toggle.boundingBox();
    const search = await page.locator(".agent-reading-actions button").first().boundingBox();
    expect(action!.height).toBeGreaterThanOrEqual(44);
    expect(number!.width).toBeGreaterThan(20);
    expect(number!.x + number!.width).toBeLessThan(action!.x);
    expect(action!.x + action!.width).toBeLessThanOrEqual(search!.x);
    expect(action!.y + action!.height).toBeLessThanOrEqual((await history.boundingBox())!.y);
  }
  await toggle.click();
  await expect(toggle).toContainText("arm64");
  await toggle.click();
  await expect(field).toBeFocused();
  expect(await field.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])).toEqual([4, 5]);
  const inputBounds = await field.boundingBox();
  const historyBounds = await history.boundingBox();
  await history.locator(".agent-updates summary").press("Enter");
  await history.press("Home");
  state.preview = { revision: 3, text: "macOS arm64" };
  await page.clock.fastForward(1100);
  const unread = page.getByRole("button", { name: en ? "New messages" : "新消息" });
  await expect(unread).toBeInViewport({ ratio: 1 });
  const reading = await toggle.boundingBox();
  const visible = await history.boundingBox();
  expect(reading!.height).toBeGreaterThanOrEqual(36);
  expect(reading!.y).toBeGreaterThanOrEqual(visible!.y + visible!.height);
  expect(await field.boundingBox()).toEqual(inputBounds);
  expect(await history.evaluate(node => node.scrollTop)).toBe(0);
  await unread.click();
  await expect(history.locator(".agent-preview")).toBeInViewport({ ratio: 1 });
  expect(await history.boundingBox()).toEqual(historyBounds);
  await expect(field).toHaveValue("arm64");
  expect(events.writes).toEqual([]);
});

test("live toolbar shows the confirmed call count when the runtime is unavailable", async ({ page }) => {
  await page.context().addCookies([{ name: "artifactory-locale", value: "en", url: "http://127.0.0.1" }]);
  await page.setViewportSize({ width: 320, height: 480 });
  const { state, events } = await openPreview(page, 1, false, true, { confirmedCalls: 123 });
  await page.getByRole("button", { name: "Expand chat" }).click();
  await page.evaluate(() => document.fonts.ready);
  const count = page.locator(".agent-live .agent-progress-detail");
  await expect(count.locator(".agent-calls-full")).toHaveText("123 confirmed model calls");
  state.complete = true;
  state.preview = undefined;
  await page.clock.fastForward(1100);
  await expect(page.locator(".agent-preview")).toHaveCount(0);
  for (const width of [320, 379, 380, 390, 419, 420, 768, 1280]) {
    await page.setViewportSize({ width, height: 480 });
    const label = count.locator(width < 420 ? ".agent-calls-short" : ".agent-calls-full");
    await expect(label).toHaveText(width < 420 ? "123 confirmed" : "123 confirmed model calls");
    await expect(count).toBeInViewport({ ratio: 1 });
    // WebKit 对行内文字按子像素取整。直接核对文字边界与计数栏的滚动宽度。
    const text = (await label.boundingBox())!;
    const box = (await count.boundingBox())!;
    expect(text.height).toBeGreaterThan(10);
    expect(text.x + text.width).toBeLessThanOrEqual(box.x + box.width + 1);
    expect(await count.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  }
  expect(events.writes).toEqual([]);
});

test("a withdrawn preview alone never leaves a stale unread reply", async ({ page }) => {
  const { state } = await openPreview(page, 44, true);
  await page.getByRole("button", { name: "展开对话" }).click();
  const history = page.locator(".agent-stream");
  await history.locator(".agent-updates summary").press("Enter");
  await history.press("Home");
  const bottom = page.getByRole("button", { name: "回到底部" });
  const jump = page.getByRole("button", { name: "新消息" });
  await expect(bottom).toBeVisible();
  state.preview = { text: "暂时显示的签名说明\n\n```yaml\ntarget: dmg\n```", revision: 4 };
  await page.clock.fastForward(1100);
  await expect(jump).toBeVisible();
  await expect(jump).toHaveAccessibleDescription("暂时显示的签名说明");
  await expect(jump).not.toContainText("target: dmg");
  state.preview = undefined;
  await page.clock.fastForward(1100);
  await expect(history.locator(".agent-preview")).toHaveCount(0);
  await expect(bottom).toBeVisible();
  await expect(jump).toHaveCount(0);
  expect(await history.evaluate(el => el.scrollTop)).toBe(0);
  state.files.push("src/index.ts");
  await page.clock.fastForward(1100);
  const update = page.getByRole("button", { name: "操作更新" });
  await expect(update).toBeVisible();
  await expect(update).toHaveAccessibleDescription("读取文件 · index.ts");
  await expect(update).not.toContainText("暂时显示");
  await expect(jump).toHaveCount(0);
  await update.click();
  await expect(history.locator(".agent-action")).toBeInViewport();
  await expect(update).toHaveCount(0);
});

for (const expanded of [true, false]) for (const saved of [true, false]) {
  test(`long unread reply starts at the first line (expanded=${expanded}, saved=${saved})`, async ({ page }, info) => {
    const mobile = info.project.name === "mobile";
    if (mobile) await page.setViewportSize({ width: 320, height: 480 });
    const { state, events } = await openPreview(page, 42);
    if (expanded) await page.getByRole("button", { name: "展开对话" }).click();
    const stream = page.locator(".agent-stream");
    const input = page.locator("textarea[name=answer]");
    await input.fill("保留调试符号");
    await stream.locator(".agent-updates summary").press("Enter");
    if (expanded) await stream.press("Home");
    else await stream.locator(".agent-turn").nth(3).evaluate(node => node.scrollIntoView({ block: "center" }));
    const bottom = page.getByRole("button", { name: "回到底部" });
    const jump = page.getByRole("button", { name: "新消息" });
    await expect(bottom).toBeInViewport();
    const first = "找到两处需要更新的配置。";
    const last = "请核对安装包版本。";
    const text = "**" + first + "**\n\n" + "下一步将核对各平台的打包设置。\n\n".repeat(42) + last;
    state.complete = saved;
    state.finalText = text;
    state.preview = saved ? undefined : { text, revision: 4 };
    if (saved) state.files.push("src/desktop/settings.ts");
    await page.clock.fastForward(1100);
    await expect(jump).toHaveAccessibleDescription(last);
    const start = stream.locator(".agent-transcript").getByText(first, { exact: true });
    await expect(start).not.toBeInViewport();
    if (mobile) await jump.tap();
    else await jump.press("Enter");
    await expect(bottom).toBeVisible();
    await expect(start).toBeInViewport({ ratio: 1 });
    const gap = async () => start.evaluate(node =>
      node.getBoundingClientRect().top - document.querySelector(".agent-reading-bar")!.getBoundingClientRect().bottom);
    expect(await gap()).toBeGreaterThanOrEqual(0);
    expect(await gap()).toBeLessThan(48);
    await expect(input).not.toBeFocused();
    if (expanded) await expect(stream).toBeFocused();
    const top = await gap();
    if (!saved) {
      state.preview = { text: text + "\n\n正在生成清单。", revision: 5 };
      await page.clock.fastForward(1100);
      await expect(jump).toHaveAccessibleDescription("正在生成清单。");
      expect(await gap()).toBeCloseTo(top, 0);
      await jump.click();
    } else await bottom.click();
    await expect(stream.locator(".agent-transcript").getByText(last, { exact: true })).toBeInViewport();
    await expect(bottom.or(jump)).toHaveCount(0);
    await expect(input).toHaveValue("保留调试符号");
    await expect(input).not.toBeFocused();
    expect(events.writes).toEqual([]);
  });
}

async function open(page: Page, en: boolean, groups: ReturnType<typeof series>[], live = false) {
  if (live) await page.clock.install();
  if (en) {
    await page.context().addCookies([{ name: "artifactory-locale", value: "en", url: "http://127.0.0.1" }]);
    await page.addInitScript(() => localStorage.setItem("artifactory-theme", "dark"));
  }
  const api = await fixtureAPI(page, live ? "viewer" : "admin");
  const question = en ? "Which packages should I build?" : "这次要生成哪种安装包？";
  const goal = en ? "Package the desktop app" : "打包桌面客户端";
  const snapshot = { ...build, goal, jobs: [], status: live ? "planning" : "needs_input",
    clarification: live ? null : { question, choices: ["DMG", "ZIP"], run_id: "run" } };
  await page.route("**/projects/by-slug/desktop-client/builds/128", route => route.fulfill({ json: snapshot }));
  await page.route("**/builds/build-main/events", route => route.fulfill({
    contentType: "text/event-stream", body: `retry: 600000\nevent: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`,
  }));
  await page.route("**/planning/conversations", route => route.fulfill({ json: {
    conversations: groups.map((_, i) => ({ run_id: "run", generation: i + 1, started_at: build.created_at,
      status: live ? "running" : "needs_input" })),
  } }));
  for (const [index, messages] of groups.entries()) {
    await page.route(`**/planning/conversations/run/${index + 1}/messages?*`, route => {
      const after = Number(new URL(route.request().url()).searchParams.get("after"));
      return route.fulfill({ json: {
        messages: messages.map((payload, i) => ({ kind: "message", sequence: i + 1, created_at: build.created_at, payload })).slice(after),
        next_cursor: null,
      } });
    });
  }
  await page.goto(workspaceURL(`/projects/${project.slug}/builds/${build.number}`));
  await page.getByRole("tab", { name: "Agent", exact: true }).click();
  const thread = page.locator(".agent-transcript");
  await expect(thread).toContainText(groups[0][0].content);
  return { question, goal, thread, writes: api.writes };
}

for (const en of [false, true]) test(`keep the first and latest update around a long series (${en ? "en" : "zh"})`, async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 600 });
  const conclusion = en ? "Both DMG and ZIP are supported." : "可以生成 DMG 和 ZIP 两种格式。";
  const { thread, goal, question, writes } = await open(page, en, [[...series(24, en), agent(conclusion)]]);
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const field = page.locator('textarea[name="answer"]');
  const draft = en ? "Include symbols" : "保留调试符号";
  await field.fill(draft);
  const shot = (part: string) => page.screenshot({ path: info.outputPath("agent-series-" + part + (en ? "-dark" : "") + ".png"), scale: "css" });
  await page.evaluate(() => document.fonts.ready);
  await shot("collapsed");
  const group = thread.locator(".agent-updates");
  const summary = group.locator("summary");
  await expect(summary).toContainText("22", { timeout: 1500 });
  await expect(group).not.toHaveAttribute("open");
  for (const text of [goal, line(1, en), line(24, en), conclusion, question]) {
    await expect(thread.getByText(text, { exact: true })).toBeInViewport({ ratio: 1 });
  }
  await expect(field).toBeInViewport({ ratio: 1 });
  await expect(thread.getByText(line(12, en), { exact: true })).toBeHidden();
  await summary.press("Enter");
  await expect(group.locator(".agent-turn")).toHaveCount(22);
  await expect(group.getByText(line(2, en), { exact: true })).toBeInViewport({ ratio: 1 });
  await shot("open");
  await summary.press("Escape");
  await expect(summary).toBeFocused();
  await expect(group).not.toHaveAttribute("open");
  await page.getByRole("button", { name: en ? "Find in chat" : "查找对话" }).click();
  const query = page.getByRole("combobox");
  await query.fill(en ? "target 12" : "第 12 个");
  await query.press("Enter");
  await expect(group).toHaveAttribute("open", "");
  await expect(group.locator("mark")).toBeInViewport({ ratio: 1 });
  const selected = group.locator('[data-selected="true"]');
  await expect(selected).toContainText(line(12, en));
  await shot("located");
  await page.getByRole("button", { name: en ? "Quote" : "引用", exact: true }).click();
  await expect(page.locator(".agent-quote")).toContainText(line(12, en));
  await expect(field).toHaveValue(draft);
  await expect(field).toBeFocused();
  await expect(field).toBeInViewport({ ratio: 1 });
  const report = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(report.violations.map(v => [v.id, v.nodes.map(n => n.target)])).toEqual([]);
  expect(writes).toEqual([]);
});

test("separate generations, user replies, questions, code and skipped numbers break a run", async ({ page }) => {
  const repeated = Array.from({ length: 5 }, () => agent("等待签名服务。"));
  const messages = [
    ...series(3), { role: "user", content: "还要附校验文件。" }, agent(line(4)), agent(line(5)),
    ...series(3), agent(line(5)), agent(line(6)), ...repeated,
    ...series(6).map((_, i) => agent(`需要第 ${i + 1} 种格式吗？`)),
    ...series(6).map((_, i) => agent("签名文件在 `file-" + i + "`。")),
    ...series(6).map((_, i) => agent("附加信息\n" + line(i + 1))),
    ...series(3),
  ];
  const { thread, writes } = await open(page, false, [messages, [agent(line(4)), agent(line(5)), agent(line(6))]]);
  const summaries = thread.locator(".agent-updates summary");
  await expect(summaries).toHaveCount(1);
  await expect(summaries).toHaveText("中间 3 条相似消息");
  await expect(thread.locator(".agent-updates .agent-turn")).toHaveCount(3);
  await expect(thread.locator(".agent-updates .audit-document").first()).toHaveText("等待签名服务。");
  await expect(thread.getByText("还要附校验文件。")).toBeVisible();
  await expect(thread.getByText("需要第 3 种格式吗？")).toBeVisible();
  await expect(thread.getByText("file-3")).toBeVisible();
  expect(writes).toEqual([]);
});

test("a selected latest update stays readable as the next batch arrives", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 520 });
  const messages = series(20);
  const { thread, writes } = await open(page, false, [messages], true);
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true,
    value: { writeText: async (text: string) => { document.documentElement.dataset.copied = text; } } }));
  await page.getByRole("button", { name: "展开对话" }).click();
  const group = thread.locator(".agent-updates");
  const summary = group.locator("summary");
  await expect(summary).toContainText("18");
  await thread.getByText(line(20), { exact: true }).click();
  messages.push(agent(line(21)));
  await page.clock.fastForward(3100);
  await expect(summary).toContainText("19");
  await expect(group).toHaveAttribute("open", "");
  const selected = group.locator('[data-selected="true"]');
  await expect(selected).toContainText(line(20));
  await expect(selected).toBeInViewport({ ratio: 1, timeout: 1800 });
  await page.getByRole("button", { name: "复制", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-copied", line(20));
  await expect(page.getByRole("button", { name: "引用", exact: true })).toHaveCount(0);
  await summary.click();
  await expect(page.locator(".agent-selection")).toHaveCount(0);
  await expect(group).not.toHaveAttribute("open");
  await expect(thread.getByText(line(21), { exact: true })).toBeInViewport({ ratio: 1 });
  expect(writes).toEqual([]);
});

test("all messages keeps the selected update when newer messages arrive", async ({ page }) => {
  const messages = series(20);
  const { thread, writes } = await open(page, false, [messages], true);
  await page.getByRole("button", { name: "展开对话" }).click();
  await page.getByRole("button", { name: "查找对话" }).click();
  await page.getByRole("option").filter({ hasText: line(16) }).click();
  const bar = page.locator(".agent-matches");
  await expect(bar.getByRole("status")).toHaveText("5 / 21");
  messages.push(agent(line(21)));
  await page.clock.fastForward(3100);
  await expect(bar.getByRole("status")).toHaveText("6 / 22");
  await expect(thread.locator("[data-selected=true]")).toContainText(line(16));
  await bar.getByRole("button", { name: "全部消息" }).click();
  const selected = page.getByRole("option", { selected: true });
  await expect(selected).toContainText(line(16));
  await expect(selected).toBeInViewport({ ratio: 1 });
  expect(writes).toEqual([]);
});

test("search includes all updates and opens the selected message without a keyword", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 590 });
  const { thread, writes } = await open(page, false, [series(32)]);
  await page.getByRole("button", { name: "展开对话" }).click();
  const find = page.getByRole("button", { name: "查找对话" });
  await find.click();
  const options = page.getByRole("option");
  await expect(options.filter({ hasText: "个目标的依赖" })).toHaveCount(32);
  await options.filter({ hasText: line(16) }).click();
  const summary = thread.locator(".agent-updates summary");
  const hit = thread.locator(".agent-updates [data-selected=true]");
  await expect(hit).toContainText(line(16));
  await expect(hit).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".agent-matches").getByRole("status")).toHaveText("18 / 34");
  await page.getByRole("button", { name: "较早的消息" }).click();
  await expect(hit).toContainText(line(15));
  await expect.poll(() => hit.evaluate(node => Math.round(node.getBoundingClientRect().top -
    document.querySelector(".agent-updates summary")!.getBoundingClientRect().bottom)), { timeout: 1800 }).toBeGreaterThanOrEqual(0);
  await page.keyboard.press("Escape");
  await summary.press("Escape");
  await expect(summary).toBeFocused();
  await expect(thread.locator(".agent-updates")).not.toHaveAttribute("open");
  await find.click();
  await page.getByRole("combobox").fill("个目标的依赖");
  await page.keyboard.press("Enter");
  const bar = page.locator(".agent-selection");
  await expect(bar.getByRole("status")).toHaveText("1 / 32");
  await bar.getByRole("button", { name: "较早的匹配消息" }).press("Enter");
  await expect(bar.getByRole("status")).toHaveText("2 / 32");
  await expect(hit).toContainText(line(31));
  await expect(hit.locator("mark")).toBeInViewport({ ratio: 1 });
  expect(writes).toEqual([]);
});

test("all messages keeps the arrows still when wrapping from three digits to one", async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 520 });
  const { writes } = await open(page, false, [series(124)]);
  await page.getByRole("button", { name: "展开对话" }).click();
  await page.getByRole("button", { name: "查找对话" }).click();
  const input = page.getByRole("combobox");
  await input.press("ArrowUp");
  await input.press("Enter");
  const bar = page.locator(".agent-selection");
  const count = bar.getByRole("button", { name: "全部消息" });
  const status = count.getByRole("status");
  const arrow = bar.getByRole("button", { name: "较新的消息" });
  await expect(status).toHaveText("126 / 126");
  await page.screenshot({ path: info.outputPath("agent-browse-count.png"), scale: "css" });
  expect(await status.evaluate(el => el.clientHeight <= parseFloat(getComputedStyle(el).lineHeight) + 1)).toBe(true);
  const position = await arrow.boundingBox();
  await count.dispatchEvent("keydown", { key: "ArrowUp", isComposing: true });
  await expect(status).toHaveText("126 / 126");
  await count.press("ArrowUp");
  await expect(status).toHaveText("1 / 126");
  expect(await arrow.boundingBox()).toEqual(position);
  await arrow.click();
  await expect(status).toHaveText("126 / 126");
  expect(writes).toEqual([]);
});
