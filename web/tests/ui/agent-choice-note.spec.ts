/**
 * [INPUT]: 依赖 agent-chat-fixture 提供的问题、候选答案和提交记录。模拟输入法按键。用 Axe 检查核对弹窗。
 * [OUTPUT]: 核对长草稿差异列、视口变化、返回选区和提交原文。验证候选共同条件、完整读屏名称、五项单行与折叠切换、短屏收放和改选提交。验证选词时保留焦点、选区与草稿。验证四项在单行与两列之间切换时的焦点、引用与提交。核对快捷键提示、换行与明确提交。验证折叠答案保留架构差异与提交原文。核对公共字段随宽度收放。验证勾号留白、鼠标点选后直接输入、触屏焦点、改选、取消、整段替换和精确提交。核对短屏手写时的候选收放、上文与末项可见性、顶栏问题去重、长问答、变宽后的焦点、引文选段与恢复、超限来源和正文选区。
 * [POS]: 过程、计划和对话共用的回答回归。只向本地模拟接口提交。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator } from "@playwright/test";
import { expectReply, openChat, run } from "./agent-chat-fixture";

async function compose(field: Locator, key: "Enter" | "Escape") {
  for (const state of [
    { isComposing: true, keyCode: key === "Enter" ? 13 : 27 },
    { isComposing: false, keyCode: 229 },
  ]) {
    await field.dispatchEvent("keydown", { key, code: key, ...state, bubbles: true, cancelable: true,
      ctrlKey: key === "Enter" && !state.isComposing, metaKey: key === "Enter" && state.isComposing });
  }
}

for (const planning of [false, true]) test(`composition keeps the ${planning ? "supplement" : "answer"} open until an explicit send`, async ({ page }) => {
  const sent = await openChat(page, { planning, dark: planning, reply: "已找到签名配置。" });
  await page.getByRole("button", { name: planning ? "Expand chat" : "展开对话" }).click();
  const collapse = page.getByRole("button", { name: planning ? "Collapse chat" : "收起对话" });
  const input = page.locator("textarea[name=answer]");
  if (!planning) await page.locator(".agent-choices button").first().click();
  await input.fill("保留日志");
  await input.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(2, 4, "backward"));
  await compose(input, "Escape");
  await expect(collapse).toBeVisible();
  await expect(input).toBeFocused();
  await compose(input, "Enter");
  await expect(input).toBeEditable();
  expect(await input.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd, el.selectionDirection])).toEqual([2, 4, "backward"]);
  await input.press("ArrowRight");
  await input.press("Enter");
  await page.keyboard.insertText("生成校验文件");
  const text = "保留日志\n生成校验文件";
  await expect(input).toHaveValue(text);
  expect(sent).toEqual([]);
  await input.press(planning ? "Meta+Enter" : "Control+Enter");
  await expect.poll(() => sent).toEqual([planning ? { run_id: run, message: text } : { run_id: run, answer: "使用默认证书\n" + text }]);
});

for (const en of [false, true]) test(`reply shortcuts use empty space without moving the send button (${en ? "en" : "zh"})`, async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 760 });
  await openChat(page, { planning: en, dark: en, reply: "已找到签名配置。" });
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const input = page.locator("textarea[name=answer]");
  const send = page.locator(".agent-current button[type=submit]");
  const hint = page.locator(".agent-current footer > [role=status]");
  const shown = () => hint.evaluate(node => node.clientWidth > 1);
  const pointer = await page.evaluate(() => matchMedia("(hover: hover) and (pointer: fine)").matches);
  await expect(input).toHaveAccessibleDescription(en ? /Enter for a new line.*Enter to send/ : /Enter 换行.*Enter 发送/);
  await input.focus();
  await page.evaluate(() => document.fonts.ready);
  await expect.poll(shown).toBe(pointer);
  const bounds = await send.boundingBox();
  const field = await input.boundingBox();
  if (pointer) {
    const help = await hint.boundingBox();
    expect(help!.x).toBeGreaterThan(field!.x + 200);
    expect(help!.x + help!.width).toBeLessThan(bounds!.x);
    expect(help!.y + help!.height / 2).toBeCloseTo(bounds!.y + bounds!.height / 2, 0);
  }
  await input.fill("保留日志");
  await expect.poll(shown).toBe(false);
  expect(await send.boundingBox()).toEqual(bounds);
  expect(await input.boundingBox()).toEqual(field);
  await input.clear();
  await expect.poll(shown).toBe(pointer);
  await input.blur();
  await expect.poll(shown).toBe(false);
  await page.setViewportSize({ width: 360, height: 580 });
  await input.focus();
  await expect.poll(shown).toBe(false);
  await expect(send).toBeInViewport({ ratio: 1 });
});

test("composition keeps the expanded draft and regular Escape returns to the reply", async ({ page }) => {
  const sent = await openChat(page, { reply: "需要安装包。" });
  const input = page.locator("textarea[name=answer]");
  const text = "保留日志。\n".repeat(36);
  await input.fill(text);
  await page.getByRole("button", { name: "展开草稿" }).click();
  const editor = page.getByRole("dialog").getByRole("textbox");
  await expect(editor).toBeFocused();
  await compose(editor, "Enter");
  await compose(editor, "Escape");
  await expect(editor).toBeFocused();
  await editor.press("Control+Enter");
  await expect(editor).toHaveValue(text);
  await editor.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(input).toHaveValue(text);
  expect(sent).toEqual([]);
});

for (const en of [false, true]) test(`folded answers keep the distinguishing architecture visible (${en ? "en" : "zh"})`, async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 360 });
  const stem = en ? "Build a signed installer for the desktop client" : "使用项目证书签名并生成桌面客户端安装包";
  const tail = en ? "with a SHA256 checksum" : "附带 SHA256 校验文件";
  const variants = ["arm64", "x86_64", "armv7", "universal"];
  const choices = variants.map((arch, index) => [stem + " · " + arch, ...(index < 2 ? [tail] : [])].join(" · "));
  const question = en ? "Which installer do you need?" : "需要哪种安装包？";
  const sent = await openChat(page, { dark: en, prompt: { choices, question } });
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const input = page.locator("textarea[name=answer]");
  const change = page.locator(".agent-change-choice");
  const items = page.locator(".agent-choices button");
  await expect(page.locator(".agent-choice-context")).toHaveCount(0);
  await expect(items).toHaveText(choices);
  const note = en ? "Keep debug symbols." : "保留调试符号。";
  await input.fill(note);
  const submit = page.locator(".agent-current button[type=submit]");
  const start = await submit.boundingBox();
  for (const index of [0, 1, 2]) {
    if (info.project.use.hasTouch) {
      await change.tap();
      await items.nth(index).tap();
    } else {
      await change.press("Enter");
      await items.nth(index).press("Enter");
    }
    await expectReply(input, choices[index], note);
    await expect(change).toHaveAccessibleDescription(choices[index]);
    const preview = change.locator("bdi");
    await expect(preview).toHaveText(choices[index]);
    await expect(preview).toBeInViewport({ ratio: 1 });
    expect(await preview.evaluate((label, value) => {
      const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const text = walker.currentNode;
        const start = text.textContent!.indexOf(value);
        if (start === -1) continue;
        const range = document.createRange();
        range.setStart(text, start);
        range.setEnd(text, start + value.length);
        const rect = range.getBoundingClientRect();
        const parent = text.parentElement!.getBoundingClientRect();
        const row = label.getBoundingClientRect();
        return rect.width > 0 && rect.left >= Math.max(row.left, parent.left) - 1
          && rect.right <= Math.min(row.right, parent.right) + 1 && rect.top >= row.top - 1 && rect.bottom <= row.bottom + 1;
      }
      return false;
    }, variants[index])).toBe(true);
    expect(await submit.boundingBox()).toEqual(start);
  }
  expect(sent).toEqual([]);
  await submit.click();
  await expect.poll(() => sent).toEqual([{ run_id: run, answer: choices[2] + "\n" + note }]);
});

for (const en of [false, true]) test(`shared conditions leave room for four direct choices (${en ? "en" : "zh"})`, async ({ page }, info) => {
  const variants = ["arm64", "x86_64", "armv7", "universal"];
  const before = en ? "Desktop installer" : "桌面客户端安装包";
  const after = en ? "Keep debug symbols and checksums" : "保留调试符号和校验文件";
  const question = en ? "Which architecture should I build for?" : "需要为哪种架构打包？";
  const choices = variants.map(value => [before, value, after].join(" · "));
  const sent = await openChat(page, { dark: en, prompt: { question, choices } });
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  await page.setViewportSize({ width: 320, height: 380 });
  const items = page.locator(".agent-choices button");
  const common = page.getByText(before + " · " + after, { exact: true });
  const input = page.locator("textarea[name=answer]");
  await expect(common).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".agent-question")).toBeInViewport({ ratio: 1 });
  await expect(input).toBeInViewport({ ratio: 1 });
  await expect(items).toHaveText(variants, { useInnerText: true });
  for (const [i, item] of (await items.all()).entries()) {
    await expect(item).toBeInViewport({ ratio: 1 });
    await expect(item).toHaveAccessibleName(choices[i]);
    await expect(item).toHaveAttribute("title", choices[i]);
  }
  await items.first().press("ArrowDown");
  await expect(items.nth(2)).toBeFocused();
  if (info.project.use.hasTouch) await items.nth(2).tap();
  else await items.nth(2).press("Enter");
  await expect(items.nth(2)).toHaveAttribute("aria-pressed", "true");
  await input.fill("ZIP");
  await page.setViewportSize({ width: 320, height: 300 });
  const change = page.locator(".agent-change-choice");
  await expect(change).toHaveAccessibleDescription(choices[2]);
  await page.setViewportSize({ width: 820, height: 300 });
  await expect(common).toBeInViewport({ ratio: 1 });
  await expect(change).toHaveCount(0);
  await expect(items.nth(2)).toHaveAttribute("aria-pressed", "true");
  await items.nth(1).press("Enter");
  await expect(input).toHaveValue("ZIP");
  expect(sent).toEqual([]);
  await input.press("Control+Enter");
  await expect.poll(() => sent).toEqual([{ run_id: run, answer: choices[1] + "\nZIP" }]);
});

for (const suffix of [true, false]) test(`common condition at one end of the answer (suffix=${suffix})`, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  const formats = ["ZIP", "DMG", "PKG"];
  const shared = "使用项目证书签名";
  const choices = formats.map(format => suffix ? format + " — " + shared : shared + " | " + format);
  const sent = await openChat(page, { prompt: { question: "需要什么格式？", choices } });
  const group = page.locator(".agent-choices");
  await expect(page.getByText(shared, { exact: true })).toBeInViewport({ ratio: 1 });
  await expect(group.getByRole("button")).toHaveText(formats);
  const pick = group.getByRole("button", { name: choices[0], exact: true });
  await pick.click();
  await expect(pick).toHaveAttribute("aria-pressed", "true");
  await pick.click();
  await expect(pick).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".agent-current button[type=submit]")).toBeDisabled();
  expect(sent).toEqual([]);
});

test("folded answers show whole shared fields only when they fit", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 300 });
  // 宽屏能放下五项。再降低可见高度，核对折叠摘要和完整提交。
  const choices = ["arm64", "x86_64", "armv7", "universal", "riscv64"].map(arch => `桌面客户端安装包 · ${arch} · 保留调试符号和校验文件`);
  const sent = await openChat(page, { prompt: { question: "选择目标架构", choices } });
  await page.getByRole("button", { name: "展开对话" }).click();
  const field = page.locator("textarea[name=answer]");
  await field.fill("需要签名。");
  await page.getByRole("button", { name: "查看 5 个选项" }).click();
  await page.locator(".agent-choices button").nth(1).click();
  const change = page.getByRole("button", { name: "改选" });
  await expect(change).toHaveAccessibleDescription(choices[1]);
  const preview = change.locator("bdi");
  for (const width of [320, 820, 320]) {
    if (width === 820) {
      await page.setViewportSize({ width, height: 300 });
      const options = page.locator(".agent-choices button");
      await expect(options.nth(1)).toBeInViewport({ ratio: 1 });
      await expect(options.nth(1)).toHaveAttribute("aria-pressed", "true");
      await expect.poll(() => options.evaluateAll(items => new Set(items.map(item => item.getBoundingClientRect().top)).size)).toBe(1);
    }
    await page.setViewportSize({ width, height: width === 820 ? 210 : 300 });
    await expect(preview).toBeInViewport({ ratio: 1 });
    const visible = await preview.evaluate(label => {
      const row = label.getBoundingClientRect();
      const range = document.createRange();
      const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
      let text = "";
      while (walker.nextNode()) {
        range.selectNodeContents(walker.currentNode);
        const box = range.getBoundingClientRect();
        if (box.bottom > row.top && box.top < row.bottom) text += walker.currentNode.textContent;
      }
      return text;
    });
    expect(visible).toBe(width === 320 ? "x86_64" : choices[1]);
    await expect(field).toHaveValue("需要签名。");
    await expect(field).not.toHaveAttribute("required");
    const picked = page.locator('.agent-choices button[aria-pressed="true"]');
    await expect(picked).toHaveText(["x86_64"]);
    await expect(picked).toHaveAttribute("aria-label", choices[1]);
  }
  expect(sent).toEqual([]);
  await page.locator(".agent-current button[type=submit]").click();
  await expect.poll(() => sent).toEqual([{ run_id: run, answer: choices[1] + "\n需要签名。" }]);
});

for (const en of [false, true]) test(`a choice and a typed note stay separate through submission (${en ? "en" : "zh"})`, async ({ page }, info) => {
  const phone = info.project.name === "mobile";
  if (phone) await page.setViewportSize({ width: 320, height: 580 });
  const choices = en ? ["DMG only", "ZIP only"] : ["只发布 DMG", "只发布 ZIP"];
  const question = en ? "Which package do you need?" : "要发布哪种安装包？";
  const note = en ? "Keep debug symbols." : "保留调试符号。";
  const sent = await openChat(page, { dark: en, prompt: { question, choices } });
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const input = page.locator("textarea[name=answer]");
  const options = page.locator(".agent-choices button");
  const send = page.locator(".agent-current button[type=submit]");
  await expect(send).toBeDisabled();
  if (phone) await options.first().tap();
  else await options.first().press("Enter");
  await expectReply(input, choices[0]);
  await expect(input).toHaveAttribute("placeholder", en ? "Add a note (optional)" : "补充说明（可选）");
  await expect(input).toHaveAccessibleDescription(/DMG/);
  await expect(send).toBeEnabled();
  if (phone) await input.tap();
  await page.keyboard.insertText(note);
  await expectReply(input, choices[0], note);
  await input.press("Shift+ArrowLeft");
  await options.last().press("Enter");
  await expectReply(input, choices[1], note);
  await expect(input).toBeFocused();
  await expect(input).toHaveAccessibleDescription(/ZIP/);
  expect(await input.evaluate((el: HTMLTextAreaElement) =>
    [el.selectionStart, el.selectionEnd, el.selectionDirection])).toEqual([note.length - 1, note.length, "backward"]);
  await input.fill("");
  await expectReply(input, choices[1]);
  await expect(send).toBeEnabled();
  await input.fill(note);
  expect(sent).toEqual([]);
  await input.press("Control+Enter");
  await expect.poll(() => sent).toEqual([{ run_id: run, answer: choices[1] + "\n" + note }]);
  await expect(page.locator('.agent-turn[data-role="user"]').last()).toContainText(note);
});

for (const en of [false, true]) test(`four short choices share a row beside a quoted draft (${en ? "en" : "zh"})`, async ({ page }, info) => {
  const prompt = en ? { question: "How should I package the app?", choices: ["DMG installer", "ZIP archive", "DMG and ZIP", "App only"] }
    : { question: "这次要打包成哪种格式？", choices: ["DMG 安装包", "ZIP 压缩包", "两种都生成", "仅生成应用"] };
  const reply = en ? "DMG includes an installation window." : "DMG 带安装界面，ZIP 里只有应用。";
  const note = en ? "Keep the symbols." : "保留调试符号。";
  const sent = await openChat(page, { dark: en, prompt, reply });
  const buttons = page.locator(".agent-choices button");
  const input = page.locator("textarea[name=answer]");
  const rows = () => buttons.evaluateAll(items => new Set(items.map(item => item.getBoundingClientRect().top)).size);
  await page.setViewportSize({ width: 960, height: 740 });
  await page.evaluate(() => document.fonts.ready);
  await expect.poll(rows).toBe(1);
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const line = page.locator(".agent-turn").getByText(reply, { exact: true });
  await line.click();
  await page.getByRole("button", { name: en ? "Quote" : "引用", exact: true }).click();
  await input.fill(note);
  await page.setViewportSize({ width: 750, height: 360 });
  await expect.poll(rows).toBe(1);
  await expect(line).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".agent-question")).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".agent-quote .record-line")).toHaveText(reply);
  await expect(page.locator(".agent-current button[type=submit]")).toBeInViewport({ ratio: 1 });
  const boxes = () => buttons.evaluateAll(items => items.map(item => {
    const r = item.getBoundingClientRect();
    return [r.x, r.y, r.width, r.height];
  }));
  const before = await boxes();
  expect(before.every(([x, , w, h]) => w >= 44 && h >= 44 && x >= 0 && x + w <= 750)).toBe(true);
  if (info.project.use.hasTouch) await buttons.first().tap();
  else await buttons.first().click();
  await expectReply(input, prompt.choices[0], note);
  expect(await boxes()).toEqual(before);
  await buttons.first().press("ArrowDown");
  await expect(buttons.nth(1)).toBeFocused();
  await page.setViewportSize({ width: 390, height: 690 });
  await expect.poll(rows).toBe(2);
  await expect(buttons.nth(1)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(buttons.last()).toBeFocused();
  await page.setViewportSize({ width: 1024, height: 680 });
  await expect.poll(rows).toBe(1);
  await expect(buttons.last()).toBeFocused();
  await page.keyboard.press("Enter");
  await expectReply(input, prompt.choices[3], note);
  expect(sent).toEqual([]);
  await input.press("Control+Enter");
  const author = en ? "Build agent" : "构建 Agent";
  await expect.poll(() => sent).toEqual([{ run_id: run, answer: "> " + author + "\n> " + reply + "\n\n" + prompt.choices[3] + "\n" + note }]);
});

for (const en of [false, true]) test(`typing with a quote makes room for the explanation (${en ? "en" : "zh"})`, async ({ page }, info) => {
  const question = en ? "How should I package the app?" : "这次要打包成哪种格式？";
  const choices = en ? ["DMG installer", "ZIP archive", "DMG and ZIP", "App only"]
    : ["DMG 安装包", "ZIP 压缩包", "两种都生成", "仅生成应用"];
  const reply = en ? "The project supports both DMG and ZIP. DMG includes the installation window."
    : "项目支持 DMG 和 ZIP。DMG 带安装界面，ZIP 里只有应用。";
  const note = en ? "Keep the arm64 build.\nInclude debug symbols.\nUse the project certificate."
    : "保留 arm64 版本。\n包含调试符号。\n使用项目的默认证书。";
  const full = { width: 360, height: 640 };
  const short = { width: 360, height: 388 };
  await page.setViewportSize(full);
  const sent = await openChat(page, { dark: en, reply, prompt: { question, choices } });
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const input = page.locator("textarea[name=answer]");
  const explanation = page.locator(".agent-turn").getByText(reply);
  const options = page.locator(".agent-choices").getByRole("button");
  const show = page.getByRole("button", { name: en ? "Show 4 options" : "查看 4 个选项" });
  const send = page.locator(".agent-current button[type=submit]");
  await explanation.click();
  await page.getByRole("button", { name: en ? "Quote" : "引用", exact: true }).click();
  await page.setViewportSize(short);
  await expect(options).toHaveCount(4);
  await input.fill(" \n \n ");
  await expect(send).toBeDisabled();
  await expect(options).toHaveCount(4);
  await input.fill(note);
  await expect(show).toHaveAttribute("aria-expanded", "false");
  await expect(show).toHaveAccessibleDescription(question);
  await expect(options).toHaveCount(0);
  await expect(explanation).toBeInViewport({ ratio: 1 });
  await expect(send).toBeInViewport({ ratio: 1 });
  await expect(input).toBeFocused();
  await input.fill("");
  await expect(options).toHaveCount(4);
  await expect(send).toBeDisabled();
  await input.fill(note);
  await page.setViewportSize(full);
  await expect(options.last()).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 360, height: 360 });
  await input.press("Shift+ArrowLeft");
  const selection = () => input.evaluate((el: HTMLTextAreaElement) =>
    [el.selectionStart, el.selectionEnd, el.selectionDirection]);
  const range = [note.length - 1, note.length, "backward"];
  await expect.poll(selection).toEqual(range);
  if (info.project.use.hasTouch) await show.tap();
  else await show.press("Enter");
  await expect(options.first()).toBeFocused();
  const hide = page.getByRole("button", { name: en ? "Hide options" : "收起选项", exact: true });
  await expect(options.last()).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".agent-question p")).toBeInViewport({ ratio: 1 });
  await expect(hide).toBeInViewport({ ratio: 1 });
  const button = (await hide.boundingBox())!;
  expect(button.y + button.height).toBeLessThanOrEqual((await page.locator(".agent-stream").boundingBox())!.y);
  await page.keyboard.press("Escape");
  await expect(show).toBeFocused();
  await show.press("Enter");
  await page.keyboard.press("End");
  await expect(options.last()).toBeFocused();
  await page.keyboard.press("Enter");
  await expectReply(input, choices[3], note);
  await expect(input).toBeFocused();
  await expect.poll(selection).toEqual(range);
  await page.getByRole("button", { name: en ? "Remove selected answer" : "移除所选答案" }).press("Enter");
  await expect(show).toBeInViewport({ ratio: 1 });
  await expect(input).toBeFocused();
  await expect.poll(selection).toEqual(range);
  await show.press("Enter");
  await options.nth(1).press("Enter");
  await expectReply(input, choices[1], note);
  await page.setViewportSize({ width: 360, height: 330 });
  await page.getByRole("button", { name: en ? "Change answer" : "改选" }).press("Enter");
  await expect(options.nth(1)).toBeFocused();
  await expect(page.locator(".agent-choice-question")).toHaveText(question);
  await expect(page.locator(".agent-question p")).not.toBeInViewport();
  await expect(options.first()).toBeInViewport({ ratio: 1 });
  await expect(options.last()).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");
  await expectReply(input, choices[1], note);
  expect(sent).toEqual([]);
  await input.press("Control+Enter");
  const author = en ? "Build agent" : "构建 Agent";
  await expect.poll(() => sent).toEqual([{ run_id: run, answer: "> " + author + "\n> " + reply + "\n\n" + choices[1] + "\n" + note }]);
});

test("removing a choice keeps a note beginning with the same words", async ({ page }) => {
  const sent = await openChat(page);
  const input = page.locator("textarea[name=answer]");
  const choice = page.getByRole("button", { name: "使用默认证书" });
  const text = "使用默认证书\n仅限内部测试。";
  await choice.press("Enter");
  await input.fill(text);
  await expectReply(input, "使用默认证书", text);
  await choice.press("Space");
  await expect(choice).toHaveAttribute("aria-pressed", "false");
  await expect(input).toHaveValue(text);
  await expect(input).toHaveAttribute("required");
  await input.press("Control+Enter");
  await expect.poll(() => sent).toEqual([{ run_id: run, answer: text }]);
});

for (const en of [false, true]) test(`shorten and restore a draft quote when a choice exceeds the limit (${en ? "en" : "zh"})`, async ({ page }, info) => {
  const phone = info.project.name === "mobile";
  if (phone) await page.setViewportSize({ width: 320, height: 580 });
  const choice = en ? "Publish DMG and ZIP archives with checksums" : "发布 DMG 和 ZIP，并附带校验文件";
  const question = en ? "Which files?" : "发布哪些文件？";
  const part = "macOS\n`release.yml`";
  const reply = part + "\n" + "x".repeat(7965 - part.length - 1);
  const sent = await openChat(page, { dark: en, reply, prompt: { question, choices: [choice, "ZIP"] } });
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  await page.locator(".agent-turn").filter({ hasText: "release.yml" }).last().locator("p").first().click();
  await page.getByRole("button", { name: en ? "Quote" : "引用", exact: true }).click();
  const input = page.locator("textarea[name=answer]");
  const send = page.locator(".agent-current button[type=submit]");
  const review = page.locator(".agent-quote-preview button");
  await page.locator(".agent-choices button").first().press("Enter");
  await expectReply(input, choice);
  await expect(input).toHaveAccessibleDescription(en ? /Trim the quote/ : /打开引用保留选段/);
  await expect(page.locator(".agent-draft-open, .agent-limit-action")).toHaveCount(0);
  await expect(send).toBeDisabled();
  await input.press("Control+Enter");
  const note = "Keep symbols.\n".repeat(25);
  await input.fill(note);
  await input.press("Shift+ArrowLeft");
  await page.locator(".agent-draft-open").click();
  const draft = page.getByRole("dialog", { name: en ? "Edit draft" : "编辑草稿" });
  await expect(draft.locator(".agent-limit-action")).toHaveCount(0);
  await expect(draft.locator(".agent-limit-help")).toBeVisible();
  await draft.locator(".agent-draft-review").click();
  const dialog = page.getByRole("dialog", { name: en ? "Review quote" : "查看引用" });
  const text = dialog.locator(".agent-review-text");
  const trim = dialog.getByRole("button", { name: en ? "Use selection" : "保留选段" });
  const keep = async () => {
    await expect(text).toHaveText(reply);
    await expect(dialog).toHaveCSS("opacity", "1");
    await text.evaluate((node, end) => {
      const content = node.firstChild!;
      window.getSelection()!.setBaseAndExtent(content, end, content, 0);
    }, part.length);
    await expect(trim).toBeInViewport({ ratio: 1 });
    if (phone) await trim.tap();
    else await trim.click();
    await expect(dialog).toHaveCount(0);
  };
  await keep();
  await expect(draft.locator(".agent-draft-review")).toBeFocused();
  await expect(draft.getByRole("textbox")).toHaveValue(note);
  await expect(draft.locator(".agent-limit-help")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(input).toBeFocused();
  expect(await input.evaluate((el: HTMLTextAreaElement) =>
    [el.selectionStart, el.selectionEnd, el.selectionDirection])).toEqual([note.length - 1, note.length, "backward"]);
  await expect(send).toBeEnabled();
  await review.click();
  await expect(text).toHaveText(part);
  await dialog.getByRole("button", { name: en ? "Restore quote" : "恢复引用" }).click();
  await expect(review).toBeFocused();
  await expect(send).toBeDisabled();
  await review.click();
  await keep();
  await expectReply(input, choice, note);
  expect(sent).toEqual([]);
  await input.press("Control+Enter");
  const author = en ? "Build agent" : "构建 Agent";
  await expect.poll(() => sent).toEqual([{ run_id: run, answer: "> " + author + "\n> macOS\n> `release.yml`\n\n" + choice + "\n" + note }]);
});

test("changing a choice can leave exactly enough space for the quote without a note", async ({ page }) => {
  const start = "> 构建 Agent\n> ";
  const end = "\n\nZIP";
  const reply = "x".repeat(8000 - new TextEncoder().encode(start + end).length);
  const sent = await openChat(page, { reply, prompt: { question: "发布哪些文件？", choices: ["DMG 和 ZIP", "ZIP"] } });
  await page.getByRole("button", { name: "展开对话" }).click();
  await page.locator(".agent-turn").filter({ hasText: reply }).locator("p").click();
  await page.getByRole("button", { name: "引用", exact: true }).click();
  const input = page.locator("textarea[name=answer]");
  const options = page.locator(".agent-choices button");
  await options.first().press("Enter");
  await input.fill("保留日志");
  const select = page.getByRole("button", { name: "选中超出部分" });
  await expect(select).toHaveCount(0);
  await options.last().press("Enter");
  await expectReply(input, "ZIP", "保留日志");
  await select.press("Enter");
  await expect(input).toBeFocused();
  await input.press("Backspace");
  await expectReply(input, "ZIP");
  await expect(select).toHaveCount(0);
  await input.press("Control+Enter");
  await expect.poll(() => sent).toEqual([{ run_id: run, answer: start + reply + end }]);
});

for (const planning of [false, true]) test(`select excess inline without splitting emoji (planning=${planning})`, async ({ page }, info) => {
  const phone = info.project.name === "mobile";
  const sent = await openChat(page, { planning, dark: planning });
  await page.getByRole("button", { name: planning ? "Expand chat" : "展开对话" }).click();
  if (phone) await page.setViewportSize({ width: 320, height: 360 });
  const input = page.locator("textarea[name=answer]");
  const choice = "暂不签名";
  if (!planning) await page.getByRole("button", { name: choice }).press("Enter");
  const prefix = planning ? "" : choice + "\n";
  const kept = "x".repeat(7996 - new TextEncoder().encode(prefix).length);
  const tail = "👩‍💻中文";
  await input.fill(kept + tail);
  const footer = page.locator(".agent-reply footer");
  const select = footer.getByRole("button", { name: planning ? "Select excess text" : "选中超出部分" });
  await expect(footer).toBeInViewport({ ratio: 1 });
  await expect(footer.locator("button[type=submit]")).toBeDisabled();
  expect(await footer.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  if (phone) {
    expect(await footer.getByRole("status").evaluate(el => el.clientHeight)).toBeLessThanOrEqual(36);
    expect(await select.innerText()).toBe(planning ? "Select" : "选中");
  }
  if (phone) await select.tap();
  else await select.press("Enter");
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(kept + tail);
  expect(await input.evaluate((el: HTMLTextAreaElement) => el.value.slice(el.selectionStart, el.selectionEnd))).toBe(tail);
  await expect.poll(() => input.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1);
  expect(sent).toEqual([]);
  await page.keyboard.insertText("abcd");
  await expect(select).toHaveCount(0);
  await input.press("Control+Enter");
  const message = prefix + kept + "abcd";
  await expect.poll(() => sent).toEqual([planning ? { run_id: run, message } : { run_id: run, answer: message }]);
});

test("long note counts the selected answer once and selects the excess in the note", async ({ page }) => {
  const sent = await openChat(page);
  await page.getByRole("button", { name: "展开对话" }).click();
  const choice = "暂不签名";
  await page.getByRole("button", { name: choice }).press("Enter");
  const input = page.locator("textarea[name=answer]");
  const kept = "x".repeat(8000 - new TextEncoder().encode(choice + "\n").length);
  await input.fill(kept + "多");
  await expectReply(input, choice, kept + "多");
  await expect(page.locator(".agent-current button[type=submit]")).toBeDisabled();
  await page.getByRole("button", { name: "展开草稿" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("已选 " + choice);
  await expect(dialog.getByRole("button", { name: "核对问答" })).toHaveCount(0);
  await expect(dialog).toContainText("8,003 / 8,000");
  await dialog.getByRole("button", { name: "选中超出部分" }).click();
  const editor = dialog.locator("textarea");
  expect(await editor.evaluate((node: HTMLTextAreaElement) => node.value.slice(node.selectionStart, node.selectionEnd))).toEqual("多");
  await editor.press("Backspace");
  await expect(dialog).toContainText("8,000 / 8,000");
  await page.keyboard.press("Escape");
  await expectReply(input, choice, kept);
  expect(sent).toEqual([]);
  await input.press("Control+Enter");
  await expect.poll(() => sent).toEqual([{ run_id: run, answer: choice + "\n" + kept }]);
});

for (const en of [false, true]) test(`editing and reading keep the selected architecture visible (${en ? "en" : "zh"})`, async ({ page }) => {
  const before = en ? "Signed desktop installer for macOS" : "使用项目证书签名并生成桌面客户端安装包";
  const after = en ? "Include checksums" : "保留校验文件";
  const choices = ["arm64", "x86_64", "armv7", "universal"].map(v => [before, v, after].join(" · "));
  const question = en ? "Which architecture should I use?" : "需要为哪种架构打包？";
  const sent = await openChat(page, { dark: en, prompt: { question, choices } });
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  await page.locator(".agent-choices button").nth(1).press("Enter");
  const field = page.locator("textarea[name=answer]");
  const note = (en ? "ZIP required." : "另附 ZIP。") + "\n" + "desktop.yml\n".repeat(20) + "end";
  await field.fill(note);
  await field.press("Shift+ArrowLeft");
  await page.locator(".agent-draft-open").click();
  const editor = page.locator(".agent-draft-editor");
  const review = page.getByRole("button", { name: en ? "Review answer" : "核对问答" });
  await page.setViewportSize({ width: 320, height: 400 });
  await expect(page.locator(".agent-draft-choice:visible")).toHaveText(en ? "Selected x86_64" : "已选 x86_64");
  await expect(review).toHaveAccessibleDescription(new RegExp(choices[1]));
  await review.press("Enter");
  await expect(page.locator(".agent-reviewed-choice bdi")).toHaveText(choices[1]);
  await page.keyboard.press("Escape");
  await expect(review).toBeFocused();
  await page.setViewportSize({ width: 980, height: 720 });
  await expect(review).toHaveCount(0);
  await expect(page.locator(".agent-draft-choice:visible")).toContainText(choices[1]);
  for (const [width, height] of [[390, 650], [430, 460], [320, 400]]) {
    await page.setViewportSize({ width, height });
    await expect(editor).toBeVisible();
    await expect(page.locator(".agent-return-draft")).toHaveCount(0);
  }
  await page.keyboard.press("Escape");
  await expect(field).toBeFocused();
  await page.getByRole("button", { name: en ? "Find in chat" : "查找对话" }).click();
  await page.getByRole("combobox").fill("release.yml");
  await page.getByRole("combobox").press("Enter");
  const back = page.locator(".agent-return-draft");
  await expect(back.locator("bdi")).toHaveText(/^x86_64 · .*ZIP/);
  await expect(back).toHaveAccessibleDescription(new RegExp(choices[1]));
  await back.press("Enter");
  await expect(field).toBeFocused();
  await expect(field).toHaveValue(note);
  expect(await field.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd, el.selectionDirection]))
    .toEqual([note.length - 1, note.length, "backward"]);
  expect(sent).toEqual([]);
  await field.press("Control+Enter");
  await expect.poll(() => sent).toEqual([{ run_id: run, answer: choices[1] + "\n" + note }]);
});

for (const en of [false, true]) test(`review a clipped answer without leaving a note (${en ? "en" : "zh"})`, async ({ page }, info) => {
  const phone = info.project.name === "mobile";
  const choice = en ? "Build a signed DMG for Apple silicon and Intel, then save the symbols separately."
    : "生成通用 DMG，兼容 Apple 芯片和 Intel 芯片。签名后单独归档调试符号。";
  const question = en ? "Which **macOS** package?" : "**macOS** 需要哪种安装包？";
  const sent = await openChat(page, { dark: en, prompt: { question, choices: [choice, "ZIP"] } });
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  await page.locator(".agent-choices button").first().press("Enter");
  const note = "desktop-arm64.dmg\n".repeat(24) + "checksum";
  const input = page.locator("textarea[name=answer]");
  await input.fill(note);
  await input.press("Shift+ArrowLeft");
  await page.setViewportSize({ width: 320, height: 400 });
  await page.getByRole("button", { name: en ? "Expand draft" : "展开草稿" }).click();
  const draft = page.getByRole("dialog", { name: en ? "Edit draft" : "编辑草稿" });
  const editor = draft.getByRole("textbox");
  const label = en ? "Review answer" : "核对问答";
  const show = draft.getByRole("button", { name: label });
  await expect(editor).toBeFocused();
  await expect(editor).toHaveAccessibleDescription(/macOS.*Intel/);
  await expect(show).toHaveAccessibleDescription(/macOS.*Intel/);
  expect((await show.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await expect(draft.locator(".agent-draft-choice")).toBeInViewport({ ratio: 1 });
  const left = await draft.locator(".agent-draft-question .record-line").first().evaluate(el => el.scrollWidth - el.clientWidth);
  expect(left).toBeLessThanOrEqual(1);
  const review = page.getByRole("dialog", { name: label });
  if (phone) await show.tap({ position: { x: 24, y: 32 } });
  else await show.press("Enter");
  await expect(review.locator("strong")).toHaveText("macOS");
  await expect(review.locator("bdi")).toHaveText(choice);
  await expect(review.locator("bdi")).toBeInViewport({ ratio: 1 });
  await expect(review).toHaveCSS("opacity", "1");
  const audit = await new AxeBuilder({ page }).include('[role="dialog"]:not([aria-hidden])')
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(audit.violations.map(item => item.id)).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(show).toBeFocused();
  await show.press("Enter");
  await expect(review).toBeVisible();
  await page.setViewportSize({ width: 1024, height: 720 });
  await expect(page.locator(".agent-draft-question button")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue(note);
  expect(await editor.evaluate((el: HTMLTextAreaElement) =>
    [el.selectionStart, el.selectionEnd, el.selectionDirection])).toEqual([note.length - 1, note.length, "backward"]);
  await page.keyboard.press("Escape");
  await expect(input).toBeFocused();
  await expectReply(input, choice, note);
  expect(sent).toEqual([]);
  await input.press("Control+Enter");
  await expect.poll(() => sent).toEqual([{ run_id: run, answer: choice + "\n" + note }]);
});

test("reviewing a long question and answer scrolls independently of the note", async ({ page }) => {
  const question = "需要支持哪些设备？\n" + "请核对安装包支持的系统版本。".repeat(10);
  const choice = "同时提供 Intel 和 Apple 芯片版本。" + "macOS-arm64-".repeat(40) + "archive.zip";
  const sent = await openChat(page, { prompt: { question, choices: [choice, "只提供 ZIP"] } });
  await page.setViewportSize({ width: 1280, height: 960 });
  await page.getByRole("button", { name: "展开对话" }).click();
  await page.locator(".agent-choices button").first().press("Enter");
  const input = page.locator("textarea[name=answer]");
  const note = "保留编译日志。\n".repeat(48);
  await input.fill(note);
  await page.getByRole("button", { name: "展开草稿" }).click();
  await page.setViewportSize({ width: 320, height: 380 });
  const draft = page.getByRole("dialog", { name: "编辑草稿" });
  const show = draft.getByRole("button", { name: "核对问答" });
  const editor = draft.locator("textarea");
  await expect(show).toBeInViewport({ ratio: 1 });
  await expect(editor).toBeFocused();
  await editor.evaluate(node => { node.scrollTop = 180; });
  const at = await editor.evaluate(node => node.scrollTop);
  await show.press("Enter");
  const review = page.getByRole("dialog", { name: "核对问答" });
  await expect(review.locator("bdi")).toHaveText(choice);
  const pane = review.locator("[data-modal-scroll]");
  const labels = pane.locator(".agent-review-label");
  await expect(labels.first()).toBeInViewport({ ratio: 1 });
  expect(await pane.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await pane.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await expect(labels.first()).not.toBeInViewport();
  await expect(review.getByRole("heading")).toBeInViewport({ ratio: 1 });
  expect(await pane.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight)).toBeLessThanOrEqual(1);
  await page.keyboard.press("Escape");
  await expect(show).toBeFocused();
  expect(await editor.evaluate(node => node.scrollTop)).toBe(at);
  await expect(editor).toHaveValue(note);
  expect(sent).toEqual([]);
});

for (const en of [false, true]) test(`pointer choices leave room for the check and continue the note (${en ? "en" : "zh"})`, async ({ page }, info) => {
  const touch = !!info.project.use.hasTouch;
  await page.setViewportSize({ width: 320, height: 590 });
  const prompt = en ? { question: "Which installer should we publish?", choices: ["Signed DMG", "ZIP archive", "Both"] }
    : { question: "这次要发布哪种安装包？", choices: ["签名 DMG", "ZIP 压缩包", "两种都要"] };
  const sent = await openChat(page, { dark: en, prompt });
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const options = page.locator(".agent-choices button");
  const field = page.locator("textarea[name=answer]");
  const pick = async (index: number) => {
    if (touch) await options.nth(index).tap();
    else await options.nth(index).click();
    if (touch) await expect(field).not.toBeFocused();
    else await expect(field).toBeFocused();
  };
  const boxes = () => options.evaluateAll(nodes => nodes.map(node => {
    const box = node.getBoundingClientRect();
    return [box.x, box.y, box.width, box.height];
  }));
  await page.evaluate(() => document.fonts.ready);
  for (const width of [320, 360, 960]) {
    await page.setViewportSize({ width, height: 590 });
    const before = await boxes();
    expect(new Set(before.map(box => box[1])).size).toBe(1);
    for (const index of [0, 1, 2]) {
      await pick(index);
      await expectReply(field, prompt.choices[index]);
      const gap = await options.nth(index).evaluate(button =>
        button.querySelector("svg")!.getBoundingClientRect().left - button.querySelector("span")!.getBoundingClientRect().right);
      expect(gap).toBeGreaterThanOrEqual(4);
      expect(await boxes()).toEqual(before);
    }
    await pick(2);
    await expect(field).toHaveAttribute("required");
  }
  await pick(0);
  if (touch) await field.tap();
  await page.keyboard.type("armv6");
  await field.press("Shift+ArrowLeft");
  await pick(1);
  await expectReply(field, prompt.choices[1], "armv6");
  if (touch) await field.focus();
  await page.keyboard.type("7");
  await expect(field).toHaveValue("armv7");
  expect(sent).toEqual([]);
  await field.press("Control+Enter");
  await expect.poll(() => sent).toEqual([{ run_id: run, answer: prompt.choices[1] + "\narmv7" }]);
});
