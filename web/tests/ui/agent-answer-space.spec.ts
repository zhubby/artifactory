/**
 * [INPUT]: 依赖 agent-chat-fixture 的长选项、规划预览、手写草稿和提交记录。
 * [OUTPUT]: 验证补充键与正文同行、重新规划提示和短屏可读高度。检查短屏选项顶栏、首末项可见性、候选换行对齐、跨行导航、选中后的列表收放、单次 Tab 导航和说明可见性。移除选项保留手写选区。核对中英界面、只读、展开长记录后的回读与提交正文。
 * [POS]: 分开核对所选答案和手写说明。普通和展开对话共用的短屏回答回归。核对回读后候选、手写和引文的焦点。验证长草稿内核对问题和引用后保留选区。检查收放和保存回复时的进度位置。验证顶栏恢复编号时收起键与查找入口的间距。只访问本地夹具。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { expectReply, last, openChat, openPreview, run } from "./agent-chat-fixture";

for (const en of [false, true]) test(`review a question and quote inside a long draft (${en ? "en" : "zh"})`, async ({ page }, info) => {
  const mobile = info.project.name === "mobile";
  if (mobile) await page.setViewportSize({ width: 320, height: 420 });
  const source = en ? "The macOS package already includes its checksum." : "macOS 安装包已附带校验文件。";
  const question = en ? "Which architectures should **macOS** include?" : "**macOS** 要支持哪些芯片？";
  const tail = en ? "Should I keep the debug symbols?" : "还需要保留调试符号吗？";
  const detail = en ? "I can build separate installers for Apple silicon and Intel or ship one universal installer. Separate installers are smaller."
    : "可以按 Apple 芯片和 Intel 芯片分别生成安装包，也可以提供通用安装包。分开打包能减小单次下载的文件大小。";
  const prompt = { question: [question, detail, tail].join("\n"), choices: [] };
  const sent = await openChat(page, { prompt, dark: en, reply: source });
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  await page.locator(".agent-transcript").getByText(source, { exact: true }).click();
  await page.getByRole("button", { name: en ? "Quote" : "引用", exact: true }).click();
  const input = page.locator("textarea[name=answer]");
  const draft = Array.from({ length: 18 }, (_, i) => "desktop-arm64-" + (i + 1) + ".dmg").join("\n");
  await input.fill(draft);
  await input.press("Shift+ArrowLeft");
  await page.getByRole("button", { name: en ? "Expand draft" : "展开草稿" }).click();
  const dialog = page.getByRole("dialog", { name: en ? "Edit draft" : "编辑草稿" });
  const editor = dialog.getByRole("textbox");
  await expect(editor).toBeFocused();
  await expect(dialog).toHaveCSS("opacity", "1");
  const shot = (step: string) => page.screenshot({ path: info.outputPath("agent-context-" + step + (en ? "-dark" : "") + ".png"), scale: "css" });
  await shot("draft");
  const current = en ? "Current question" : "当前问题";
  const quote = en ? "Review quote" : "查看引用";
  await expect(dialog.locator("strong").filter({ hasText: "macOS" })).toBeInViewport();
  await expect(editor).toHaveAccessibleDescription(new RegExp(tail.slice(0, -1)));
  const header = dialog.getByRole("button", { name: new RegExp(quote) });
  const currentButton = dialog.getByRole("button", { name: current });
  const top = await currentButton.evaluate(node => node.getBoundingClientRect().top);
  expect(await header.evaluate(node => node.getBoundingClientRect().bottom)).toBeLessThanOrEqual(top);
  expect(await dialog.locator(".modal-close").evaluate(node => node.getBoundingClientRect().bottom)).toBeLessThanOrEqual(top);
  for (const [label, text] of [[current, tail], [quote, source]]) {
    const trigger = dialog.getByRole("button", { name: new RegExp(label) });
    await expect(trigger).toBeInViewport({ ratio: 1 });
    if (mobile) {
      const box = await trigger.boundingBox();
      expect(Math.min(box!.height, box!.width)).toBeGreaterThanOrEqual(44);
      await trigger.tap();
    } else await trigger.press("Enter");
    const review = page.getByRole("dialog", { name: label });
    await expect(review).toContainText(text);
    await expect(review).toHaveCSS("opacity", "1");
    await expect(page.locator(".modal-panel-wide").filter({ has: page.locator(".agent-draft-editor") })).toHaveCSS("opacity", "0");
    await shot(label === current ? "question" : "quote");
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
    await expect(editor).toHaveValue(draft);
    expect(await editor.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])).toEqual([draft.length - 1, draft.length]);
  }
  const audit = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(audit.violations.map(v => v.id)).toEqual([]);
  await dialog.getByRole("button", { name: en ? "Done" : "完成编辑" }).click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(draft);
  await expect(page.locator(".agent-quote")).toContainText(source);
  expect(sent).toEqual([]);
});

test("draft keeps focus if a wider screen fits the whole question during review", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 360 });
  const question = "需要为 Apple 芯片和 Intel 芯片分别提供签名后的 macOS 安装包吗？";
  const sent = await openChat(page, { prompt: { question, choices: [] } });
  const input = page.locator("textarea[name=answer]");
  const text = "desktop-arm64.dmg\n".repeat(20);
  await input.fill(text);
  await page.getByRole("button", { name: "展开草稿" }).click();
  const dialog = page.getByRole("dialog", { name: "编辑草稿" });
  const show = dialog.getByRole("button", { name: "当前问题" });
  await show.press("Enter");
  await expect(page.getByRole("dialog", { name: "当前问题" })).toContainText(question);
  await page.setViewportSize({ width: 900, height: 650 });
  await expect(page.locator(".agent-draft-question button")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog.getByRole("textbox")).toBeFocused();
  await expect(dialog.getByText(question)).toBeInViewport({ ratio: 1 });
  await expect(show).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: /查看引用/ })).toHaveCount(0);
  await page.setViewportSize({ width: 320, height: 360 });
  await expect(show).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByRole("button", { name: "完成编辑" })).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");
  await expect(input).toHaveValue(text);
  expect(sent).toEqual([]);
});

test("expanded supplement previews the quote without a question and preserves raw text", async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 400 });
  const source = "项目使用 **Electron**，请核对 `release.yml`。\n" + "保留签名记录。\n".repeat(24) + "核对校验文件。";
  const sent = await openChat(page, { planning: true, reply: source });
  await page.locator(".agent-transcript").getByText("核对校验文件。", { exact: false }).last().click();
  await page.getByRole("button", { name: "引用", exact: true }).click();
  const field = page.locator("textarea[name=answer]");
  const note = "保留调试符号。\n".repeat(20);
  await field.fill(note);
  await page.getByRole("button", { name: "展开草稿" }).click();
  const dialog = page.getByRole("dialog", { name: "编辑草稿" });
  await expect(dialog.getByRole("button", { name: "当前问题" })).toHaveCount(0);
  const quote = dialog.getByRole("button", { name: /查看引用/ });
  await expect(quote).toContainText("项目使用 Electron");
  await quote.press("Enter");
  const review = page.getByRole("dialog", { name: "查看引用" });
  await expect(review).toContainText(source);
  await review.locator("[tabindex='0']").press("End");
  await expect.poll(() => review.locator("[data-modal-scroll]").evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1);
  await page.keyboard.press("Escape");
  await expect(quote).toBeFocused();
  await dialog.getByRole("textbox").press("Control+Enter");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(field).toHaveValue(note);
  expect(sent).toEqual([]);
  await field.press("Control+Enter");
  await expect.poll(() => sent).toEqual([{ run_id: run, message: "> 构建 Agent\n> " + source.replaceAll("\n", "\n> ") + "\n\n" + note }]);
});

for (const en of [false, true]) for (const expanded of [false, true]) {
  test(`the replanning notice leaves the input and action together (${expanded ? "expanded" : "inline"}, ${en ? "en" : "zh"})`, async ({ page }, info) => {
    if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: expanded ? 360 : 620 });
    if (en) {
      await page.context().addCookies([{ name: "artifactory-locale", value: "en", url: "http://127.0.0.1" }]);
      await page.addInitScript(() => localStorage.setItem("artifactory-theme", "dark"));
    }
    const { state, events } = await openPreview(page, 1, false, en);
    state.preview = { text: en ? "Signing settings found. I’ll check the installer." : "已找到签名配置。我会继续核对安装包。", revision: 3 };
    await page.clock.fastForward(1100);
    if (expanded) await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
    const live = page.locator(".agent-live");
    const input = live.getByRole("textbox");
    const send = live.getByRole("button", { name: en ? "Send and replan" : "补充并重新规划" });
    const hint = live.locator(".agent-replan-hint");
    const note = en ? "Keep debug symbols" : "保留调试符号";
    const shot = (name: string) => page.screenshot({
      path: info.outputPath("agent-replan-" + name + (expanded ? "" : "-inline") + (en ? "-dark" : "") + ".png"), scale: "css",
    });
    const frame = () => live.evaluate(node => {
      const rect = (selector: string) => node.querySelector(selector)!.getBoundingClientRect();
      const text = rect("textarea");
      const button = rect("button[type=submit]");
      const hint = rect(".agent-replan-hint");
      return {
        inputHeight: text.height, inputWidth: text.width, sendHeight: button.height,
        centerDelta: Math.abs(text.y + text.height / 2 - button.y - button.height / 2),
        hintHeight: hint.height, height: rect(".agent-reply").height,
        overlap: text.right - button.left, hintGap: hint.top - Math.max(text.bottom, button.bottom),
      };
    });
    await page.evaluate(() => document.fonts.ready);
    await expect(send).toBeDisabled();
    await expect(hint).toBeInViewport({ ratio: 1 });
    const empty = await frame();
    await shot("idle");
    await input.fill(note);
    await expect(send).toBeEnabled();
    await shot("typing");
    expect(await frame()).toEqual(empty);
    expect(empty.centerDelta).toBeLessThanOrEqual(1);
    expect(empty.overlap).toBeLessThanOrEqual(0);
    expect(empty.hintGap).toBeGreaterThanOrEqual(4);
    expect(empty.hintHeight).toBeLessThanOrEqual(21);
    expect(empty.height).toBeLessThanOrEqual(84);
    expect(empty.sendHeight).toBeGreaterThanOrEqual(info.project.name === "mobile" ? 44 : 36);
    expect(empty.inputWidth).toBeGreaterThanOrEqual(180);
    expect(await hint.innerText()).toMatch(en ? /ends this run.*calls the model again/ : /结束本轮规划.*再次调用模型/);
    await expect(send).toHaveAccessibleDescription(en ? /calls the model again/ : /再次调用模型/);
    await expect(input).toHaveAccessibleDescription(en ? /Source and targets/ : /源码和目标/);
    await expect(send).toBeInViewport({ ratio: 1 });
    if (expanded && info.project.name === "mobile") {
      const history = page.locator(".agent-stream");
      const toggle = live.locator(":scope > button[aria-expanded]");
      const inToolbar = () => live.evaluate(node => {
        const bar = document.querySelector(".agent-reading-bar")!.getBoundingClientRect();
        const actions = document.querySelector(".agent-reading-actions")!.getBoundingClientRect();
        const progress = node.querySelector(".agent-progress")!.getBoundingClientRect();
        const toggle = node.querySelector(":scope > button[aria-expanded]")!.getBoundingClientRect();
        return progress.top >= bar.top && progress.bottom <= bar.bottom && progress.left >= bar.left &&
          progress.right <= toggle.left && toggle.right <= actions.left && toggle.top >= bar.top &&
          toggle.bottom <= bar.bottom && Math.min(toggle.width, toggle.height) >= 44;
      });
      const space = () => history.evaluate(node => node.clientHeight);
      const visible = await space();
      expect(visible).toBeGreaterThanOrEqual(205);
      await expect.poll(inToolbar).toBe(true);
      await expect(live.locator(".agent-progress-detail")).toBeInViewport({ ratio: 1 });
      await input.press("Shift+ArrowLeft");
      await page.setViewportSize({ width: 320, height: 460 });
      await expect.poll(inToolbar).toBe(true);
      await expect(page.locator(".agent-chat-title > span:last-child")).toBeInViewport({ ratio: 1 });
      expect(await space()).toBeGreaterThanOrEqual(visible + 75);
      await expect(input).toBeFocused();
      await page.setViewportSize({ width: 480, height: 360 });
      await expect.poll(inToolbar).toBe(true);
      await expect.poll(async () => (await frame()).height).toBe(empty.height);
      await expect(send).toHaveText(en ? /Send and replan/ : /补充并重新规划/);
      await page.setViewportSize({ width: 320, height: 360 });
      await expect.poll(frame).toEqual(empty);
      await expect.poll(inToolbar).toBe(true);
      const selection = () => input.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd]);
      expect(await selection()).toEqual([note.length - 1, note.length]);
      const status = () => live.locator(".agent-progress-copy > span").evaluateAll(nodes =>
        nodes.map(node => node.getBoundingClientRect().toJSON()));
      const original = await status();
      await toggle.tap();
      await expect(input).toHaveCount(0);
      await expect(toggle).toContainText(note);
      await expect(toggle).toBeInViewport({ ratio: 1 });
      await shot("folded");
      expect(await space()).toBeGreaterThanOrEqual(visible + 36);
      expect(await status()).toEqual(original);
      await toggle.tap();
      await expect(input).toBeFocused();
      await expect(input).toHaveValue(note);
      await expect.poll(inToolbar).toBe(true);
      await expect.poll(selection).toEqual([note.length - 1, note.length]);
      expect(await status()).toEqual(original);
      await input.press("ArrowRight");
      expect(await selection()).toEqual([note.length, note.length]);
    }
    await input.press("Enter");
    await input.press("a");
    await expect(input).toHaveValue(note + "\na");
    await expect(hint).toBeInViewport({ ratio: 1 });
    await expect(send).toBeInViewport({ ratio: 1 });
    await input.fill((note + "\n").repeat(35));
    await expect(live.locator(".agent-draft-open")).toBeVisible();
    await expect(hint).toBeInViewport({ ratio: 1 });
    await expect(send).toBeInViewport({ ratio: 1 });
    await shot("long");
    await input.fill("");
    await expect(send).toBeDisabled();
    await expect.poll(frame).toEqual(empty);
    expect(await live.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
    const audit = await new AxeBuilder({ page }).include(".agent-live").withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
    expect(audit.violations.map(v => v.id)).toEqual([]);
    expect(events.writes).toEqual([]);
  });
}

for (const en of [false, true]) test(`short live chat leaves the toolbar to search and unread replies (${en ? "en" : "zh"})`, async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 360 });
  if (en) {
    await page.context().addCookies([{ name: "artifactory-locale", value: "en", url: "http://127.0.0.1" }]);
    await page.addInitScript(() => localStorage.setItem("artifactory-theme", "dark"));
  }
  const { state, events } = await openPreview(page, 35, false, en);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button(en ? "Expand chat" : "展开对话").click();
  const history = page.locator(".agent-stream");
  const input = page.locator(".agent-live textarea");
  const progress = page.locator(".agent-live .agent-progress");
  const aboveHistory = () => progress.evaluate(node => node.getBoundingClientRect().bottom <=
    document.querySelector(".agent-stream")!.getBoundingClientRect().top);
  await input.fill("arm64");
  const before = await input.boundingBox();
  await expect.poll(aboveHistory).toBe(true);
  await button(en ? "Find in chat" : "查找对话").click();
  const search = page.getByRole("dialog").getByRole("combobox");
  await search.fill(en ? "target 1." : "第 1 个构建目标。");
  await expect(page.getByRole("dialog").getByRole("option")).toHaveCount(1);
  await search.press("Enter");
  await expect(history.locator(".agent-turn[data-selected=true] mark")).toBeInViewport();
  await expect.poll(aboveHistory).toBe(false);
  await expect(progress).toBeInViewport({ ratio: 1 });
  await button(en ? "Clear selection" : "取消选择").click();
  await history.press("Home");
  await expect(button(en ? "Jump to bottom" : "回到底部")).toBeInViewport();
  state.preview = { text: "macOS arm64", revision: 3 };
  await page.clock.fastForward(1100);
  const unread = button(en ? "New messages" : "新消息");
  await expect(unread).toBeInViewport({ ratio: 1 });
  await expect.poll(aboveHistory).toBe(false);
  expect(await history.evaluate(node => node.scrollTop)).toBe(0);
  await page.screenshot({ path: info.outputPath("agent-replan-unread" + (en ? "-dark" : "") + ".png"), scale: "css" });
  await unread.click();
  await expect.poll(aboveHistory).toBe(true);
  await expect(history.locator(".agent-preview")).toBeInViewport({ ratio: 1 });
  expect(await input.boundingBox()).toEqual(before);
  await expect(input).toHaveValue("arm64");
  expect(events.writes).toEqual([]);
});

for (const en of [false, true]) test(`saving a reply keeps the short chat and draft in place (${en ? "en" : "zh"})`, async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 360 });
  if (en) {
    await page.context().addCookies([{ name: "artifactory-locale", value: "en", url: "http://127.0.0.1" }]);
    await page.addInitScript(() => localStorage.setItem("artifactory-theme", "dark"));
  }
  const { state, events } = await openPreview(page, 1, false, en);
  const answer = en ? "Signing settings found. I’ll check the installer." : "已找到签名配置。我会继续核对安装包。";
  state.preview = { text: answer, revision: 3 };
  await page.clock.fastForward(1100);
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const input = page.locator(".agent-live textarea");
  await input.fill("arm64");
  await input.press("Shift+ArrowLeft");
  await page.evaluate(() => document.fonts.ready);
  const layout = () => page.locator(".planning-audit").evaluate(root =>
    [".agent-stream", ".agent-progress", ".agent-progress-detail", ".agent-live > button", "textarea"].map(selector =>
      root.querySelector(selector)!.getBoundingClientRect().toJSON()));
  const original = await layout();
  state.finalText = answer;
  state.complete = true;
  state.preview = undefined;
  await page.clock.fastForward(1100);
  await expect(page.locator(".agent-preview")).toHaveCount(0);
  await expect(page.locator(".agent-transcript").getByText(answer)).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath("agent-replan-saved" + (en ? "-dark" : "") + ".png"), scale: "css" });
  expect(await layout()).toEqual(original);
  const status = page.locator(".agent-live .agent-progress");
  await expect(status).toHaveText(en ? /Preparing the build plan/ : /正在生成构建计划/);
  await expect(status).not.toContainText(en ? "Writing a reply" : "正在回复");
  await expect(input).toBeFocused();
  expect(await input.evaluate((field: HTMLTextAreaElement) => [field.selectionStart, field.selectionEnd])).toEqual([4, 5]);
  expect(events.writes).toEqual([]);
});

for (const expanded of [false, true]) for (const en of [false, true]) {
  test(`current question returns to choices before typing and resumes a draft (${expanded ? "expanded" : "inline"}, ${en ? "en" : "zh"})`, async ({ page }, info) => {
    const mobile = info.project.name === "mobile";
    if (mobile) await page.setViewportSize({ width: 320, height: expanded ? 420 : 600 });
    const prompt = en ? { question: "Which installer do you need?", choices: ["Signed DMG", "ZIP only"] }
      : { question: "需要哪种安装包？", choices: ["签名 DMG", "仅 ZIP"] };
    const sent = await openChat(page, { prompt, dark: en });
    if (expanded) await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
    const history = page.locator(".agent-stream");
    await history.locator(".agent-updates summary").press("Enter");
    const input = page.locator("textarea[name=answer]");
    const next = page.getByRole("button", { name: en ? "Current question" : "当前问题", exact: true });
    const choices = history.locator(".agent-choices button");
    const shot = (name: string) => page.screenshot({
      path: info.outputPath("agent-question-" + name + (expanded ? "-expanded" : "") + (en ? "-dark" : "") + ".png"), scale: "css",
    });
    const read = async () => {
      if (expanded) await history.press("Home");
      else await history.locator(".agent-turn").first().evaluate(el => el.scrollIntoView({ block: "start", behavior: "instant" }));
      await expect(next).toBeInViewport({ ratio: 1 });
      await expect(history.locator(".agent-question p")).not.toBeInViewport();
    };
    await read();
    await expect(next).toHaveAccessibleDescription(prompt.question);
    if (!expanded && mobile) {
      for (const width of [349, 350, 380, 400, 420, 479, 480, 320]) {
        await page.setViewportSize({ width, height: 600 });
        const row = page.locator(".agent-reading-bar");
        await expect(row).toBeInViewport({ ratio: 1 });
        const ok = await row.evaluate(node => {
          const frame = node.getBoundingClientRect();
          const buttons = Array.from(node.querySelectorAll("button")).map(button => button.getBoundingClientRect());
          return buttons.every((b, i) => b.top >= frame.top && b.bottom <= frame.bottom && b.right <= frame.right &&
            b.width >= 44 && b.height >= 44 && (!i || buttons[i - 1].right <= b.left + 1)) && frame.height < 64;
        });
        expect(ok, `toolbar at ${width}px`).toBe(true);
      }
    }
    await shot("reading");
    if (mobile) await next.tap();
    else await next.press("Enter");
    await shot("returned");
    await expect(choices.first()).toBeFocused();
    await expect(choices.last()).toBeInViewport({ ratio: 1 });
    await expect(history.locator(".agent-question p")).toBeInViewport({ ratio: 1 });
    await expect(input).not.toBeFocused();
    await expect(input).toHaveValue("");
    await expect(history.locator('.agent-choices [aria-pressed=true]')).toHaveCount(0);
    await page.keyboard.press("ArrowRight");
    await expect(choices.last()).toBeFocused();
    await page.keyboard.press("Enter");
    await expectReply(input, prompt.choices[1]);
    await input.fill("arm64");
    await input.press("Shift+ArrowLeft");
    await read();
    await next.click();
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("arm64");
    expect(await input.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])).toEqual([4, 5]);
    expect(sent).toEqual([]);
  });
}

for (const expanded of [false, true]) test(`returning to a folded list leaves the keyboard alone until quoting (expanded=${expanded})`, async ({ page }) => {
  await page.setViewportSize({ width: 320, height: expanded ? 360 : 460 });
  const sent = await openChat(page, { prompt: packaging(false) });
  if (expanded) await page.getByRole("button", { name: "展开对话" }).click();
  const history = page.locator(".agent-stream");
  await history.locator(".agent-updates summary").press("Enter");
  const input = page.locator("textarea[name=answer]");
  const back = async () => {
    if (expanded) await history.press("Home");
    else await history.locator(".agent-turn").first().evaluate(el => el.scrollIntoView({ block: "start", behavior: "instant" }));
    await expect(history.locator(".agent-question p")).not.toBeInViewport();
    await page.getByRole("button", { name: "当前问题", exact: true }).press("Enter");
  };
  await back();
  const show = page.getByRole("button", { name: "查看 4 个选项" });
  await expect(show).toBeFocused();
  await expect(show).toBeInViewport({ ratio: 1 });
  await expect(show).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Enter");
  await expect(history.locator(".agent-choices button").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await history.locator(".agent-transcript").getByText(last, { exact: true }).click();
  await page.getByRole("button", { name: "引用", exact: true }).click();
  await expect(input).toBeFocused();
  await back();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("");
  await expect(page.locator(".agent-quote")).toContainText(last);
  expect(sent).toEqual([]);
});

function packaging(en: boolean) {
  return {
    question: en ? "Which installer should I build?" : "这次要生成哪种安装包？",
    choices: en ? [
      "Signed installer for Apple silicon with a checksum",
      "Signed installer for Intel Macs with a checksum",
      "Universal installer with debug symbols for both architectures",
      "Separate installers with debug symbols and checksums",
    ] : [
      "仅生成 Apple 芯片版本，使用项目签名并附带校验文件",
      "仅生成 Intel 芯片版本，使用项目签名并附带校验文件",
      "通用安装包，兼容两种芯片并保留调试符号",
      "两种架构分别打包，保留调试符号和校验文件",
    ],
  };
}

for (const en of [false, true]) for (const expanded of [false, true]) {
  test(`handwritten reply keeps the question above long choices (${expanded ? "expanded" : "inline"}, ${en ? "en" : "zh"})`, async ({ page, browserName }, info) => {
    const prompt = packaging(en);
    const note = en ? "ZIP only, keep symbols" : "只要 ZIP，保留调试符号";
    await page.setViewportSize({ width: 320, height: 820 });
    const sent = await openChat(page, { prompt, dark: en, reply: en ? "Both architectures are supported." : "项目支持两种芯片。" });
    if (expanded) await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
    const field = page.locator('textarea[name="answer"]');
    const question = page.locator(".agent-question p");
    const send = page.locator(".agent-current button[type=submit]");
    const choices = page.locator(".agent-choices").getByRole("button");
    await expect(choices).toHaveCount(4);
    await field.fill(note);
    await field.press("Shift+ArrowLeft");
    const range = () => field.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd, el.selectionDirection]);
    expect(await range()).toEqual([note.length - 1, note.length, "backward"]);
    await page.setViewportSize({ width: 320, height: expanded ? 360 : 420 });
    await page.evaluate(() => document.fonts.ready);
    const shot = (name: string) => page.screenshot({ path: info.outputPath("agent-handwritten-" + name + (en ? "-dark" : "") + (expanded ? "" : "-inline") + ".png"), scale: "css" });
    const clearance = () => question.evaluate(el => Math.round(el.getBoundingClientRect().top -
      document.querySelector(".agent-reading-bar")!.getBoundingClientRect().bottom));
    await expect.poll(clearance, { timeout: 1800 }).toBeGreaterThanOrEqual(0);
    await expect(question).toBeInViewport({ ratio: 1 });
    await expect(send).toBeInViewport({ ratio: 1 });
    await expect(field).toBeFocused();
    const show = page.getByRole("button", { name: en ? "Show 4 options" : "查看 4 个选项" });
    await expect(show).toHaveAttribute("aria-expanded", "false");
    await expect(show).toHaveAccessibleDescription(prompt.question);
    await expect(choices).toHaveCount(0);
    await shot("compact");
    if (info.project.name === "mobile") {
      const report = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
      expect(report.violations.map(v => [v.id, v.nodes.map(n => n.target)])).toEqual([]);
    }
    await field.press(browserName === "webkit" ? "Alt+Shift+Tab" : "Shift+Tab");
    await expect(show).toBeFocused();
    await show.press("Enter");
    await expect(choices.first()).toBeFocused();
    await expect(choices.first()).toBeInViewport({ ratio: 1 });
    await expect.poll(() => choices.first().evaluate(el => el.getBoundingClientRect().top -
      document.querySelector(".agent-reading-bar")!.getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(0);
    await shot("browse");
    const hide = page.getByRole("button", { name: en ? "Hide options" : "收起选项" });
    if (expanded) {
      await expect(hide).toContainText(prompt.question);
      await expect(hide).toHaveAccessibleName(prompt.question + (en ? " Hide options" : " 收起选项"));
      await expect(choices.last()).toBeInViewport({ ratio: 1 });
      const bounds = (await hide.boundingBox())!;
      expect(bounds.height).toBeGreaterThanOrEqual(44);
      expect(bounds.y + bounds.height).toBeLessThanOrEqual((await page.locator(".agent-stream").boundingBox())!.y);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual((await page.locator(".agent-reading-actions").boundingBox())!.x);
    }
    await page.keyboard.press("End");
    await expect(choices.last()).toBeFocused();
    if (expanded) await expect(hide).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Escape");
    await expect(show).toBeFocused();
    await expect.poll(clearance).toBeGreaterThanOrEqual(0);
    await expect(send).toBeInViewport({ ratio: 1 });
    await expect(field).toHaveValue(note);
    await show.click();
    await hide.click();
    await expect(show).toBeFocused();
    await page.keyboard.press(browserName === "webkit" ? "Alt+Tab" : "Tab");
    await expect(field).toBeFocused();
    await expect.poll(range).toEqual([note.length - 1, note.length, "backward"]);
    await show.focus();
    await field.click({ position: { x: 6, y: 20 } });
    await field.evaluate(() => new Promise(requestAnimationFrame));
    expect((await range()).slice(0, 2)).toEqual([0, 0]);
    await page.setViewportSize({ width: 320, height: 820 });
    await expect(choices).toHaveCount(4);
    await expect(choices.last()).toBeInViewport({ ratio: 1 });
    await expect(show).toHaveCount(0);
    await expect(field).toBeFocused();
    expect(sent).toEqual([]);
    await send.click();
    await expect.poll(() => sent).toEqual([{ run_id: run, answer: note }]);
  });
}

for (const expanded of [false, true]) test(`open long options before typing and change a choice (${expanded ? "expanded" : "inline"})`, async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: expanded ? 350 : 440 });
  const prompt = packaging(false);
  const sent = await openChat(page, { prompt });
  if (expanded) await page.getByRole("button", { name: "展开对话" }).click();
  const toggle = page.getByRole("button", { name: "查看 4 个选项" });
  const choices = page.locator(".agent-choices").getByRole("button");
  const input = page.locator('textarea[name="answer"]');
  const send = page.locator(".agent-current button[type=submit]");
  await expect(toggle).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".agent-question")).toBeInViewport({ ratio: 1 });
  await expect(input).not.toBeFocused();
  await expect(send).toBeDisabled();
  if (info.project.name === "mobile") await toggle.tap();
  else await toggle.click();
  await expect(choices.first()).toBeFocused();
  await expect(choices.first()).toBeInViewport({ ratio: 1 });
  if (info.project.name === "mobile") await choices.first().tap();
  else await choices.first().click();
  await expectReply(input, prompt.choices[0]);
  await expect(send).toBeInViewport({ ratio: 1 });
  const change = page.getByRole("button", { name: "改选" });
  await expect(change).toHaveAccessibleDescription(prompt.choices[0]);
  await change.press("Enter");
  await expect(choices.first()).toBeFocused();
  await page.keyboard.press("End");
  if (expanded) await expect(page.getByRole("button", { name: "收起选项" })).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Enter");
  await expect(input).toBeFocused();
  await expectReply(input, prompt.choices[3]);
  await expect(change).toHaveAccessibleDescription(prompt.choices[3]);
  await expect(send).toBeInViewport({ ratio: 1 });
  expect(sent).toEqual([]);
  await input.press("Control+Enter");
  await expect.poll(() => sent).toEqual([{ run_id: run, answer: prompt.choices[3] }]);
});

for (const en of [false, true]) test(`wrapped choices keep vertical navigation in the same column (${en ? "en" : "zh"})`, async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 420 });
  const choices = en ? ["Signed DMG", "ZIP archive", "PKG installer", "All formats"]
    : ["DMG 安装包", "ZIP 压缩包", "PKG 安装包", "全部生成"];
  const prompt = { question: en ? "Which package do you need?" : "这次要生成哪种安装包？", choices };
  const sent = await openChat(page, { prompt, dark: en, reply: en ? "All formats are available." : "项目已配置多种打包格式。" });
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  await page.evaluate(() => document.fonts.ready);
  const options = page.locator(".agent-choices button");
  const input = page.locator("textarea[name=answer]");
  const note = en ? "Keep logs" : "保留日志";
  await input.fill(note);
  const layout = () => options.evaluateAll(nodes => {
    const cells = nodes.map(node => node.getBoundingClientRect());
    return [new Set(cells.map(r => r.y)).size, new Set(cells.map(r => r.x)).size,
      cells.every(cell => cell.width >= 44 && cell.height >= 44 && cell.right <= innerWidth)];
  });
  await options.nth(1).press("ArrowDown");
  await expect(options.last()).toBeFocused();
  await expect.poll(layout).toEqual([2, 2, true]);
  await page.keyboard.press("ArrowUp");
  await expect(options.nth(1)).toBeFocused();
  await page.setViewportSize({ width: en ? 414 : 375, height: 420 });
  await expect.poll(layout).toEqual([2, 2, true]);
  await expect(input).toHaveValue(note);
  await expect(options.locator("span")).toHaveText(choices);
  await page.keyboard.press("ArrowDown");
  await expect(options.last()).toBeFocused();
  await page.screenshot({ path: info.outputPath("paired-options.png"), scale: "css" });
  if (info.project.name === "mobile") await options.last().tap();
  else await page.keyboard.press("Enter");
  await expectReply(input, choices[3], note);
  await expect(options.last()).toHaveAttribute("aria-pressed", "true");
  await page.setViewportSize({ width: 580, height: 420 });
  await expect.poll(layout).toEqual([1, 4, true]);
  await page.setViewportSize({ width: 320, height: 420 });
  await expect.poll(layout).toEqual([2, 2, true]);
  await expect(page.locator(".agent-question p")).toBeInViewport({ ratio: 1 });
  await options.last().press("ArrowUp");
  await expect(options.nth(1)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(input).toBeFocused();
  expect(sent).toEqual([]);
  await page.locator(".agent-current button[type=submit]").click();
  await expect.poll(() => sent).toEqual([{ run_id: run, answer: choices[1] + "\n" + note }]);
});

test("vertical navigation visits adjacent rows with unequal counts", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const choices = ["仅签名", "仅公证", "用项目默认的开发者证书签名并提交公证"];
  const sent = await openChat(page, { prompt: { question: "如何签名？", choices } });
  const buttons = page.locator(".agent-choices button");
  const [first, second, last] = await buttons.evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().top));
  expect(first).toBe(second);
  expect(last).toBeGreaterThan(first);
  await buttons.nth(1).press("ArrowUp");
  await expect(buttons.last()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(buttons.first()).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(buttons.last()).toBeFocused();
  await expect(page.locator("textarea[name=answer]")).toHaveValue("");
  expect(sent).toEqual([]);
});

for (const en of [false, true]) test(`four choices keep labels still and the explanation visible (${en ? "en" : "zh"})`, async ({ page }, info) => {
  const mobile = info.project.name === "mobile";
  if (mobile) await page.setViewportSize({ width: 320, height: 420 });
  const prompt = packaging(en);
  prompt.choices = en ? ["Signed DMG for Apple silicon", "Signed DMG for Intel", "Universal DMG", "ZIP for internal testing"]
    : ["仅生成适用于 Apple 芯片的签名安装包", "仅生成 Intel 版本的安装包", "通用安装包，兼容两种芯片", "两种架构分别打包并保留调试符号"];
  const reply = en ? "DMG is easy to install. ZIP is convenient for distribution." : "项目里有两套打包脚本。DMG 方便安装，ZIP 适合直接分发。";
  const sent = await openChat(page, { prompt, reply, dark: en });
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  await page.evaluate(() => document.fonts.ready);
  const options = page.locator(".agent-choices button");
  const frames = () => options.evaluateAll(nodes => nodes.map(node => {
    const cell = node.getBoundingClientRect();
    const label = node.querySelector("span")!.getBoundingClientRect();
    return [cell.width, cell.height, label.x - cell.x, label.height];
  }));
  const before = await frames();
  const shot = (name: string) => page.screenshot({ path: info.outputPath("agent-packed-" + name + (en ? "-dark" : "") + ".png"), scale: "css" });
  await expect(options.first()).toBeInViewport({ ratio: 1 });
  await expect(options.last()).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".agent-question p")).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".agent-return")).toHaveCount(0);
  await shot("idle");
  await options.first().click();
  await expectReply(page.locator("textarea[name=answer]"), prompt.choices[0]);
  const change = page.getByRole("button", { name: en ? "Change answer" : "改选" });
  if (mobile) {
    await expect(change).toBeInViewport({ ratio: 1 });
    await expect(change).toHaveAccessibleDescription(prompt.choices[0]);
    await expect(change).toContainText(prompt.choices[0]);
    await expect(page.locator(".agent-choices")).toBeHidden();
  } else await expect(change).toHaveCount(0);
  await shot("selected");
  if (mobile) expect(before.every(row => row[1] >= 44)).toBe(true);
  await expect(page.locator(".agent-transcript").getByText(reply, { exact: true })).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".agent-current button[type=submit]")).toBeInViewport({ ratio: 1 });
  if (mobile) {
    await change.tap();
    await expect(options.first()).toBeFocused();
  }
  expect(await frames()).toEqual(before);
  await options.first().press("End");
  await expect(options.last()).toBeFocused();
  await expect(options.last()).toBeInViewport({ ratio: 1 });
  await options.last().press("Enter");
  await expectReply(page.locator("textarea[name=answer]"), prompt.choices[3]);
  if (mobile) await expect(change).toContainText(prompt.choices[3]);
  else expect(await frames()).toEqual(before);
  expect(sent).toEqual([]);
});

for (const expanded of [false, true]) test(`Tab crosses the choice group once and restores the note (expanded=${expanded})`, async ({ page, browserName }) => {
  await page.setViewportSize({ width: 390, height: 920 });
  const prompt = packaging(false);
  const sent = await openChat(page, { prompt });
  if (expanded) await page.getByRole("button", { name: "展开对话" }).click();
  const input = page.locator("textarea[name=answer]");
  const choices = page.locator(".agent-choices").getByRole("button");
  const note = "保留调试日志";
  await input.fill(note);
  await input.press("Shift+ArrowLeft");
  const next = browserName === "webkit" ? "Alt+Tab" : "Tab";
  const back = browserName === "webkit" ? "Alt+Shift+Tab" : "Shift+Tab";
  await input.press(back);
  await expect(choices.first()).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(choices.nth(1)).toBeFocused();
  await page.keyboard.press(next);
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(note);
  await expect.poll(() => input.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd, el.selectionDirection]))
    .toEqual([note.length - 1, note.length, "backward"]);
  await choices.nth(2).press("Enter");
  await expectReply(input, prompt.choices[2], note);
  await input.press(back);
  await expect(choices.nth(2)).toBeFocused();
  await page.keyboard.press("Home");
  await expect(choices.first()).toBeFocused();
  await page.keyboard.press(next);
  await expect(input).toBeFocused();
  expect(sent).toEqual([]);
});

for (const en of [false, true]) for (const expanded of [false, true]) {
  test(`remove a folded choice and keep the selected note (${expanded ? "expanded" : "inline"}, ${en ? "en" : "zh"})`, async ({ page }, info) => {
    const prompt = packaging(en);
    await page.setViewportSize({ width: 320, height: 820 });
    const sent = await openChat(page, { prompt, dark: en });
    if (expanded) await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
    const field = page.locator("textarea[name=answer]");
    const note = en ? "Keep debug logs." : "保留调试日志。";
    await field.fill(note);
    await field.press("Shift+ArrowLeft");
    await page.locator(".agent-choices button").first().press("Enter");
    await expectReply(field, prompt.choices[0], note);
    await page.setViewportSize({ width: 320, height: expanded ? 360 : 420 });
    const change = page.getByRole("button", { name: en ? "Change answer" : "改选" });
    const remove = page.getByRole("button", { name: en ? "Remove selected answer" : "移除所选答案" });
    await expect(change).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath("agent-folded-choice" + (en ? "-dark" : "") + ".png"), scale: "css" });
    await expect(remove).toHaveAccessibleDescription(prompt.choices[0]);
    await expect(remove).toBeInViewport({ ratio: 1 });
    if (info.project.name === "mobile") await remove.tap();
    else await remove.press("Enter");
    await expect(field).toHaveValue(note);
    await expect(field).toBeFocused();
    await expect.poll(() => field.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd, el.selectionDirection]))
      .toEqual([note.length - 1, note.length, "backward"]);
    await expect(remove).toHaveCount(0);
    await expect(page.getByRole("button", { name: en ? "Show 4 options" : "查看 4 个选项" })).toBeInViewport({ ratio: 1 });
    expect(sent).toEqual([]);
    await field.press("Control+Enter");
    await expect.poll(() => sent).toEqual([{ run_id: run, answer: note }]);
  });
}

test("removing a choice preserves the quoted source and a long note, and never sends an empty answer", async ({ page }) => {
  const prompt = packaging(false);
  await page.setViewportSize({ width: 320, height: 360 });
  const sent = await openChat(page, { prompt });
  await page.getByRole("button", { name: "展开对话" }).click();
  const field = page.locator("textarea[name=answer]");
  const show = page.getByRole("button", { name: "查看 4 个选项" });
  const remove = page.getByRole("button", { name: "移除所选答案" });
  const send = page.getByRole("button", { name: "发送并继续" });
  await show.press("Enter");
  await page.keyboard.press("Enter");
  await expectReply(field, prompt.choices[0]);
  await remove.click();
  await expect(field).toHaveValue("");
  await expect(send).toBeDisabled();
  await field.press("Control+Enter");
  await page.locator(".agent-transcript").getByText(last, { exact: true }).click();
  await page.getByRole("button", { name: "引用", exact: true }).click();
  const note = "保留各版本的签名记录。\n".repeat(20) + "压缩日志。";
  await field.fill(note);
  await show.press("Enter");
  await page.keyboard.press("End");
  await expect(page.getByRole("button", { name: "收起选项" })).toBeInViewport({ ratio: 1 });
  expect(await page.locator(".agent-choices button").evaluateAll(nodes => nodes.every(node => node.clientHeight >= 44))).toBe(true);
  await page.keyboard.press("Enter");
  await expectReply(field, prompt.choices[3], note);
  await expect(remove).toBeInViewport({ ratio: 1 });
  await remove.click();
  await expect(field).toHaveValue(note);
  await expect(page.locator(".agent-quote")).toContainText(last);
  await expect(send).toBeInViewport({ ratio: 1 });
  expect(sent).toEqual([]);
  await send.click();
  await expect.poll(() => sent).toEqual([{ run_id: run, answer: "> 构建 Agent\n> " + last + "\n\n" + note }]);
});

test("room for options returns without pulling a reader away from earlier messages", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 360 });
  await openChat(page, { prompt: packaging(false) });
  await page.getByRole("button", { name: "展开对话" }).click();
  const field = page.locator('textarea[name="answer"]');
  await field.fill("只要 ZIP");
  const stream = page.locator(".agent-stream");
  await stream.locator(".agent-updates summary").press("Enter");
  await field.focus();
  await stream.evaluate(el => { el.scrollTop = 0; });
  await expect(page.locator(".agent-return")).toBeVisible();
  await page.setViewportSize({ width: 320, height: 820 });
  await expect(page.locator(".agent-choices").getByRole("button")).toHaveCount(4);
  await expect(stream.locator(".agent-turn").first()).toBeInViewport({ ratio: 1 });
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("只要 ZIP");
});

test("short screens keep every suggestion available to read-only members", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 360 });
  const prompt = packaging(false);
  await openChat(page, { prompt, viewer: true });
  await page.getByRole("button", { name: "展开对话" }).click();
  await expect(page.locator(".agent-choices > span")).toHaveText(prompt.choices);
  await expect(page.locator(".agent-choice-wrap button")).toHaveCount(0);
  await expect(page.locator('textarea[name="answer"]')).toHaveCount(0);
});
