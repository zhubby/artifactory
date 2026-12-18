/**
 * [INPUT]: 依赖 agent-chat-fixture 的已保存正文、草稿与提交记录。
 * [OUTPUT]: 核对窄屏引文的署名、路径换行、文件名、普通正文、选段、复制、焦点与提交原文。验证单行回复的行尾操作、空间不足时的回退与点选标记。验证长回复右侧的悬停位置、键盘焦点和整条引用。短屏点选消息时核对正文位置、返回入口、引用、只读复制与查找导航。核对正反选段、行尾避让、复制与引用距离、多行边界、滚动回退、取消和只读权限。
 * [POS]: 对话选段的浏览器回归。使用本地模拟接口和原生文本选区。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { expectReply, first, note, openChat, run } from "./agent-chat-fixture";

const phrase = "在发布归档中保留调试符号";
const reply = "桌面客户端可以生成 DMG 和 ZIP。\n\n**" + phrase + "**，方便定位源码行。\n\n只发布 DMG 安装包。";

async function dragText(page: Page, reverse = false) {
  await page.evaluate(() => document.fonts.ready);
  const target = page.locator(".agent-turn").getByText(phrase, { exact: true });
  await expect(target).toBeInViewport({ ratio: 1 });
  const box = (await target.boundingBox())!;
  const left = box.x + 1;
  const right = box.x + box.width - 1;
  const x = reverse ? left : right;
  const y = box.y + box.height / 2;
  await page.mouse.move(reverse ? right : left, y);
  await page.mouse.down();
  await page.mouse.move(x, y, { steps: 12 });
  await page.mouse.up();
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(phrase);
  return { x, y, box };
}

const shortReply = "**macOS** 安装包已签名。需要保留调试符号吗？";

const signingFile = "clients/desktop/packaging/production/signing/profiles/release-arm64.yml";
for (const [name, reply, isPath] of [
  ["relative path", signingFile, true],
  ["inline code", "`" + signingFile + "`", true],
  ["Windows code", "`C:\\Program Files\\Desktop\\signing profiles\\release-arm64.yml`", true],
  ["sentence", "请检查签名配置：" + signingFile, false],
  ["link", "https://example.com/" + signingFile, false],
] as const) test(`quote preview keeps source and draft (${name})`, async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 700 });
  const sent = await openChat(page, { reply });
  await page.getByRole("button", { name: "展开对话" }).click();
  const input = page.locator("textarea[name=answer]");
  const source = page.locator(".agent-turn").filter({ hasText: "release-arm64.yml" }).last().locator("p").first();
  await page.evaluate(() => document.fonts.ready);
  if (reply === signingFile) {
    // 窄屏能放下各目录时，目录名内部不能换行。
    const lines = await source.evaluate(node => {
      const range = document.createRange();
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      const parts = [];
      while (walker.nextNode()) {
        range.selectNodeContents(walker.currentNode);
        parts.push(range.getClientRects().length);
      }
      return parts;
    });
    expect(lines.every(count => count === 1)).toBe(true);
  }
  await page.setViewportSize({ width: 320, height: 600 });
  if (name === "inline code") {
    const rows = await source.evaluate(node => node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).lineHeight));
    expect(Math.round(rows)).toBe(2);
  }
  if (info.project.use.hasTouch) await source.tap();
  else await source.click();
  await page.getByRole("button", { name: "引用", exact: true }).click();
  const choices = page.locator(".agent-choices button");
  await choices.first().click();
  await input.fill(note);
  const preview = page.locator(".agent-quote-preview button");
  const line = preview.locator(".record-line");
  const visibleText = reply.replaceAll("`", "");
  await expect(preview).toHaveAccessibleName("查看引用 · 构建 Agent");
  await expect(line).toHaveText(visibleText);
  await expect(line).toHaveCSS("direction", isPath ? "rtl" : "ltr");
  if (isPath) await expect(preview).toHaveAttribute("aria-description", visibleText);
  else await expect(preview).not.toHaveAttribute("aria-description");
  const author = (await preview.locator("> strong").boundingBox())!;
  const text = (await line.boundingBox())!;
  expect(author.y + author.height).toBeLessThanOrEqual(text.y);
  expect(text.width).toBeGreaterThan(165);
  expect((await preview.boundingBox())!.height).toBe(44);
  if (info.project.use.hasTouch) await preview.tap();
  else await preview.press("Enter");
  const original = page.locator(".agent-review-text");
  await expect(original).toHaveText(reply);
  if (isPath) {
    await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true,
      value: { writeText: async (text: string) => { document.documentElement.dataset.copied = text; } } }));
    await page.locator(".agent-quote-copy").getByRole("button", { name: "复制", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-copied", reply);
    const selection = await original.evaluate(node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const selected = window.getSelection()!;
      selected.removeAllRanges();
      selected.addRange(range);
      return selected.toString();
    });
    expect(selection).toBe(reply);
  }
  await page.keyboard.press("Escape");
  await expect(preview).toBeFocused();
  await page.setViewportSize({ width: 960, height: 740 });
  const label = (await preview.locator("> strong").boundingBox())!;
  expect(label.x + label.width).toBeLessThan((await line.boundingBox())!.x);
  await choices.last().click();
  await expectReply(input, "暂不签名", note);
  expect(sent).toEqual([]);
  await input.press("Control+Enter");
  await expect.poll(() => sent).toEqual([{ run_id: run, answer: "> 构建 Agent\n> " + reply + "\n\n暂不签名\n" + note }]);
});

for (const viewer of [false, true]) test(`short reply actions fit after the text (${viewer ? "inline viewer" : "expanded editor"})`, async ({ page, browserName }, info) => {
  test.skip(!!info.project.use.hasTouch, "鼠标悬停");
  await page.setViewportSize({ width: 820, height: 790 });
  const sent = await openChat(page, { reply: shortReply, viewer });
  if (!viewer) await page.getByRole("button", { name: "展开对话" }).click();
  const input = page.locator("textarea[name=answer]");
  if (!viewer) await input.fill(note);
  const row = page.locator(".agent-turn").filter({ hasText: "安装包已签名" });
  const word = row.locator("strong");
  const actions = row.locator(".agent-quick > div");
  await page.evaluate(() => document.fonts.ready);
  await page.mouse.move(2, 2);
  await word.scrollIntoViewIfNeeded();
  const line = () => row.locator("p").evaluate(node => {
    const range = document.createRange();
    range.selectNodeContents(node);
    return range.getBoundingClientRect().toJSON();
  });
  const before = await line();
  await word.hover();
  await expect(actions).toBeInViewport({ ratio: 1 });
  expect(await line()).toEqual(before);
  const rect = (await actions.boundingBox())!;
  const bounds = (await row.boundingBox())!;
  expect(rect.x - before.right).toBeGreaterThanOrEqual(7);
  expect(rect.x - before.right).toBeLessThan(16);
  expect(rect.x + rect.width).toBeLessThanOrEqual(bounds.x + bounds.width);
  expect(Math.abs(rect.y + rect.height / 2 - before.y - before.height / 2)).toBeLessThan(3);
  await expect(row).toHaveCSS("outline-style", "none");
  // 从空白处进入按钮原先所在的位置，点击仍然只选中消息。
  await page.mouse.move(2, 2);
  await expect(actions).toHaveCount(0);
  await page.mouse.move(rect.x + rect.width - 16, rect.y + rect.height / 2);
  await expect(actions).toBeHidden();
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.locator(".agent-selection")).toBeVisible();
  await expect(page.locator(".agent-quote")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await word.hover();
  await expect(actions).toBeVisible();
  if (!viewer) {
    await page.setViewportSize({ width: 390, height: 790 });
    await word.hover();
    await expect(actions).toBeHidden();
    await page.setViewportSize({ width: 820, height: 790 });
    await word.hover();
    await expect(actions).toBeVisible();
  }
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true,
    value: { writeText: async (text: string) => { document.documentElement.dataset.copied = text; } } }));
  const copy = actions.getByRole("button", { name: "复制消息" });
  const quote = actions.getByRole("button", { name: "引用消息" });
  await copy.click();
  await expect(page.locator("html")).toHaveAttribute("data-copied", shortReply);
  if (viewer) await expect(quote).toHaveCount(0);
  else {
    await copy.press(browserName === "webkit" ? "Alt+Tab" : "Tab");
    await page.mouse.move(2, 2);
    await expect(quote).toBeFocused();
    await quote.press("Enter");
    await expect(input).toBeFocused();
    await expect(input).toHaveValue(note);
    await expect(page.locator(".agent-quote .record-line")).toContainText("安装包已签名");
  }
  expect(sent).toEqual([]);
});

test("whole reply selection marks the margin without moving the conversation", async ({ page }, info) => {
  const touch = !!info.project.use.hasTouch;
  await page.setViewportSize({ width: touch ? 390 : 820, height: 705 });
  const sent = await openChat(page, { reply: shortReply });
  await page.getByRole("button", { name: "展开对话" }).click();
  const row = page.locator(".agent-turn").filter({ hasText: "安装包已签名" });
  const word = row.locator("strong");
  const input = page.locator("textarea[name=answer]");
  await page.evaluate(() => document.fonts.ready);
  if (!touch) {
    const multiline = page.locator(".agent-turn").filter({ hasText: "桌面端支持" });
    await multiline.hover();
    await expect(multiline.locator(".agent-quick > div")).toBeHidden();
    await expect(multiline).toHaveCSS("outline-style", "none");
  }
  const position = async () => [await word.boundingBox(), await input.boundingBox()];
  const before = await position();
  if (touch) await word.tap();
  else await word.click();
  await expect(page.locator(".agent-selection")).toBeVisible();
  await expect(row.locator(".agent-quick")).toHaveCount(0);
  await expect(row).toHaveCSS("outline-style", "none");
  expect(await row.evaluate(el => getComputedStyle(el, "::before").backgroundColor)).not.toBe("rgba(0, 0, 0, 0)");
  expect(await position()).toEqual(before);
  await page.keyboard.press("Escape");
  await expect(page.locator(".agent-selection")).toHaveCount(0);
  expect(await position()).toEqual(before);
  expect(sent).toEqual([]);
});

for (const expanded of [false, true]) test(`whole-message actions stay by the reading line (${expanded ? "expanded" : "inline"})`, async ({ page, browserName }, info) => {
  test.skip(!!info.project.use.hasTouch, "鼠标悬停");
  await page.setViewportSize({ width: 1200, height: 780 });
  const message = ["先检查构建目标。\n\n".repeat(25), "**" + phrase + "**", "\n\n核对签名配置。".repeat(25)].join("");
  const sent = await openChat(page, { reply: message, dark: expanded });
  if (expanded) await page.getByRole("button", { name: "Expand chat" }).click();
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true,
    value: { writeText: async (text: string) => { document.documentElement.dataset.copied = text; } } }));
  const input = page.locator("textarea[name=answer]");
  await input.fill(note);
  const row = page.locator(".agent-turn").filter({ hasText: phrase });
  const line = row.getByText(phrase, { exact: true });
  const actions = row.locator(".agent-quick > div");
  const copy = actions.getByRole("button", { name: expanded ? "Copy message" : "复制消息" });
  const quote = actions.getByRole("button", { name: expanded ? "Quote message" : "引用消息" });
  await page.mouse.move(2, 2);
  await page.evaluate(() => document.fonts.ready);
  await line.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
  await expect(line).toBeInViewport({ ratio: 1 });
  const initial = (await line.boundingBox())!;
  const top = await page.locator(".agent-reading-bar").evaluate(node => node.getBoundingClientRect().bottom);
  const bottom = await page.locator(".agent-stream").evaluate(node => Math.min(innerHeight, node.getBoundingClientRect().bottom));
  for (const edge of [top + 3, bottom - 3]) {
    await page.mouse.move(initial.x + 60, edge);
    await expect(actions).toBeInViewport({ ratio: 1 });
    const rect = (await actions.boundingBox())!;
    expect(rect.y).toBeGreaterThanOrEqual(top);
    expect(rect.y + rect.height).toBeLessThanOrEqual(bottom);
    await page.mouse.move(2, 2);
    await expect(actions).toHaveCount(0);
  }
  const y = initial.y + initial.height / 2;
  await page.mouse.move(initial.x + 60, y);
  await expect(actions).toBeInViewport({ ratio: 1 });
  const bar = (await actions.boundingBox())!;
  expect(Math.abs(bar.y + bar.height / 2 - y)).toBeLessThan(2);
  expect(bar.x).toBeGreaterThan(await row.evaluate(el => el.getBoundingClientRect().right));
  expect(bar.x + bar.width).toBeLessThanOrEqual(await page.locator(".agent-transcript").evaluate(el => el.getBoundingClientRect().right));
  await expect(row).toHaveCSS("outline-style", "none");
  await page.mouse.move(initial.x + 10, y + 110, { steps: 6 });
  expect(await actions.boundingBox()).toEqual(bar);
  expect(await line.boundingBox()).toEqual(initial);
  await copy.click();
  await expect(page.locator("html")).toHaveAttribute("data-copied", message);
  expect(await line.boundingBox()).toEqual(initial);
  // WebKit 默认用 Option + Tab 遍历按钮。
  await copy.press(browserName === "webkit" ? "Alt+Tab" : "Tab");
  await expect(quote).toBeFocused();
  await page.mouse.move(2, 2);
  await expect(quote).toBeFocused();
  await quote.press("Enter");
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(note);
  await expect(page.locator(".agent-quote .record-line")).toContainText("先检查构建目标");
  expect(sent).toEqual([]);
});

test("mouse selection keeps the title and puts copy and quote by the release point", async ({ page }, info) => {
  test.skip(!!info.project.use.hasTouch, "鼠标选段");
  const sent = await openChat(page, { reply });
  await page.getByRole("button", { name: "展开对话" }).click();
  const input = page.locator("textarea[name=answer]");
  await input.fill(note);
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true,
    value: { writeText: async (text: string) => { document.documentElement.dataset.copied = text; } } }));
  const { x, y, box } = await dragText(page);
  const actions = page.locator(".agent-selection");
  const copy = actions.getByRole("button", { name: "复制", exact: true });
  const quote = actions.getByRole("button", { name: "引用", exact: true });
  await expect(actions).toBeInViewport({ ratio: 1 });
  for (const button of [copy, quote]) {
    const rect = (await button.boundingBox())!;
    expect(Math.hypot(rect.x + rect.width / 2 - x, rect.y + rect.height / 2 - y)).toBeLessThan(96);
    expect(rect.y + rect.height <= box.y || rect.y >= box.y + box.height).toBeTruthy();
  }
  await expect(page.locator(".agent-chat-title")).toBeVisible();
  const line = await page.locator(".agent-turn").getByText("只发布 DMG 安装包。", { exact: true }).evaluate(node => {
    const range = document.createRange();
    range.selectNodeContents(node);
    return range.getBoundingClientRect().right;
  });
  const popup = (await actions.boundingBox())!;
  expect(popup.y).toBeGreaterThan(box.y + box.height);
  expect(popup.x).toBeGreaterThan(line);
  await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
  await expect(page.locator(".agent-turn[data-selected=true]")).toHaveCSS("outline-style", "none");
  expect(await page.locator(".agent-turn[data-selected=true]").evaluate(el =>
    getComputedStyle(el, "::before").backgroundColor)).toBe("rgba(0, 0, 0, 0)");
  const audit = await new AxeBuilder({ page }).include(".agent-reading-bar").withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(audit.violations.map(v => v.id)).toEqual([]);
  await copy.click();
  await expect(page.locator("html")).toHaveAttribute("data-copied", phrase);
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(phrase);
  await quote.click();
  await expect(actions).toHaveCount(0);
  await expect(page.locator(".agent-quote .record-line")).toHaveText(phrase);
  await expect(input).toHaveValue(note);
  await expect(input).toBeFocused();
  expect(sent).toEqual([]);
});

test("reverse selection in inline chat docks on page scroll and clears on Escape", async ({ page }, info) => {
  test.skip(!!info.project.use.hasTouch, "鼠标选段");
  const sent = await openChat(page, { reply, long: true, viewer: true });
  const target = page.locator(".agent-turn").getByText(phrase, { exact: true });
  await target.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
  const { x, y } = await dragText(page, true);
  const actions = page.locator(".agent-selection");
  await expect(actions).toBeInViewport({ ratio: 1 });
  await expect(actions.getByRole("button", { name: "引用" })).toHaveCount(0);
  const copy = actions.getByRole("button", { name: "复制", exact: true });
  const rect = (await copy.boundingBox())!;
  expect(Math.hypot(rect.x + rect.width / 2 - x, rect.y + rect.height / 2 - y)).toBeLessThan(96);
  await page.mouse.wheel(0, -160);
  await expect(actions.getByText("已选片段")).toBeVisible();
  await expect(copy).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");
  await expect(actions).toHaveCount(0);
  expect(await page.evaluate(() => window.getSelection()?.isCollapsed)).toBeTruthy();
  expect(sent).toEqual([]);
});

test("multiline selection stays clear of the controls and dismisses without quoting", async ({ page }, info) => {
  test.skip(!!info.project.use.hasTouch, "鼠标选段");
  await page.setViewportSize({ width: 820, height: 650 });
  const sent = await openChat(page, { long: true, reply });
  await page.getByRole("button", { name: "展开对话" }).click();
  await page.evaluate(() => document.fonts.ready);
  const { x, y, box } = await dragText(page);
  const actions = page.locator(".agent-selection");
  await expect(actions).toBeVisible();
  await page.mouse.click(x, y);
  await expect(actions).toHaveCount(0);
  const end = page.locator(".agent-turn").getByText("只发布 DMG 安装包。", { exact: true });
  const last = (await end.boundingBox())!;
  await page.mouse.move(box.x + 1, y);
  await page.mouse.down();
  await page.mouse.move(last.x + 96, last.y + last.height / 2, { steps: 10 });
  await expect(actions).toHaveCount(0);
  await page.mouse.up();
  await expect(actions).toBeInViewport({ ratio: 1 });
  const selected = await page.evaluate(() => window.getSelection()!.getRangeAt(0).getBoundingClientRect().toJSON());
  const popup = (await actions.boundingBox())!;
  expect(popup.y >= selected.bottom || popup.y + popup.height <= selected.top).toBeTruthy();
  await expect(page.locator(".agent-chat-title")).toBeVisible();
  await page.locator(".agent-stream").evaluate(node => { node.scrollTop -= 100; });
  await expect(actions.getByText("已选片段")).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(actions).toHaveCount(0);
  await expect(page.locator(".agent-quote")).toHaveCount(0);
  expect(sent).toEqual([]);
});

test("resizing docks a selection and search keeps the match highlighted while quoting", async ({ page }, info) => {
  test.skip(!!info.project.use.hasTouch, "鼠标选段");
  const sent = await openChat(page, { reply });
  await page.getByRole("button", { name: "展开对话" }).click();
  await dragText(page);
  const actions = page.locator(".agent-selection");
  await expect(actions).toHaveCSS("position", "fixed");
  await page.setViewportSize({ width: 900, height: 740 });
  await expect(actions.getByText("已选片段")).toBeInViewport();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "查找对话" }).click();
  await page.getByRole("combobox").fill("可以生成 DMG");
  await page.getByRole("option").click();
  await expect(actions.locator(".agent-matches")).toBeInViewport();
  await dragText(page);
  await expect(page.locator(".agent-turn mark")).toHaveText("可以生成 DMG");
  await expect(actions.locator(".agent-matches")).toHaveCount(0);
  await expect(actions.getByText("已选片段")).toBeVisible();
  await actions.getByRole("button", { name: "引用" }).click();
  await expect(page.locator(".agent-quote .record-line")).toHaveText(phrase);
  expect(sent).toEqual([]);
});

test("narrow screens keep passage actions in the reading bar", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await openChat(page, { reply });
  await page.getByRole("button", { name: "展开对话" }).click();
  const target = page.locator(".agent-turn").getByText(phrase, { exact: true });
  if (info.project.use.hasTouch) await target.evaluate(node => window.getSelection()?.selectAllChildren(node));
  else await dragText(page);
  await expect(page.getByText("已选片段", { exact: true })).toBeInViewport();
  await expect(page.locator(".agent-chat-title")).toBeHidden();
  await page.getByRole("button", { name: "引用", exact: true }).click();
  await expect(page.locator(".agent-quote .record-line")).toHaveText(phrase);
});

for (const en of [false, true]) for (const planning of [false, true]) {
  test(`short chat keeps the selected message in view (${planning ? "planning" : "question"}, ${en ? "en" : "zh"})`, async ({ page }, info) => {
    await page.setViewportSize({ width: 320, height: 360 });
    const question = en ? "Which installer do you need?" : "这次需要哪种安装包？";
    const sent = await openChat(page, { planning, dark: en, prompt: { question, choices: ["DMG", "ZIP"] } });
    await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
    const stream = page.locator(".agent-stream");
    const target = stream.locator(".agent-turn").getByText("release.yml", { exact: true });
    const actions = page.locator(".agent-selection");
    const jump = page.locator(".agent-return button");
    const input = page.locator("textarea[name=answer]");
    if (!planning) await input.fill(note);
    await stream.evaluate(el => { el.scrollTop = 0; });
    await expect(jump).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const select = () => info.project.use.hasTouch ? target.tap() : target.click();
    const place = async () => {
      await target.evaluate(el => el.scrollIntoView({ block: "end", behavior: "instant" }));
      await expect(target).toBeInViewport({ ratio: 1 });
    };
    await place();
    const start = (await target.boundingBox())!;
    const initial = (await stream.boundingBox())!;
    await select();
    await expect(actions).toBeVisible();
    await expect(target).toBeInViewport({ ratio: 1 });
    expect(Math.abs((await target.boundingBox())!.y - start.y)).toBeLessThanOrEqual(1);
    expect((await stream.boundingBox())!.height).toBeGreaterThanOrEqual(initial.height - 1);
    await expect(actions).toHaveAccessibleName(en ? "Build agent" : "构建 Agent");
    if (!planning) await expect(jump).toHaveAccessibleDescription(question);
    const copy = actions.getByRole("button", { name: en ? "Copy" : "复制", exact: true });
    const quote = actions.getByRole("button", { name: en ? "Quote" : "引用", exact: true });
    for (const width of [320, 360, 380, 540, 780, 320]) {
      if (width !== page.viewportSize()!.width) await page.setViewportSize({ width, height: 360 });
      // 改变宽度时顶栏间距会过渡。同一帧内核对返回按钮与复制按钮、正文的边界。
      const gaps = await copy.evaluate(button => {
        const back = document.querySelector(".agent-return button")!.getBoundingClientRect();
        const stream = document.querySelector(".agent-stream")!.getBoundingClientRect();
        return [button.getBoundingClientRect().left - back.right, stream.top - back.bottom];
      });
      expect(Math.min(...gaps)).toBeGreaterThanOrEqual(0);
      await expect(quote).toBeInViewport({ ratio: 1 });
      await expect(actions.locator("button").last()).toBeInViewport({ ratio: 1 });
      expect(await stream.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    }
    await jump.click();
    await expect(actions).toHaveCount(0);
    await expect.poll(() => stream.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThanOrEqual(1);
    if (!planning) {
      await expect(input).toBeFocused();
      await expect(input).toHaveValue(note);
    }
    await place();
    await select();
    await quote.click();
    await expect(page.locator(".agent-quote")).toContainText("release.yml");
    expect(sent).toEqual([]);
  });
}

test("short chat keeps read-only copy and search navigation separate", async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 390 });
  const sent = await openChat(page, { viewer: true, long: true });
  await page.getByRole("button", { name: "展开对话" }).click();
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true,
    value: { writeText: async (text: string) => { document.documentElement.dataset.copied = text; } } }));
  const stream = page.locator(".agent-stream");
  const actions = page.locator(".agent-selection");
  const jump = page.locator(".agent-return button");
  const message = stream.locator(".agent-turn").getByText("release.yml", { exact: true });
  await stream.evaluate(el => { el.scrollTop = 0; });
  await expect(jump).toBeInViewport();
  if (info.project.use.hasTouch) await message.tap();
  else await message.click();
  const copy = actions.getByRole("button", { name: "复制", exact: true });
  await expect(actions.getByRole("button", { name: "引用", exact: true })).toHaveCount(0);
  await copy.click();
  await expect(page.locator("html")).toHaveAttribute("data-copied", first);
  await expect(message).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "查找对话" }).click();
  const query = page.getByRole("combobox");
  await query.fill("macOS");
  await query.press("Enter");
  await actions.getByRole("button", { name: "较早的匹配消息" }).click();
  await expect(actions.getByRole("status")).toHaveText("2 / 2");
  await expect(stream.locator("mark")).toBeInViewport();
  const rect = (await stream.boundingBox())!;
  expect((await jump.boundingBox())!.y).toBeGreaterThanOrEqual(rect.y + rect.height);
  await expect(copy).toBeInViewport({ ratio: 1 });
  await jump.press("Enter");
  await expect(actions).toHaveCount(0);
  await expect.poll(() => stream.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1);
  expect(sent).toEqual([]);
});
