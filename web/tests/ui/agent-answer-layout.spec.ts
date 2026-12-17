/**
 * [INPUT]: 依赖 agent-chat-fixture 提供规划预览、待回答的构建快照与本地提交记录。
 * [OUTPUT]: 验证空补充框收放与回复保存时的进度位置和焦点。核对草稿引用标记、读屏描述、选区及移除引用后的布局。验证短屏补充框的触控范围、四行正文和快速收放后的跟读与回读位置。核对共同条件、平台与架构组合、二选一排版和格式不齐时的原文。验证回读摘要的区别文字、说明、选区恢复与完整提交。检查候选行列、文字边界与焦点。核对普通与展开对话的回答位置、顶栏避让和短屏刷新入口。
 * [POS]: 对话候选的布局回归。agent-choices.spec.ts 负责长答案和输入框的键盘路径。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test, type Locator } from "@playwright/test";
import { openChat, openPreview, run } from "./agent-chat-fixture";

const platforms = ["macOS", "Windows", "Linux", "Android", "iOS", "Web", "FreeBSD", "tvOS"];

for (const en of [false, true]) test(`folding an empty editor keeps progress in the header (${en ? "en" : "zh"})`, async ({ page }, info) => {
  const touch = info.project.use.hasTouch;
  await page.setViewportSize(touch ? { width: 320, height: 420 } : { width: 1120, height: 780 });
  if (en) {
    await page.context().addCookies([{ name: "artifactory-locale", value: "en", url: "http://127.0.0.1" }]);
    await page.addInitScript(() => localStorage.setItem("artifactory-theme", "dark"));
  }
  const { state, events } = await openPreview(page, 1, false, en);
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const label = en ? "Add requirements" : "补充要求";
  const input = page.getByRole("textbox", { name: label });
  const add = page.getByRole("button", { name: label, exact: true });
  const progress = page.locator(".agent-progress");
  await page.evaluate(() => document.fonts.ready);
  const header = (await page.locator(".agent-reading-bar").boundingBox())!;
  const initial = (await progress.boundingBox())!;
  expect(initial.y + initial.height).toBeLessThanOrEqual(header.y + header.height);
  await input.press("Escape");
  await expect(add).toBeFocused();
  expect(await progress.boundingBox()).toEqual(initial);
  await expect(add.getByText(label, { exact: true })).toBeVisible();
  await expect(add).toBeInViewport({ ratio: 1 });
  const button = (await add.boundingBox())!;
  expect(button.y).toBeGreaterThanOrEqual(header.y + header.height);
  expect(button.height).toBeGreaterThanOrEqual(touch ? 44 : 36);
  state.complete = true;
  state.preview = undefined;
  await page.clock.fastForward(1100);
  await expect(page.locator(".agent-preview")).toHaveCount(0);
  expect(await progress.boundingBox()).toEqual(initial);
  expect(await add.boundingBox()).toEqual(button);
  await expect(add).toBeFocused();
  if (touch) await add.tap();
  else await add.press("Enter");
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("");
  expect(await progress.boundingBox()).toEqual(initial);
  await expect(page.locator(".agent-live button[type=submit]")).toBeDisabled();
  expect(events.writes).toEqual([]);
  await page.close();
});

for (const en of [false, true]) test(`folded supplement distinguishes quoted and plain drafts (${en ? "en" : "zh"})`, async ({ page }, info) => {
  const touch = info.project.use.hasTouch;
  await page.setViewportSize(touch ? { width: 320, height: 360 } : { width: 1120, height: 780 });
  if (en) {
    await page.context().addCookies([{ name: "artifactory-locale", value: "en", url: "http://127.0.0.1" }]);
    await page.addInitScript(() => localStorage.setItem("artifactory-theme", "dark"));
  }
  const { events } = await openPreview(page, 1, false, en);
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const text = en ? "I checked the Electron packaging settings." : "我会先检查项目的打包配置。";
  await page.locator(".agent-turn").getByText(text, { exact: true }).click();
  await page.getByRole("button", { name: en ? "Quote" : "引用", exact: true }).click();
  const input = page.getByRole("textbox", { name: en ? "Add requirements" : "补充要求" });
  const resume = page.getByRole("button", { name: en ? "Resume editing" : "继续编辑" });
  const note = en ? "Keep debug symbols." : "请保留调试符号。";
  const answer = note + "\n" + "macOS/arm64/".repeat(10);
  await input.fill(answer);
  await input.press("Shift+ArrowLeft");
  await input.press("Escape");
  await expect(resume).toBeFocused();
  await expect(resume).toBeInViewport({ ratio: 1 });
  await page.evaluate(() => document.fonts.ready);
  const bounds = (await resume.boundingBox())!;
  await page.screenshot({ path: info.outputPath("quoted-draft.png"), scale: "css" });
  await expect(resume).toHaveAccessibleDescription(en ? /Quote.*Draft.*Keep debug symbols/ : /引用.*草稿.*请保留调试符号/);
  const marker = resume.locator(".agent-resume-quote");
  await expect(marker).toBeVisible();
  const icon = (await marker.boundingBox())!;
  const body = (await resume.locator("bdi").boundingBox())!;
  expect(icon.x + icon.width).toBeLessThan(body.x);
  expect(body.width).toBeGreaterThan(120);
  expect(await resume.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  if (touch) await resume.tap();
  else await resume.press("Enter");
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(answer);
  expect(await input.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])).toEqual([answer.length - 1, answer.length]);
  await expect(page.locator(".agent-quote")).toContainText(text);
  await page.getByRole("button", { name: en ? "Remove quote" : "移除引用" }).click();
  await input.press("Escape");
  await expect(resume).toHaveAccessibleDescription(en ? /^Draft Keep debug symbols/ : /^草稿 请保留调试符号/);
  await expect(marker).toHaveCount(0);
  expect(await resume.boundingBox()).toEqual(bounds);
  expect(events.writes).toEqual([]);
  await page.close();
});

test("a short screen keeps four full lines while the supplement expands and folds", async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 360 });
  const { events } = await openPreview(page);
  await page.getByRole("button", { name: "展开对话" }).click();
  await page.locator(".agent-turn").getByText("我会先检查项目的打包配置。").click();
  await page.getByRole("button", { name: "引用", exact: true }).click();
  const field = page.getByRole("textbox", { name: "补充要求" });
  const expand = page.getByRole("button", { name: "展开草稿" });
  const send = page.getByRole("button", { name: "补充并重新规划" });
  const history = page.locator(".agent-stream");
  const lines = ["请保留调试符号。", "构建两个架构的版本。", "请核对安装包签名。", "保留源码映射。"];
  await page.evaluate(() => document.fonts.ready);
  const empty = (await field.boundingBox())!;
  expect(empty.height).toBeGreaterThanOrEqual(56);
  // 从外边缘取点，把上下留白也算入可点击范围。
  for (const y of [empty.y + 4, empty.y + empty.height - 4]) {
    await history.focus();
    if (info.project.use.hasTouch) await page.touchscreen.tap(empty.x + 24, y);
    else await page.mouse.click(empty.x + 24, y);
    await expect(field).toBeFocused();
  }
  await field.fill(lines[0]);
  expect(await field.boundingBox()).toEqual(empty);
  await field.fill(lines.join("\n"));
  const rows = () => field.evaluate((el: HTMLTextAreaElement) => {
    const style = getComputedStyle(el);
    const line = parseFloat(style.lineHeight);
    return {
      visible: (el.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)) / line,
      top: el.scrollTop / line,
    };
  });
  await expect.poll(rows).toEqual({ visible: 4, top: 0 });
  await expect(expand).toHaveCount(0);
  const button = await send.boundingBox();
  const stream = (await history.boundingBox())!;
  expect(stream.height).toBeGreaterThanOrEqual(110);
  await field.press("Enter");
  await expect(expand).toBeInViewport({ ratio: 1 });
  expect(await send.boundingBox()).toEqual(button);
  expect(await history.boundingBox()).toEqual(stream);
  await field.press("Backspace");
  await expect(expand).toHaveCount(0);
  await expect(field).toHaveValue(lines.join("\n"));
  expect(await history.boundingBox()).toEqual(stream);
  const answer = [...lines, "版本号保持不变。", "保存压缩包。"].join("\n");
  await field.fill(answer);
  await field.press("Shift+ArrowLeft");
  await field.press("Escape");
  const resume = page.getByRole("button", { name: "继续编辑" });
  if (info.project.use.hasTouch) await resume.tap();
  else await resume.press("Enter");
  await expect(field).toBeFocused();
  await expect.poll(rows).toEqual({ visible: 4, top: 2 });
  await expect(send).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".agent-quote")).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".agent-replan-hint")).toBeInViewport({ ratio: 1 });
  expect(await field.evaluate((el: HTMLTextAreaElement) => el.value.slice(el.selectionStart, el.selectionEnd))).toBe("。");
  expect(events.writes).toEqual([]);
  await page.close();
});

test("rapidly folding a supplement keeps the latest reply or the history being read", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 360 });
  const { events } = await openPreview(page, 24);
  await page.getByRole("button", { name: "展开对话" }).click();
  await page.locator(".agent-updates summary").first().click();
  const field = page.getByRole("textbox", { name: "补充要求" });
  const history = page.locator(".agent-stream");
  const draft = "版本号保持不变。\n".repeat(8);
  await field.fill(draft);
  await page.evaluate(() => document.fonts.ready);
  for (const reading of [false, true]) {
    await history.press(reading ? "Home" : "End");
    const distance = () => history.evaluate((el, reading) =>
      reading ? el.scrollTop : el.scrollHeight - el.clientHeight - el.scrollTop, reading);
    await expect.poll(distance).toBeLessThan(2);
    await expect(page.locator(".agent-return")).toHaveCount(reading ? 1 : 0);
    // 在同一帧内先测量折叠高度再恢复，复现浏览器合并尺寸通知的情形。
    const sizes = await history.evaluate(async el => {
      const toggle = el.parentElement!.querySelector<HTMLButtonElement>(".agent-live > button[aria-expanded]")!;
      const before = el.clientHeight;
      toggle.click();
      await Promise.resolve();
      const folded = el.clientHeight;
      toggle.click();
      return { before, folded, total: el.scrollHeight };
    });
    expect(sizes.total).toBeGreaterThan(sizes.folded);
    expect(sizes.folded - sizes.before).toBeGreaterThan(32);
    await expect(field).toBeFocused();
    await expect(field).toHaveValue(draft);
    await expect.poll(distance).toBeLessThan(2);
    await expect(page.locator(".agent-return")).toHaveCount(reading ? 1 : 0);
  }
  expect(events.writes).toEqual([]);
  await page.close();
});

for (const en of [false, true]) for (const long of [false, true]) {
  test(`inline answer scrolls only when the receipt needs space (${en ? "en" : "zh"}, ${long ? "long" : "short"})`, async ({ page }, info) => {
    const touch = info.project.use.hasTouch;
    await page.setViewportSize(touch ? { width: 390, height: 780 } : { width: 1250, height: 790 });
    const question = en ? "Which package should I build?" : "这次需要生成哪种安装包？";
    const choices = en ? ["Universal", "Apple silicon", "Intel"] : ["通用版本", "Apple 芯片", "Intel 芯片"];
    const sent = await openChat(page, { dark: en, prompt: { question, choices },
      reply: en ? "Both architectures can share the same signing certificate. A universal build supports both, but has a larger download."
        : "两种架构可以共用签名证书。通用版本兼容两种芯片，安装包会稍大一些。" });
    await page.evaluate(() => document.fonts.ready);
    const pick = page.locator(".agent-choices button").nth(1);
    if (touch) await pick.tap();
    else await pick.press("Enter");
    const input = page.locator("textarea[name=answer]");
    const note = (en ? "Keep the debug symbols." : "请保留调试符号。") + (long ? "\nextra step".repeat(16) : "");
    await input.fill(note);
    const send = page.locator(".agent-current button[type=submit]");
    await expect(send).toBeInViewport({ ratio: 1 });
    const top = () => page.locator(".agent-stream").evaluate(el => el.getBoundingClientRect().top);
    const start = await top();
    if (touch) await send.tap();
    else await input.press("Control+Enter");
    const refresh = page.locator(".agent-receipt button");
    await expect(refresh).toBeInViewport({ ratio: 1 });
    const end = await top();
    if (long) expect(end).toBeLessThan(start);
    else expect(Math.abs(end - start)).toBeLessThanOrEqual(1);
    const clipped = await page.evaluate(() => {
      const edge = document.querySelector(".workspace-topbar")!.getBoundingClientRect().bottom;
      return Array.from(document.querySelectorAll(".build-detail-heading, .build-detail-info, .build-detail-cancel, .build-detail-tabs-wrap > .ui-tabs"))
        .some(row => row.getBoundingClientRect().top < edge - 1 && row.getBoundingClientRect().bottom > edge + 1);
    });
    expect(clipped).toBe(false);
    await refresh.press("Enter");
    await expect(refresh).toHaveAttribute("aria-busy", "false");
    expect(Math.abs(await top() - end)).toBeLessThanOrEqual(1);
    expect(sent).toEqual([{ run_id: run, answer: choices[1] + "\n" + note }]);
    await page.close();
  });
}

for (const en of [false, true]) test(`a short answer stays centered while waiting for a build update (${en ? "en" : "zh"})`, async ({ page }, info) => {
  const width = info.project.use.hasTouch ? 390 : 1100;
  await page.setViewportSize({ width, height: 820 });
  const question = en ? "Which package should I build?" : "这次需要生成哪种安装包？";
  const choices = en ? ["Universal", "Apple silicon", "Intel"] : ["通用版本", "Apple 芯片", "Intel 芯片"];
  const note = en ? "Keep the debug symbols." : "请保留调试符号。";
  const sent = await openChat(page, { dark: en, prompt: { question, choices },
    reply: en ? "Both builds use the same certificate." : "两个版本使用同一份签名证书。" });
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  await page.evaluate(() => document.fonts.ready);
  const first = page.locator(".agent-turn").first();
  const top = () => first.evaluate(el => el.getBoundingClientRect().top);
  const choice = page.locator(".agent-choices button").nth(1);
  if (info.project.use.hasTouch) await choice.tap();
  else await choice.press("Enter");
  const input = page.locator("textarea[name=answer]");
  await input.fill(note);
  await expect(first).toBeInViewport({ ratio: 1 });
  const start = await top();
  if (info.project.use.hasTouch) await page.locator(".agent-current button[type=submit]").tap();
  else await input.press("Control+Enter");
  const receipt = page.locator(".agent-receipt");
  const answer = page.locator(".agent-exchange").last();
  await expect(receipt).toBeInViewport({ ratio: 1 });
  await expect(answer).toContainText(question);
  await expect(answer).toContainText(note);
  expect(Math.abs(await top() - start)).toBeLessThan(24);
  const refresh = receipt.getByRole("button");
  await refresh.press("Enter");
  await expect(refresh).toHaveAttribute("aria-busy", "false");
  expect(Math.abs(await top() - start)).toBeLessThan(24);
  await page.setViewportSize({ width: 320, height: 360 });
  await expect(answer).toBeInViewport({ ratio: 1 });
  await expect(refresh).toBeInViewport({ ratio: 1 });
  expect(sent).toEqual([{ run_id: run, answer: choices[1] + "\n" + note }]);
});

for (const en of [false, true]) for (const long of [false, true]) {
  test(`draft return shows the selected architecture beside the note (${en ? "en" : "zh"}, ${long ? "history" : "search"})`, async ({ page }, info) => {
    const common = en ? "Build the signed installer for the desktop client on macOS for " : "使用项目证书签名并为桌面客户端生成 macOS 安装包，目标架构为 ";
    const choices = ["arm64", "x86_64"].map(value => common + value);
    const question = en ? "What should I package?" : "需要打包哪个版本？";
    const sent = await openChat(page, { dark: en, prompt: { choices, question } });
    await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
    await page.setViewportSize({ width: 390, height: 560 });
    await page.locator(".agent-choices button").last().press("Enter");
    const first = en ? "Keep symbols." : "保留符号表。";
    const note = first + (long ? "\nsymbols.zip".repeat(24) : "");
    const input = page.locator("textarea[name=answer]");
    await input.fill(note);
    await input.press("Shift+ArrowLeft");
    if (long) {
      await expect(page.locator(".agent-draft-open")).toBeVisible();
      await page.locator(".agent-stream").press("Home");
    } else {
      await page.getByRole("button", { name: en ? "Find in chat" : "查找对话" }).click();
      const search = page.getByRole("combobox");
      await search.fill("release.yml");
      await search.press("Enter");
    }
    const back = page.locator(".agent-return-draft");
    await expect(back).toHaveAccessibleDescription(new RegExp(choices[1] + ".*" + first));
    await expect(input).toBeHidden();
    await page.evaluate(() => document.fonts.ready);
    for (const width of [320, 820, 390]) {
      await page.setViewportSize({ width, height: 490 });
      await expect(back).toBeInViewport({ ratio: 1 });
      const visible = await back.locator("bdi").evaluate((row, first) => {
        const [choice, , note] = row.children;
        const tail = choice.querySelector(".agent-choice-difference > :last-child")!;
        const bounds = row.getBoundingClientRect();
        const rect = tail.getBoundingClientRect();
        const label = note.getBoundingClientRect();
        return {
          end: tail.textContent, note: note.textContent?.startsWith(first),
          clipped: tail.scrollWidth > tail.clientWidth + 1 || rect.left < bounds.left - 1 || label.right > bounds.right + 1,
          beside: rect.right < label.left && rect.bottom > label.top && rect.top < label.bottom,
          noteWidth: label.width, noteOverflow: note.scrollWidth - note.clientWidth,
        };
      }, first);
      expect(visible).toMatchObject({ end: "x86_64", note: true, clipped: false, beside: true });
      expect(visible.noteWidth).toBeGreaterThan(60);
      if (!long) expect(visible.noteOverflow).toBeLessThanOrEqual(1);
      expect((await back.boundingBox())!.height).toBeLessThanOrEqual(55);
    }
    if (info.project.use.hasTouch) await back.tap();
    else await back.press("Enter");
    await expect(input).toBeFocused();
    await expect(input).toHaveValue(note);
    expect(await input.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd, el.selectionDirection]))
      .toEqual([note.length - 1, note.length, "backward"]);
    expect(sent).toEqual([]);
    await input.press("Control+Enter");
    await expect.poll(() => sent).toEqual([{ run_id: run, answer: choices[1] + "\n" + note }]);
  });
}

async function layout(buttons: Locator) {
  return buttons.evaluateAll(nodes => {
    const rows = new Map<number, number[]>();
    for (const node of nodes) {
      const box = node.getBoundingClientRect();
      const label = node.querySelector("span")!.getBoundingClientRect();
      const check = node.querySelector("svg")!.getBoundingClientRect();
      if (label.right > (check.width ? check.left - 4 : box.right) + 0.5 || label.left < box.left) {
        throw new Error("候选文字超出按钮或遮住勾号");
      }
      const row = rows.get(box.y) ?? [];
      row.push(Math.round(box.x));
      rows.set(box.y, row);
    }
    return [...rows.values()];
  });
}

for (const en of [false, true]) test(`platform and architecture stay together through a change (${en ? "en" : "zh"})`, async ({ page }, info) => {
  const head = en ? "Desktop client" : "桌面客户端";
  const tail = en ? "Sign and include checksums" : "签名并附带校验文件";
  const values = ["macOS · arm64", "macOS · x64", "Linux · arm64", "Linux · x64"];
  const choices = values.map(item => [head, item, tail].join(" · "));
  const question = en ? "Which installer should I build?" : "这次要生成哪种安装包？";
  const sent = await openChat(page, { dark: en, prompt: { question, choices } });
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  await page.setViewportSize({ width: 320, height: 360 });
  await page.evaluate(() => document.fonts.ready);
  const field = page.locator("textarea[name=answer]");
  const buttons = page.locator(".agent-choices button");
  const context = page.locator(".agent-choice-context");
  await expect(context).toHaveText(head + " · " + tail);
  await expect(context).toBeInViewport({ ratio: 1 });
  await expect(buttons).toHaveText(values);
  for (const [index, button] of (await buttons.all()).entries()) {
    await expect(button).toHaveAccessibleName(choices[index]);
    await expect(button).toHaveAttribute("title", choices[index]);
  }
  await expect.poll(async () => (await layout(buttons)).map(row => row.length)).toEqual([2, 2]);
  if (info.project.use.hasTouch) await buttons.nth(1).tap();
  else await buttons.nth(1).press("Enter");
  const note = en ? "Keep symbols." : "保留调试符号。";
  await field.fill(note);
  await expect(buttons.nth(1)).toHaveAttribute("aria-pressed", "true");
  await expect(buttons.last()).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 320, height: 300 });
  const change = page.locator(".agent-change-choice");
  await expect(change).toHaveAccessibleDescription(choices[1]);
  const visible = () => change.locator("bdi").evaluate(node => {
    const row = node.getBoundingClientRect();
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let text = "";
    while (walker.nextNode()) {
      range.selectNodeContents(walker.currentNode);
      const rect = range.getBoundingClientRect();
      if (rect.top >= row.top - 1 && rect.bottom <= row.bottom + 1 && rect.left >= row.left - 1 && rect.right <= row.right + 1)
        text += walker.currentNode.textContent;
    }
    return text;
  });
  await expect.poll(visible).toContain(values[1]);
  await change.press("Enter");
  await expect(buttons.nth(1)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(buttons.last()).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(change).toHaveAccessibleDescription(choices[3]);
  await expect.poll(visible).toContain(values[3]);
  await page.setViewportSize({ width: 960, height: 720 });
  await expect.poll(async () => (await layout(buttons)).length).toBe(1);
  await expect(buttons.last()).toHaveAttribute("aria-pressed", "true");
  await expect(field).toHaveValue(note);
  expect(sent).toEqual([]);
  await field.press("Control+Enter");
  await expect.poll(() => sent).toEqual([{ run_id: run, answer: choices[3] + "\n" + note }]);
});

test("two choices share a line with their condition when it fits", async ({ page }) => {
  const common = "桌面客户端安装包使用项目证书签名";
  const choices = ["arm64", "x86_64"].map(arch => common + " — " + arch);
  const sent = await openChat(page, { prompt: { question: "选择架构", choices } });
  await page.getByRole("button", { name: "展开对话" }).click();
  const context = page.locator(".agent-choice-context");
  const buttons = page.locator(".agent-choices button");
  await expect(context).toHaveText(common);
  await expect(buttons).toHaveText(["arm64", "x86_64"]);
  await buttons.first().press("ArrowRight");
  for (const width of [820, 320, 820]) {
    await page.setViewportSize({ width, height: 360 });
    await expect(buttons.last()).toBeFocused();
    await expect(context).toBeInViewport({ ratio: 1 });
    await expect(buttons.last()).toBeInViewport({ ratio: 1 });
    const label = (await context.boundingBox())!;
    const start = (await buttons.first().boundingBox())!;
    if (width === 320) expect(label.y + label.height).toBeLessThanOrEqual(start.y);
    else expect(label.x + label.width).toBeLessThan(start.x);
  }
  await buttons.last().press("Enter");
  expect(sent).toEqual([]);
  await page.locator("textarea[name=answer]").press("Control+Enter");
  await expect.poll(() => sent).toEqual([{ run_id: run, answer: choices[1] }]);
});

for (const [reason, choices] of [
  ["different columns", ["桌面端 · macOS", "桌面端 · Linux · ARM"]],
  ["mixed separators", ["桌面端 · macOS | x64", "桌面端 · Linux | arm64"]],
  ["multiline", ["桌面端 · macOS\n签名", "桌面端 · Linux\n签名"]],
  ["ambiguous spacing", ["桌面端 · Linux x64", "桌面端 · Linux  x64"]],
  ["no shared edge", ["macOS · x64 · DMG", "Linux · x64 · DEB"]],
] as const) test(`keep complete choices for ${reason}`, async ({ page }) => {
  await openChat(page, { prompt: { question: "选择目标", choices: [...choices] } });
  await expect(page.locator(".agent-choice-context")).toHaveCount(0);
  const labels = page.locator(".agent-choices button");
  await expect(labels).toHaveCount(choices.length);
  expect(await labels.allTextContents()).toEqual(choices);
});

for (const count of [5, 6, 8]) test(`short choices balance ${count} answers without changing the draft`, async ({ page }, info) => {
  const choices = platforms.slice(0, count);
  const sent = await openChat(page, { prompt: { question: "先构建哪个平台？", choices } });
  await page.getByRole("button", { name: "展开对话" }).click();
  const group = page.locator(".agent-choices");
  const buttons = group.getByRole("button");
  const field = page.locator("textarea[name=answer]");
  await page.setViewportSize({ width: 390, height: 780 });
  await page.evaluate(() => document.fonts.ready);
  const columns = count === 8 ? 4 : 3;
  await expect.poll(async () => (await layout(buttons)).map(row => row.length)).toEqual([columns, count - columns]);
  const rows = await layout(buttons);
  if (count !== 8) expect(rows[1]).toEqual(rows[0].slice(0, rows[1].length));
  await buttons.nth(columns - 1).press("ArrowDown");
  await expect(buttons.last()).toBeFocused();
  if (info.project.use.hasTouch) await buttons.last().tap();
  else await page.keyboard.press("Enter");
  await expect(buttons.last()).toHaveAttribute("aria-pressed", "true");
  expect(await layout(buttons)).toEqual(rows);
  await field.fill("保留日志");
  await buttons.last().focus();
  await page.setViewportSize({ width: 1280, height: 820 });
  await expect.poll(async () => (await layout(buttons)).length).toBe(1);
  await expect(buttons.last()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(buttons.first()).toBeFocused();
  await page.setViewportSize({ width: 320, height: 540 });
  await expect.poll(async () => (await layout(buttons)).map(row => row.length)).toEqual(
    count === 8 ? [3, 3, 2] : [3, count - 3]);
  await expect(buttons.first()).toBeFocused();
  await expect(buttons.last()).toHaveAttribute("aria-pressed", "true");
  expect(await group.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await expect(field).toHaveValue("保留日志");
  expect(sent).toEqual([]);
  await page.locator(".agent-current button[type=submit]").click();
  await expect.poll(() => sent).toEqual([{ run_id: run, answer: choices.at(-1) + "\n保留日志" }]);
  await expect(page.locator('.agent-turn[data-role="user"]').last()).toContainText("保留日志");
});
