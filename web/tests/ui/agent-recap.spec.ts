/**
 * [INPUT]: 依赖已保存问答、同文追问、补充引文、分轮写入的模型上下文和对话夹具的触摸手势。
 * [OUTPUT]: 核对末段追问在发送前后只显示一次。保留引文和代码示例。验证问答配对、从问题和回答分别移动到快捷按钮并复制原文、只读消息的独立复制、短问答同行、长回答换行、逐条右滑引用及长回答定位。覆盖短屏查找时的键盘避让、补充与引文分行、原文复制、问答回顾、全部消息逐条回读、返回列表与草稿保留。
 * [POS]: 分开核对所选答案和手写说明。构建对话查找的多轮回归。检查结果行引用、输入法选词、原文校验和回读时的草稿预览、选区与引文恢复。只访问本地接口夹具。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { build, fixtureAPI, project, workspaceURL } from "./fixtures";
import { expectReply, first, last, note, openChat, run, touchMessage } from "./agent-chat-fixture";

test("a final question after an explanation stays searchable once through submission", async ({ page }) => {
  const question = "要生成哪种 `macOS` 安装包？";
  const explanation = "项目提供两套打包脚本。";
  const sent = await openChat(page, { reply: explanation + "\n\n" + question, prompt: { question, choices: ["DMG", "ZIP"] } });
  const thread = page.locator(".agent-transcript");
  const prompt = thread.locator(".agent-question");
  const field = page.locator("textarea[name=answer]");
  await expect(thread.getByText(explanation, { exact: true })).toBeVisible();
  await expect(thread.locator(".agent-turn").filter({ hasText: "要生成哪种" })).toHaveCount(1);
  await expect(prompt.locator("code")).toHaveText("macOS");
  await expect(page.locator(".agent-choices")).toHaveAccessibleDescription(question.replaceAll("`", ""));
  await page.locator(".agent-choices button").last().click();
  await field.fill(note);
  await page.getByRole("button", { name: "查找对话" }).click();
  const search = page.getByRole("combobox");
  await search.fill("要生成哪种");
  await expect(page.getByRole("option")).toHaveCount(1);
  await search.press("Enter");
  await expect(prompt.locator("mark")).toBeInViewport();
  await page.keyboard.press("Escape");
  await expectReply(field, "ZIP", note);
  expect(sent).toEqual([]);
  await page.locator(".agent-current button[type=submit]").click();
  await expect(thread.locator(".agent-exchange")).toContainText(note);
  await expect(thread.locator(".agent-turn").filter({ hasText: "要生成哪种" })).toHaveCount(1);
  expect(sent).toEqual([{ run_id: run, answer: "ZIP\n" + note }]);
});

test("a saved final question keeps its explanation separate from the next identical question", async ({ page }) => {
  const question = "Which installer should I build?";
  const intro = "The project supports two installers.";
  const ask = { name: "request_input", proposal_id: "ask" };
  await fixtureAPI(page, "admin");
  const snapshot = { ...build, status: "needs_input", jobs: [], clarification: { question, run_id: "next", choices: ["DMG", "ZIP"] },
    planning_context: { clarifications: [{ question: { question }, answer: "DMG" }] } };
  await page.route("**/projects/by-slug/desktop-client/builds/128", route => route.fulfill({ json: snapshot }));
  await page.route("**/builds/build-main/events", route => route.fulfill({
    contentType: "text/event-stream", body: `retry: 600000\nevent: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`,
  }));
  await page.route("**/planning/conversations", route => route.fulfill({ json: { conversations: [
    { run_id: run, generation: 1, status: "needs_input", started_at: build.created_at },
  ] } }));
  const records = [
    { kind: "message", payload: { role: "assistant", content: intro + "\n" + question } },
    { kind: "proposal_submitted", payload: { ...ask, arguments: { question } } },
    { kind: "proposal_result", payload: { ...ask, result: { accepted: true, needs_input: true } } },
  ];
  await page.route("**/planning/conversations/*/1/messages?*", route => route.fulfill({ json: {
    messages: records.map((item, i) => ({ ...item, sequence: i + 1, created_at: build.created_at })), next_cursor: null,
  } }));
  await page.goto(workspaceURL(`/projects/${project.slug}/builds/${build.number}`));
  await page.getByRole("tab", { name: "Agent", exact: true }).click();
  const thread = page.locator(".agent-transcript");
  await expect(thread.getByText(intro, { exact: true })).toBeVisible();
  await expect(thread.locator(".agent-turn").filter({ hasText: question })).toHaveCount(2);
  await expect(thread.locator(".agent-exchange .audit-document")).toHaveText([question, "DMG"]);
  await expect(thread.locator(".agent-exchange + .agent-question")).toContainText(question);
});

test("question text in an example stays separate from the answer prompt", async ({ page }) => {
  const question = "要生成哪种安装包？";
  const reply = ["例：" + question, "> " + question, "```text", question].join("\n\n");
  const sent = await openChat(page, { reply, prompt: { question, choices: ["DMG", "ZIP"] } });
  const thread = page.locator(".agent-transcript");
  const example = thread.locator(".agent-turn").filter({ hasText: "例：" });
  await expect(example.locator("blockquote")).toContainText(question);
  await expect(example.locator("pre")).toContainText(question);
  await expect(thread.locator(".agent-question")).toContainText(question);
  expect(sent).toEqual([]);
});

async function openRounds(page: Page, en: boolean, options: { viewer?: boolean; consecutive?: boolean; longAnswer?: string } = {}) {
  const { viewer, consecutive, longAnswer } = options;
  if (en) {
    await page.context().addCookies([{ name: "artifactory-locale", value: "en", url: "http://127.0.0.1" }]);
    await page.addInitScript(() => localStorage.setItem("artifactory-theme", "dark"));
  }
  const api = await fixtureAPI(page, viewer ? "viewer" : "admin");
  const goal = en ? "Package the desktop client" : "打包桌面客户端";
  const platform = en ? "Which platforms?" : "需要哪些平台？";
  const question = en ? "Which installer?" : "生成哪种安装包？";
  const extra = en ? "Keep debug symbols" : "保留调试符号";
  const quote = en ? "The crash log is missing." : "还没有崩溃日志。";
  const pending = en ? "Sign both installers?" : "两个安装包都签名吗？";
  const rounds = [
    { question: { question: platform }, answer: "macOS · Windows" },
    { question, answer: longAnswer ?? "macOS · DMG" },
    { kind: "supplement", answer: "> " + (en ? "构建 Agent" : "Build agent") + "\n> " + quote + "\n\n" + extra },
    { question: { question }, answer: "Windows · MSI" },
  ];
  const snapshot = { ...build, goal, status: "needs_input", jobs: [], planning_context: { clarifications: rounds },
    clarification: { question: pending, run_id: "latest" } };
  await page.route("**/projects/by-slug/desktop-client/builds/128", route => route.fulfill({ json: snapshot }));
  await page.route("**/builds/build-main/events", route => route.fulfill({
    contentType: "text/event-stream", body: `retry: 600000\nevent: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`,
  }));
  await page.route("**/planning/conversations", route => route.fulfill({ json: { conversations: [
    { run_id: "latest", generation: 1, status: "needs_input", started_at: build.created_at },
  ] } }));
  const context = (length: number) => ({ role: "user", content: JSON.stringify({
    build_id: build.id, goal, project_context: { clarifications: rounds.slice(0, length) },
  }) });
  const checks = Array.from({ length: 16 }, (_, i) => ({ role: "assistant", content: en
    ? `Checked dependency ${i + 1}.` : `已核对第 ${i + 1} 项依赖。` }));
  const payloads = consecutive ? [context(4)]
    : [context(1), ...checks.slice(0, 5), context(2), context(2), context(3), context(4), ...checks.slice(5)];
  await page.route("**/planning/conversations/latest/1/messages?*", route => route.fulfill({ json: {
    messages: payloads.map((payload, i) => ({ sequence: i + 1, kind: "message", payload, created_at: build.created_at })),
    next_cursor: null,
  } }));
  await page.goto(workspaceURL(`/projects/${project.slug}/builds/${build.number}`));
  await page.getByRole("tab", { name: "Agent", exact: true }).click();
  await expect(page.locator(".agent-transcript")).toContainText(consecutive ? "Windows · MSI" : checks[15].content);
  return { goal, platform, question, extra, pending, quote, checks, writes: api.writes };
}

for (const en of [false, true]) test(`review earlier messages with a quoted draft and resume the original selection (${en ? "en" : "zh"})`, async ({ page }, info) => {
  const mobile = info.project.name === "mobile";
  if (mobile) await page.setViewportSize({ width: 320, height: 360 });
  const state = await openRounds(page, en);
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const field = page.locator("textarea[name=answer]");
  const note = en ? "Sign both installers." : "两个安装包都签名。";
  const draft = note + "\n" + Array.from({ length: 15 }, (_, i) => "desktop-arm64-" + (i + 1) + ".dmg").join("\n");
  const find = page.getByRole("button", { name: en ? "Find in chat" : "查找对话" });
  const search = page.getByRole("combobox");
  const stream = page.locator(".agent-stream");
  const shot = (part: string) => page.screenshot({ path: info.outputPath("agent-readroom-" + part + (en ? "-dark" : "") + ".png"), scale: "css" });
  await find.click();
  await search.fill("MSI");
  await search.press("Shift+Enter");
  await expect(field).toBeFocused();
  await field.fill(draft);
  await field.press("Shift+ArrowLeft");
  await field.press("Shift+ArrowLeft");
  const before = await stream.evaluate(el => el.clientHeight);
  await find.click();
  await page.getByRole("option").filter({ hasText: "macOS · DMG" }).click();
  const selected = stream.locator(".agent-turn[data-selected=true]");
  await expect(selected).toContainText("macOS · DMG");
  const back = page.getByRole("button", { name: en ? "Current question" : "当前问题", exact: true });
  await expect(back).toBeInViewport({ ratio: 1 });
  await shot("reading");
  const reading = await stream.evaluate(el => el.clientHeight);
  await info.attach("reading-height", { body: JSON.stringify({ before, reading }), contentType: "application/json" });
  await expect(back).toContainText(state.pending);
  await expect(back).toContainText(note);
  await expect(field).toBeHidden();
  await expect(selected).toBeInViewport({ ratio: 1 });
  expect(await back.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  if (mobile) expect(reading).toBeGreaterThanOrEqual(220);
  const matches = page.locator(".agent-matches");
  await matches.locator(".agent-refine").press("ArrowUp");
  await expect(selected).toContainText("macOS · Windows");
  await expect(back).toBeInViewport({ ratio: 1 });
  const audit = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(audit.violations.map(v => v.id)).toEqual([]);
  if (mobile) await back.tap();
  else await back.press("Enter");
  await expect(field).toBeFocused();
  await expect(field).toHaveValue(draft);
  await expect(page.locator(".agent-quote")).toContainText("Windows · MSI");
  await expect.poll(() => stream.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1);
  expect(await field.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd, el.selectionDirection]))
    .toEqual([draft.length - 2, draft.length, "backward"]);
  await shot("editing");
  await field.press("x");
  await expect(field).toHaveValue(draft.slice(0, -2) + "x");
  expect(state.writes).toEqual([]);
});

test("a folded draft can resume from a quote, a choice or the selected message", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 420 });
  const sent = await openChat(page);
  await page.getByRole("button", { name: "展开对话" }).click();
  const field = page.locator("textarea[name=answer]");
  const search = page.getByRole("combobox");
  const locate = async (query: string, action = "Enter") => {
    await page.getByRole("button", { name: "查找对话" }).click();
    await search.fill(query);
    await search.press(action);
    await expect(search).toHaveCount(0);
  };
  const back = page.getByRole("button", { name: "当前问题", exact: true });
  await locate("项目默认证书", "Shift+Enter");
  await expect(field).toBeFocused();
  await locate("release.yml");
  await expect(back).toContainText(last);
  await expect(back).toHaveAccessibleDescription(/引用/);
  await back.press("Enter");
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("");
  await field.fill(note);
  await locate("release.yml");
  await page.locator(".agent-selection").getByRole("button", { name: "引用", exact: true }).click();
  await expect(field).toBeFocused();
  await expect(page.locator(".agent-quote")).toContainText("release.yml");
  await locate("需要签名吗");
  await expect(back).toContainText(note);
  await page.getByRole("button", { name: "暂不签名" }).press("Enter");
  await expect(field).toBeFocused();
  await expectReply(field, "暂不签名", note);
  await expect(page.locator(".agent-selection")).toHaveCount(0);
  expect(sent).toEqual([]);
  await field.press("Control+Enter");
  await expect.poll(() => sent).toEqual([{ run_id: run, answer: "> 构建 Agent\n> " + first.replace("\n", "\n> ") + "\n\n暂不签名\n" + note }]);
});

test("returning from a draft summary preserves a selection in the middle of a long answer", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 400 });
  const sent = await openChat(page);
  await page.getByRole("button", { name: "展开对话" }).click();
  const field = page.locator("textarea[name=answer]");
  const line = "macOS arm64\n";
  const text = line.repeat(40);
  const pos = line.length * 20;
  await field.fill(text);
  await field.evaluate((el: HTMLTextAreaElement, index) => el.setSelectionRange(index, index), pos);
  await field.press("Shift+ArrowRight");
  const locate = async () => {
    await page.getByRole("button", { name: "查找对话" }).click();
    const search = page.getByRole("combobox");
    await search.fill("release.yml");
    await search.press("Enter");
    await expect(field).toBeHidden();
  };
  await locate();
  await page.keyboard.press("Escape");
  await expect(field).toBeVisible();
  await expect(page.locator(".agent-stream")).toHaveAttribute("role", "region");
  await locate();
  await page.getByRole("button", { name: "当前问题", exact: true }).press("Enter");
  await expect(field).toBeFocused();
  await expect.poll(() => field.evaluate((el: HTMLTextAreaElement) => {
    const y = el.scrollHeight / 2 - el.scrollTop;
    return y > 0 && y < el.clientHeight;
  })).toBe(true);
  await field.press("x");
  await expect(field).toHaveValue(text.slice(0, pos) + "x" + text.slice(pos + 1));
  expect(sent).toEqual([]);
});

test("draft summary keeps the original editor for empty, oversized and unconfirmed answers", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 480 });
  const sent = await openChat(page);
  await page.getByRole("button", { name: "展开对话" }).click();
  const field = page.locator("textarea[name=answer]");
  const find = page.getByRole("button", { name: "查找对话" });
  const locate = async () => {
    await find.click();
    const search = page.getByRole("combobox");
    await search.fill("release.yml");
    await search.press("Enter");
    await expect(page.locator(".agent-selection")).toBeInViewport();
    await expect(field).toBeVisible();
  };
  await locate();
  await page.keyboard.press("Escape");
  await field.fill("草稿".repeat(1500));
  await locate();
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByRole("button", { name: "发送并继续" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await field.fill(note);
  await page.route("**/build-main/clarifications", route => route.fulfill({ json: {} }), { times: 1 });
  await field.press("Control+Enter");
  const review = page.getByRole("button", { name: /未确认送达/ });
  await expect(review).toBeVisible();
  await locate();
  await expect(review).toBeInViewport({ ratio: 1 });
  await expect(field).toHaveValue(note);
  expect(sent).toEqual([]);
});

for (const en of [false, true]) test(`quote a result straight from recap and search (${en ? "en" : "zh"})`, async ({ page }, info) => {
  const mobile = info.project.name === "mobile";
  if (mobile) await page.setViewportSize({ width: 320, height: 500 });
  const state = await openRounds(page, en);
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const field = page.locator("textarea[name=answer]");
  await field.fill("arm64");
  await field.press("Shift+ArrowLeft");
  const find = page.getByRole("button", { name: en ? "Find in chat" : "查找对话" });
  const dialog = page.getByRole("dialog");
  const search = dialog.getByRole("combobox");
  const quote = dialog.getByRole("button", { name: en ? "Quote message" : "引用消息" });
  const shot = (name: string) => page.screenshot({ path: info.outputPath("agent-result-" + name + (en ? "-dark" : "") + ".png"), scale: "css" });
  await find.click();
  await expect(dialog.getByRole("option").filter({ hasText: "Windows · MSI" })).toBeInViewport();
  await expect(dialog).toHaveCSS("opacity", "1");
  await shot("recap");
  const action = quote.nth(1);
  await expect(action).toHaveAccessibleDescription(/Windows · MSI/);
  const box = await action.boundingBox();
  const row = await dialog.getByRole("option").nth(1).boundingBox();
  expect(Math.abs(box!.y + box!.height / 2 - row!.y - row!.height / 2)).toBeLessThanOrEqual(1);
  expect(box!.x).toBeGreaterThanOrEqual(row!.x + row!.width - 1);
  if (mobile) {
    expect(Math.min(box!.height, box!.width)).toBeGreaterThanOrEqual(44);
    await action.tap();
  } else await action.click();
  await expect(dialog).toHaveCount(0);
  const preview = page.locator(".agent-quote");
  await expect(preview).toContainText("Windows · MSI");
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("arm64");
  await expect(page.locator(".agent-selection")).toHaveCount(0);
  await shot("draft");
  await find.click();
  await search.fill("macOS");
  await expect(search).toHaveAttribute("aria-keyshortcuts", /Shift\+Enter/);
  await search.press("ArrowUp");
  await expect(dialog.getByRole("option", { selected: true })).toContainText("macOS · Windows");
  await expect(dialog).toHaveCSS("opacity", "1");
  await shot("matches");
  await search.dispatchEvent("keydown", { key: "Enter", shiftKey: true, isComposing: true });
  await expect(search).toBeFocused();
  await expect(preview).toContainText("Windows · MSI");
  const audit = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(audit.violations.map(v => [v.id, v.nodes.map(n => n.target)])).toEqual([]);
  await search.press("Shift+Enter");
  await expect(field).toBeFocused();
  await expect(preview).toContainText("macOS · Windows");
  await expect(field).toHaveValue("arm64");
  expect(await field.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])).toEqual([4, 5]);
  expect(state.writes).toEqual([]);
});

test("quote from reopened results uses the full answer and rejects oversized replacements", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 480 });
  const state = await openRounds(page, false, { longAnswer: "调试日志".repeat(800) + "末尾符号" });
  const field = page.locator("textarea[name=answer]");
  await field.fill("保留调试符号");
  const find = page.getByRole("button", { name: "查找对话" });
  await find.click();
  const input = page.getByRole("combobox");
  await input.fill("MSI");
  await input.press("Enter");
  await expect(page.locator(".agent-turn[data-selected=true]")).toContainText("Windows · MSI");
  await page.locator(".agent-refine").click();
  await expect(input).toHaveValue("MSI");
  await input.press("Shift+Enter");
  await expect(field).toBeFocused();
  const preview = page.locator(".agent-quote");
  await expect(preview).toContainText("Windows · MSI");
  await find.click();
  await input.fill("末尾符号");
  await input.press("Shift+Enter");
  await expect(page.getByText(/引用后将超过/)).toBeInViewport();
  await expect(page.locator(".agent-turn[data-selected=true] mark").last()).toBeInViewport();
  await expect(preview).toContainText("Windows · MSI");
  await expect(field).toHaveValue("保留调试符号");
  expect(state.writes).toEqual([]);
});

test("read-only search has no quote action or shortcut", async ({ page }) => {
  const state = await openRounds(page, true, { viewer: true });
  await page.getByRole("button", { name: "Find in chat" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("option").first()).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Quote message" })).toHaveCount(0);
  await expect(dialog.getByRole("combobox")).not.toHaveAttribute("aria-keyshortcuts", /Enter/);
  await dialog.getByRole("combobox").press("Shift+Enter");
  await expect(dialog.getByRole("combobox")).toBeFocused();
  await dialog.getByRole("combobox").press("Enter");
  await expect(page.locator(".agent-selection")).toBeVisible();
  await expect(page.locator(".agent-quote, .agent-quote-action")).toHaveCount(0);
  expect(state.writes).toEqual([]);
});

for (const en of [false, true]) test(`answered questions stay with their own replies, separately selectable (${en ? "en" : "zh"})`, async ({ page }, info) => {
  const mobile = info.project.name === "mobile";
  if (mobile) await page.setViewportSize({ width: 320, height: 560 });
  const state = await openRounds(page, en, { consecutive: true });
  const draft = page.locator("textarea[name=answer]");
  await draft.fill(en ? "Both" : "都签名");
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const stream = page.locator(".agent-stream");
  const shot = (name: string) => page.screenshot({ path: info.outputPath("agent-pair-" + name + (en ? "-dark" : "") + ".png"), scale: "css" });
  await expect(page.locator(".agent-question")).toBeInViewport({ ratio: 1 });
  await page.evaluate(() => document.fonts.ready);
  await shot("rounds");
  const pairs = stream.locator(".agent-exchange");
  await expect(pairs).toHaveCount(3);
  await expect(pairs.locator("[data-role=agent] .audit-document")).toHaveText([state.platform, state.question, state.question]);
  await expect(pairs.locator("[data-role=user] .audit-document")).toHaveText(["macOS · Windows", "macOS · DMG", "Windows · MSI"]);
  await expect(pairs.locator(".agent-question, [data-role=supplement]")).toHaveCount(0);
  await expect(pairs.first()).toBeInViewport({ ratio: 1 });
  const goal = stream.locator("[data-role=goal]");
  await expect(goal).toBeInViewport({ ratio: 1 });
  await expect(draft).toBeInViewport({ ratio: 1 });
  const bounds = await pairs.evaluateAll(rows => rows.map(row =>
    Array.from(row.querySelectorAll(".agent-turn"), cell => cell.getBoundingClientRect().toJSON())));
  for (const [prompt, reply] of bounds) {
    expect(Math.abs(reply.top - prompt.top)).toBeLessThan(1);
    expect(prompt.right).toBeLessThanOrEqual(reply.left + 1);
    expect(Math.min(prompt.width, prompt.height, reply.width, reply.height)).toBeGreaterThanOrEqual(44);
  }
  if (mobile) {
    const height = await stream.evaluate(el => el.scrollHeight);
    await info.attach("round-layout", { body: JSON.stringify({ height, bounds }), contentType: "application/json" });
    expect(height).toBeLessThanOrEqual(await stream.evaluate(el => el.clientHeight + 1));
    expect(await goal.evaluate(node => node.clientHeight)).toBeLessThanOrEqual(46);
  }
  await expect(stream.locator(".agent-turn[data-role=supplement]")).toContainText(state.extra);
  expect(await stream.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  const report = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(report.violations.map(v => [v.id, v.nodes.map(node => node.target)])).toEqual([]);
  const pair = pairs.last();
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true,
    value: { writeText: async (text: string) => { document.documentElement.dataset.copied = text; } } }));
  if (await stream.evaluate(el => el.clientWidth >= 976)) {
    for (const text of [state.question, "Windows · MSI"]) {
      await pair.getByText(text, { exact: true }).hover();
      const row = pair.locator(".agent-turn").filter({ hasText: text });
      const copy = row.getByRole("button", { name: en ? "Copy message" : "复制消息" });
      await expect(copy).toBeInViewport({ ratio: 1 });
      const rect = (await copy.boundingBox())!;
      const body = (await row.locator(".audit-document").boundingBox())!;
      if (text === state.question) expect(rect.x + rect.width).toBeLessThanOrEqual(body.x);
      else expect(rect.x).toBeGreaterThanOrEqual(body.x + body.width);
      const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
      await page.mouse.move(x, y, { steps: 12 });
      await page.mouse.click(x, y);
      await expect(page.locator("html")).toHaveAttribute("data-copied", text);
    }
  }
  for (const text of [state.question, "Windows · MSI"]) {
    const message = pair.getByText(text, { exact: true });
    if (mobile) await message.tap();
    else await message.click();
    await expect(pair.locator("[data-selected=true] .audit-document")).toHaveText(text);
    await expect(page.locator(".agent-matches")).toHaveCount(0);
    await page.getByRole("button", { name: en ? "Copy" : "复制", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-copied", text);
  }
  await shot("selected");
  await page.getByRole("button", { name: en ? "Quote" : "引用", exact: true }).click();
  await expect(page.locator(".agent-quote .record-line")).toHaveText("Windows · MSI");
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue(en ? "Both" : "都签名");
  expect(state.writes).toEqual([]);
});

for (const en of [false, true]) test(`quoted supplement keeps the reply beside its label and copies only the source (${en ? "en" : "zh"})`, async ({ page }, info) => {
  const mobile = info.project.name === "mobile";
  if (mobile) await page.setViewportSize({ width: 320, height: 540 });
  const state = await openRounds(page, en, { consecutive: true, viewer: !mobile });
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true,
    value: { writeText: async (text: string) => { document.documentElement.dataset.copied = text; } } }));
  const draft = page.locator("textarea[name=answer]");
  if (mobile) await draft.fill(en ? "Both" : "都签名");
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  await page.evaluate(() => document.fonts.ready);
  const row = page.locator(".agent-turn[data-role=supplement]");
  const trigger = row.locator(".agent-quote-preview button");
  const shot = (name: string) => page.screenshot({ path: info.outputPath(name + (en ? "-dark" : "") + ".png"), scale: "css" });
  await shot("quoted-supplement");
  const layout = await row.evaluate(el => {
    const box = (selector: string) => el.querySelector(selector)!.getBoundingClientRect();
    const label = box(".agent-author"), body = box("p"), quote = box(".agent-quote-preview button");
    return { height: el.clientHeight, overflow: el.scrollWidth - el.clientWidth,
      ordered: quote.bottom <= label.top + 1 && label.right < body.left && label.top < body.bottom && body.top < label.bottom };
  });
  expect(layout.ordered).toBe(true);
  expect(layout.overflow).toBeLessThanOrEqual(1);
  if (mobile) {
    expect(layout.height).toBeLessThanOrEqual(84);
    await expect(page.locator(".agent-stream [data-role=goal]")).toBeInViewport({ ratio: 1 });
    await trigger.tap();
  } else await trigger.press("Enter");
  const dialog = page.getByRole("dialog", { name: en ? "Review quote" : "查看引用" });
  const copy = dialog.getByRole("button", { name: en ? "Copy" : "复制", exact: true });
  await expect(dialog).toHaveAccessibleDescription(en ? "构建 Agent" : "Build agent");
  await expect(copy).toBeInViewport({ ratio: 1 });
  await expect.poll(() => dialog.evaluate(node => node.getAnimations().filter(a => a.playState === "running").length)).toBe(0);
  await shot("quoted-source");
  const controls = await dialog.evaluate(el => {
    const copy = el.querySelector<HTMLButtonElement>(".agent-quote-copy button")!;
    const close = el.querySelector<HTMLButtonElement>(".modal-close")!;
    return { gap: close.offsetLeft - copy.offsetLeft - copy.offsetWidth,
      size: Math.min(copy.offsetWidth, copy.offsetHeight, close.offsetWidth, close.offsetHeight) };
  });
  expect(controls.gap).toBeGreaterThanOrEqual(0);
  if (mobile) {
    expect(controls.size).toBeGreaterThanOrEqual(44);
    await copy.tap();
  } else await copy.press("Enter");
  await expect(page.locator("html")).toHaveAttribute("data-copied", state.quote);
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await expect(row).toHaveAttribute("data-selected", "false");
  if (mobile) await expect(draft).toHaveValue(en ? "Both" : "都签名");
  else await expect(page.locator(".agent-quote-action")).toHaveCount(0);
  expect(state.writes).toEqual([]);
});

test("short replies leave room to swipe either side of a pair", async ({ page, browserName }, info) => {
  await page.setViewportSize({ width: 320, height: 560 });
  const state = await openRounds(page, false, { consecutive: true, longAnswer: "ZIP" });
  await page.getByRole("button", { name: "展开对话" }).click();
  const pair = page.locator(".agent-exchange").nth(1);
  const field = page.locator("textarea[name=answer]");
  await field.fill(note);
  await page.evaluate(() => document.fonts.ready);
  for (const text of [state.question, "ZIP"]) {
    const cell = pair.locator(".agent-turn").filter({ hasText: text });
    if (info.project.name === "mobile" && browserName === "chromium") {
      const start = Math.round((await cell.boundingBox())!.x + 40);
      const distance = Math.min(70, page.viewportSize()!.width - start - 2);
      const gesture = await touchMessage(page, cell);
      await gesture.move(24);
      await gesture.move(distance);
      await expect(cell).toHaveAttribute("data-swiping", "ready");
      await page.screenshot({ path: info.outputPath("swipe-" + (text === "ZIP" ? "answer" : "question") + ".png"), scale: "css" });
      await gesture.release();
    } else {
      await cell.click();
      await page.getByRole("button", { name: "引用", exact: true }).click();
    }
    await expect(page.locator(".agent-quote .record-line")).toHaveText(text);
    await expect(field).toHaveValue(note);
    await expect(field).toBeFocused();
  }
  expect(state.writes).toEqual([]);
});

test("a long single paragraph changes rows without losing its selection", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  const answer = "DesktopClient-arm64-internal-archive-with-dSYM.zip";
  const state = await openRounds(page, false, { consecutive: true, longAnswer: answer });
  await page.getByRole("button", { name: "展开对话" }).click();
  const pair = page.locator(".agent-exchange").nth(1);
  const reply = pair.locator("[data-role=user]");
  const stacked = () => pair.evaluate(el => {
    const [prompt, response] = Array.from(el.querySelectorAll(".agent-turn"), n => n.getBoundingClientRect());
    return response.top >= prompt.bottom - 1;
  });
  await reply.click();
  for (const width of [320, 960, 375]) {
    await page.setViewportSize({ width, height: 720 });
    await expect.poll(stacked).toBe(width < 960);
    expect(await pair.evaluate(n => n.scrollWidth - n.clientWidth)).toBeLessThanOrEqual(1);
    await expect(reply).toHaveAttribute("data-selected", "true");
  }
  await page.getByRole("button", { name: "引用", exact: true }).click();
  await expect(page.locator(".agent-quote .record-line")).toHaveText(answer);
  expect(state.writes).toEqual([]);
});

for (const en of [false, true]) test(`recall earlier answers between long batches of updates (${en ? "en" : "zh"})`, async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 620 });
  const state = await openRounds(page, en);
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const draft = page.locator("textarea[name=answer]");
  await draft.fill(en ? "Use the project certificate" : "使用项目证书");
  await page.locator(".agent-updates summary").last().press("Enter");
  await page.getByRole("button", { name: en ? "Find in chat" : "查找对话" }).click();
  const dialog = page.getByRole("dialog");
  const input = dialog.getByRole("combobox");
  const rows = dialog.getByRole("option");
  const active = dialog.getByRole("option", { selected: true });
  const recap = dialog.getByRole("button", { name: en ? "Q&A" : "问答回顾", exact: true });
  const shot = (name: string) => page.screenshot({ path: info.outputPath("agent-recap-" + name + (en ? "-dark" : "") + ".png"), scale: "css" });
  await expect(input).toBeFocused();
  await expect.poll(() => dialog.evaluate(node => node.getAnimations().filter(a => a.playState === "running").length)).toBe(0);
  await shot("list");
  await expect(rows).toHaveCount(6, { timeout: 1500 });
  await expect(recap).toHaveAttribute("aria-pressed", "true");
  await expect(active).toContainText(state.pending);
  await expect(rows.nth(1)).toContainText(state.question);
  await expect(rows.nth(1)).toContainText("Windows · MSI");
  await expect(rows.nth(2)).toContainText(state.extra);
  await expect(rows.nth(2)).not.toContainText(state.quote);
  await expect(rows.nth(3)).toContainText("macOS · DMG");
  await expect(rows.nth(4)).toContainText(state.platform);
  await expect(rows.last()).toContainText(state.goal);
  await expect(rows.last()).toBeInViewport({ ratio: 1, timeout: 1200 });
  expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  const report = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(report.violations.map(v => [v.id, v.nodes.map(n => n.target)])).toEqual([]);
  await dialog.getByRole("button", { name: en ? "All messages" : "全部消息" }).click();
  await expect(rows).toHaveCount(25);
  await expect(rows.nth(1)).toContainText(state.checks[15].content);
  await recap.click();
  await expect(input).toBeFocused();
  const top = await input.evaluate(node => node.getBoundingClientRect().top);
  await input.fill(state.checks[5].content);
  await expect(rows).toHaveCount(1);
  await expect(recap).toHaveCount(0);
  expect(await input.evaluate(node => node.getBoundingClientRect().top)).toBeCloseTo(top, 0);
  await input.fill(state.quote);
  await expect(rows).toHaveCount(1);
  await expect(active.locator("mark")).toHaveText(state.quote);
  await input.fill(state.question);
  await expect(rows).toHaveCount(2);
  await input.fill("");
  await expect(recap).toHaveAttribute("aria-pressed", "true");
  for (let i = 0; i < 3; i++) await input.press("ArrowDown");
  await expect(active).toContainText("macOS · DMG");
  await input.press("Enter");
  const selected = page.locator(".agent-turn[data-selected=true]");
  await expect(selected).toContainText("macOS · DMG");
  await expect(selected).toBeInViewport({ ratio: 1 });
  const bar = page.locator(".agent-matches");
  await expect(bar.getByRole("status")).toHaveText("4 / 6");
  await shot("located");
  await bar.getByRole("button").last().press("Enter");
  await expect(selected).toContainText(state.extra);
  await bar.getByRole("button").last().press("Enter");
  await expect(selected).toContainText("Windows · MSI");
  await bar.getByRole("button").nth(1).click();
  await expect(active).toContainText("Windows · MSI");
  await expect(active).toBeInViewport({ ratio: 1 });
  await dialog.getByRole("button", { name: en ? "All messages" : "全部消息" }).click();
  await expect(active).toContainText("Windows · MSI");
  await expect(active).toBeInViewport({ ratio: 1 });
  await input.press("ArrowDown");
  await expect(active).toContainText(state.question);
  await shot("all");
  await recap.click();
  await expect(active).toContainText("Windows · MSI");
  await input.press("Escape");
  await expect(bar.getByRole("button").nth(1)).toBeFocused();
  await page.getByRole("button", { name: en ? "Current question" : "当前问题", exact: true }).click();
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue(en ? "Use the project certificate" : "使用项目证书");
  expect(state.writes).toEqual([]);
});

for (const en of [false, true]) test(`browse all messages and return to the same row without losing a draft (${en ? "en" : "zh"})`, async ({ page }, info) => {
  const mobile = info.project.name === "mobile";
  if (mobile) await page.setViewportSize({ width: 320, height: 520 });
  const state = await openRounds(page, en);
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const draft = page.locator("textarea[name=answer]");
  const text = en ? "Use the project certificate" : "使用项目证书";
  await draft.fill(text);
  const all = en ? "All messages" : "全部消息";
  const dialog = page.getByRole("dialog");
  const input = dialog.getByRole("combobox");
  const tab = dialog.getByRole("button", { name: all });
  const shot = (part: string) => page.screenshot({ path: info.outputPath("agent-browse-" + part + (en ? "-dark" : "") + ".png"), scale: "css" });
  await page.getByRole("button", { name: en ? "Find in chat" : "查找对话" }).click();
  await tab.click();
  await dialog.getByRole("option").filter({ hasText: state.checks[7].content }).click();
  const selected = page.locator(".agent-turn[data-selected=true]");
  await expect(selected).toContainText(state.checks[7].content);
  await expect(selected).toBeInViewport({ ratio: 1 });
  await shot("located");
  const bar = page.locator(".agent-selection");
  const list = bar.getByRole("button", { name: all });
  await expect(bar.getByRole("status")).toHaveText("10 / 25", { timeout: 1500 });
  await expect(list).toBeFocused();
  await list.press("ArrowUp");
  await expect(selected).toContainText(state.checks[6].content);
  await list.press("ArrowDown");
  await expect(selected).toContainText(state.checks[7].content);
  await list.press("Shift+ArrowUp");
  await expect(bar.getByRole("status")).toHaveText("10 / 25");
  const newer = bar.getByRole("button", { name: en ? "Newer message" : "较新的消息" });
  if (mobile) await newer.tap();
  else await newer.click();
  await expect(bar.getByRole("status")).toHaveText("9 / 25");
  await expect(selected).toContainText(state.checks[8].content);
  await expect(selected).toBeInViewport({ ratio: 1 });
  expect(await bar.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  if (mobile) expect(await bar.getByRole("button").evaluateAll(items =>
    items.every(el => el.getBoundingClientRect().width >= 44 && el.getBoundingClientRect().height >= 44))).toBe(true);
  await list.click();
  await expect(tab).toHaveAttribute("aria-pressed", "true");
  await expect(input).toBeFocused();
  const active = dialog.getByRole("option", { selected: true });
  await expect(active).toContainText(state.checks[8].content);
  await expect(active).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByRole("option").filter({ hasText: state.checks[7].content })).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByRole("option").filter({ hasText: state.checks[9].content })).toBeInViewport({ ratio: 1 });
  await shot("return");
  await input.press("ArrowDown");
  await expect(active).toContainText(state.checks[7].content);
  await input.press("Escape");
  await expect(list).toBeFocused();
  await expect(selected).toContainText(state.checks[8].content);
  await list.press("Enter");
  await dialog.getByRole("option").last().click();
  await expect(selected).toContainText(state.goal);
  await expect(bar.getByRole("status")).toHaveText("25 / 25");
  await page.getByRole("button", { name: en ? "Current question" : "当前问题", exact: true }).click();
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue(text);
  expect(state.writes).toEqual([]);
});

test("read-only chat keeps the reviewed reply visible above the keyboard and copies the original quote", async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 680 });
  const state = await openRounds(page, false, { viewer: true });
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true,
    value: { writeText: async (text: string) => { document.documentElement.dataset.copied = text; } } }));
  const find = page.getByRole("button", { name: "查找对话" });
  await find.click();
  const input = page.getByRole("combobox");
  await input.press("ArrowDown");
  await input.press("ArrowDown");
  const active = page.getByRole("option", { selected: true });
  await expect(active).toContainText(state.extra);
  const resize = (height: number) => page.evaluate(height => {
    const viewport = window.visualViewport!;
    Object.defineProperty(viewport, "height", { value: height, configurable: true });
    viewport.dispatchEvent(new Event("resize"));
  }, height);
  await resize(300);
  await expect(active).toBeInViewport({ ratio: 1 });
  expect(await active.evaluate(node => node.getBoundingClientRect().bottom)).toBeLessThanOrEqual(300);
  await page.screenshot({ path: info.outputPath("agent-recap-keyboard.png"), scale: "css", clip: { x: 0, y: 0, width: 320, height: 300 } });
  await resize(218);
  await expect(active).toBeInViewport({ ratio: 1, timeout: 1500 });
  await input.press("ArrowDown");
  await expect(active).toContainText("macOS · DMG");
  await expect(active).toBeInViewport({ ratio: 1 });
  const dialog = page.getByRole("dialog", { name: /查找对话/ });
  expect(await dialog.evaluate(panel => {
    const field = panel.querySelector("input")!.getBoundingClientRect();
    const close = panel.querySelector(".modal-close")!.getBoundingClientRect();
    return field.right <= close.left && field.top < close.bottom && field.bottom > close.top &&
      panel.getBoundingClientRect().bottom <= window.visualViewport!.height;
  })).toBe(true);
  await input.fill(state.extra);
  await expect(dialog.locator(".agent-search-count")).toHaveText("1");
  expect(await dialog.locator(".agent-search-count").evaluate(node => {
    const count = node.getBoundingClientRect();
    const field = node.previousElementSibling!.getBoundingClientRect();
    const clear = node.nextElementSibling!.getBoundingClientRect();
    return count.width > 0 && field.right <= count.left && count.right <= clear.left &&
      count.top >= field.top && count.bottom <= field.bottom;
  })).toBe(true);
  await dialog.getByRole("button", { name: "清除搜索" }).click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("");
  await input.press("ArrowDown");
  await input.press("ArrowDown");
  await resize(680);
  await expect(input).toBeFocused();
  await expect(active).toContainText(state.extra);
  await expect(active).toBeInViewport({ ratio: 1 });
  await input.press("Enter");
  const selected = page.locator(".agent-turn[data-selected=true]");
  await expect(selected).toContainText(state.extra);
  await expect(selected).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("button", { name: "引用", exact: true })).toHaveCount(0);
  await page.locator(".agent-selection").getByRole("button", { name: "复制", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-copied", "> Build agent\n> " + state.quote + "\n\n" + state.extra);
  await page.keyboard.press("Escape");
  await expect(find).toBeFocused();
  expect(state.writes).toEqual([]);
});

for (const expanded of [false, true]) test(`long answer opens at the question, then finds the exact line (expanded=${expanded})`, async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 560 });
  const intro = "先构建 Apple 芯片版本。";
  const final = "最后检查签名。";
  const longAnswer = ["> 构建 Agent\n> 请确认需要打包的架构", intro,
    ...Array.from({ length: 30 }, (_, i) => "检查第 " + (i + 1) + " 项依赖。"), final].join("\n\n");
  const state = await openRounds(page, false, { longAnswer });
  if (expanded) await page.getByRole("button", { name: "展开对话" }).click();
  const draft = page.locator("textarea[name=answer]");
  await draft.fill("都签名");
  await page.getByRole("button", { name: "查找对话" }).click();
  await page.getByRole("option").filter({ hasText: intro }).click();
  const pair = page.locator(".agent-exchange").filter({ hasText: intro });
  const prompt = pair.getByText(state.question, { exact: true });
  const bar = page.locator(".agent-reading-bar");
  await page.screenshot({ path: info.outputPath("agent-pair-long-" + expanded + ".png"), scale: "css" });
  await expect(prompt).toBeInViewport({ ratio: 1 });
  expect(await prompt.evaluate(el => el.getBoundingClientRect().top)).toBeGreaterThanOrEqual(
    await bar.evaluate(el => el.getBoundingClientRect().bottom - 1));
  await expect(pair.getByText(intro, { exact: true })).toBeInViewport({ ratio: 1 });
  await pair.locator(".agent-quote-preview button").click();
  await expect(page.getByRole("dialog")).toContainText("请确认需要打包的架构");
  await page.keyboard.press("Escape");
  await expect(pair.locator(".agent-quote-preview button")).toBeFocused();
  await page.locator(".agent-matches button").nth(1).click();
  const search = page.getByRole("combobox");
  await search.fill(final);
  await search.press("Enter");
  await expect(pair.locator("mark")).toHaveText(final);
  await expect(pair.locator("mark")).toBeInViewport({ ratio: 1 });
  if (!expanded) await page.getByRole("button", { name: "取消选择" }).click();
  await page.getByRole("button", { name: "当前问题", exact: true }).click();
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue("都签名");
  expect(state.writes).toEqual([]);
});
