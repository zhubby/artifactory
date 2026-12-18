/**
 * [INPUT]: 依赖待回答的构建快照、提问提案与澄清提交回执。
 * [OUTPUT]: 按视口宽度验证首屏回答、过程页信息收放与 Agent 摘要默认显示、长选项排版、窄屏导航、短对话、历史问答后的同文追问查找、候选键盘导航与短屏收放、改选、长草稿选区与方向、超限定位、只读、跨轮冲突与无障碍。
 * [POS]: 分开核对所选答案和手写说明。构建详情共用回答框的交互回归。使用本地接口夹具。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { build, fixtureAPI, project, workspaceURL } from "./fixtures";
import { expectReply } from "./agent-chat-fixture";
import type { Clarification } from "../../src/lib/types";

const question = "这次要生成哪种安装包？";
const choices = ["DMG 安装包", "ZIP 压缩包", "两种都要"];
const run = "1a999852-7ff0-49aa-b5e3-a9172562d210";

async function open(page: Page, options: { viewer?: boolean; en?: boolean; choices?: string[]; afterFiles?: boolean } = {}) {
  if (options.en) {
    await page.context().addCookies([{ name: "artifactory-locale", value: "en", url: "http://127.0.0.1" }]);
    await page.addInitScript(() => localStorage.setItem("artifactory-theme", "dark"));
  }
  await fixtureAPI(page, options.viewer ? "viewer" : "admin");
  const prompt: Clarification = {
    question: options.afterFiles ? options.en ? "Which **package** should `release.yml` produce?" : "`release.yml` 需要生成哪种**安装包**？"
      : options.en ? "Which package do you need?" : question,
    run_id: run, choices: options.choices ?? choices,
  };
  const snapshot = { ...build, status: "needs_input", jobs: [], clarification: prompt };
  await page.route("**/projects/by-slug/desktop-client/builds/128", route => route.fulfill({ json: snapshot }));
  await page.route("**/builds/build-main/events", route => route.fulfill({
    contentType: "text/event-stream", body: `retry: 600000\nevent: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`,
  }));
  await page.route("**/planning/conversations", route => route.fulfill({ json: { conversations: [
    { run_id: run, generation: 1, started_at: build.created_at, status: "needs_input", model: "fixture" },
  ] } }));
  const proposal = { name: "request_input", proposal_id: "ask" };
  const messages = [
    { kind: "message", payload: { role: "assistant", content: options.en
      ? "I found multiple packaging scripts." : "项目里有两套打包脚本。DMG 方便安装，ZIP 适合直接分发。" } },
    ...(options.afterFiles ? ["package.json", "build.yml"].flatMap(path => [
      { kind: "message", payload: { role: "assistant", content: [{ type: "toolCall", name: "read_file", id: path, arguments: { path } }] } },
      { kind: "message", payload: { role: "toolResult", toolCallId: path, toolName: "read_file", content: "ok" } },
    ]) : []),
    ...(options.afterFiles && options.en ? [{ kind: "message", payload: { role: "assistant", content: prompt.question } }] : []),
    { kind: "proposal_submitted", payload: { ...proposal, arguments: { question: prompt.question, choices: prompt.choices } } },
    { kind: "proposal_result", payload: { ...proposal, result: { accepted: true, needs_input: true } } },
  ];
  await page.route("**/planning/conversations/*/1/messages?*", route => route.fulfill({ json: {
    messages: messages.map((msg, index) => ({ ...msg, sequence: index + 1, created_at: build.created_at })),
    next_cursor: null,
  } }));
  await page.goto(workspaceURL(`/projects/${project.slug}/builds/${build.number}`));
  await expect(page.locator(".build-process .agent-reply")).toContainText(options.afterFiles ? "release.yml" : prompt.question);
  return prompt;
}

for (const en of [false, true]) test(`first screen keeps the question and send button together (${en ? "en" : "zh-CN"})`, async ({ page }, info) => {
  const mobile = page.viewportSize()!.width < 768;
  if (mobile && en) await page.setViewportSize({ width: 320, height: 640 });
  const writes: string[] = [];
  page.on("request", request => {
    if (request.method() === "POST" && request.url().endsWith("/clarifications")) writes.push(request.url());
  });
  const prompt = await open(page, { en, choices: en ? ["DMG", "ZIP", "Both"] : choices });
  const send = page.getByRole("button", { name: en ? "Send and continue" : "发送并继续" });
  const field = page.getByRole("textbox", { name: en ? "Additional information" : "补充说明" });
  const details = page.getByRole("button", { name: en ? /Build info/ : /构建信息/ });
  const meta = page.locator("dl.build-detail-meta");
  await expect(field).toBeEditable();
  await expect(page.getByRole("tab")).toHaveCount(7);
  await expect(page.getByRole("group", { name: en ? "Suggested replies" : "候选答案" })).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath(`agent-entry${en ? "-dark" : ""}.png`), scale: "css" });
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  for (const item of [page.getByText(prompt.question, { exact: true }), field, send]) {
    await expect(item).toBeInViewport({ ratio: 1 });
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  if (mobile) {
    const audit = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
    expect(audit.violations.map(v => [v.id, v.nodes.map(node => node.target)])).toEqual([]);
  }
  await field.fill("arm64");
  await expect(send).toBeEnabled();
  if (mobile) {
    await expect(details).toHaveAttribute("aria-expanded", "false");
    await expect(details).toContainText(build.requested_ref);
    await expect(details).toContainText(build.commit_sha!.slice(0, 8));
    await expect(meta).toBeHidden();
    await details.press("Enter");
    await expect(details).toBeFocused();
    await expect(details).toHaveAttribute("aria-expanded", "true");
    await expect(meta.getByRole("button", { name: en ? "Copy" : "复制" })).toBeVisible();
    await page.screenshot({ path: info.outputPath(`agent-info${en ? "-dark" : ""}.png`), scale: "css" });
  } else {
    await expect(details).toHaveCount(0);
    await expect(meta).toBeVisible();
  }
  await page.getByRole("button", { name: en ? "Agent chat" : "Agent 对话" }).click();
  await expect(details).toHaveAttribute("aria-expanded", "true");
  await expect(meta).toBeVisible();
  await expect(page.locator(".agent-transcript")).toContainText(en ? "multiple packaging scripts" : "两套打包脚本");
  await expect(field).toHaveValue("arm64");
  await expect(field).not.toBeFocused();
  await expect(send).toBeInViewport({ ratio: 1 });
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  await expect(meta).toBeHidden();
  await expect(details).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("tab", { name: en ? "Process" : "过程", exact: true }).click();
  await expect(meta).toBeVisible();
  if (mobile) {
    await details.press("Space");
    await expect(meta).toBeHidden();
    const portrait = page.viewportSize()!;
    await page.setViewportSize({ width: 820, height: 640 });
    await expect(meta).toBeVisible();
    await expect(details).toHaveCount(0);
    await page.setViewportSize(portrait);
    await expect(meta).toBeHidden();
  }
  await expect(field).toHaveValue("arm64");
  expect(writes).toEqual([]);
});

for (const en of [false, true]) test(`compact build navigation keeps Agent in view (${en ? "en" : "zh"})`, async ({ page }, info) => {
  const portrait = { width: 320, height: 560 };
  await page.setViewportSize(portrait);
  const prompt = await open(page, { en, choices: en ? ["DMG", "ZIP", "Both"] : choices });
  const list = page.getByRole("tablist");
  const tabs = list.getByRole("tab");
  const agent = list.getByRole("tab", { name: "Agent", exact: true });
  const screenshot = (name: string) => page.screenshot({
    path: info.outputPath(`agent-nav${name}${en ? "-dark" : ""}.png`), scale: "css",
  });
  const field = page.getByRole("textbox", { name: en ? "Additional information" : "补充说明" });
  await screenshot("");
  await expect(page.getByRole("button", { name: en ? "Send and continue" : "发送并继续" })).toBeInViewport({ ratio: 1 });
  await field.fill("arm64");
  await page.getByRole("button", { name: en ? "Agent chat" : "Agent 对话" }).click();
  await expect(page.locator(".agent-transcript")).toContainText(en ? "multiple packaging scripts" : "两套打包脚本");
  await expect(page.locator(".agent-switch button").first()).toBeFocused();
  await expect(field).toHaveValue("arm64");
  await expect(field).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".agent-question")).toContainText(prompt.question);
  await expect(page.locator(".agent-question")).toBeInViewport({ ratio: 1 });
  await screenshot("-chat");
  await expect(agent).toHaveAttribute("aria-selected", "true");
  await expect(agent).toBeInViewport({ ratio: 1 });
  // 视口包含标签时，固定顶栏仍可能挡住文字。
  expect(await agent.evaluate(node => {
    const { left, top, width } = node.getBoundingClientRect();
    return document.elementFromPoint(left + width / 2, top + 1) === node;
  })).toBe(true);
  const header = await page.locator(".workspace-topbar").evaluate(node => node.getBoundingClientRect().bottom);
  const infoRow = await page.locator(".build-detail-info").boundingBox();
  expect(infoRow!.y + infoRow!.height).toBeLessThanOrEqual(header);
  const boxes = await tabs.evaluateAll(nodes => nodes.map(node => {
    const { y, width, height } = node.getBoundingClientRect();
    return { y, width, height };
  }));
  expect(new Set(boxes.map(box => box.y)).size).toBe(1);
  expect(boxes.every(box => box.width >= 44 && box.height >= 44)).toBe(true);
  if (!en) expect(await list.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  const bar = page.locator(".agent-reading-bar");
  expect(await bar.evaluate(node => node.clientHeight)).toBeLessThanOrEqual(56);
  await page.setViewportSize({ width: 600, height: 560 });
  await expect.poll(() => list.evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0);
  await page.setViewportSize(portrait);
  await expect(agent).toBeInViewport({ ratio: 1 });
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  await page.keyboard.press("Escape");
  await expect(agent).toBeInViewport({ ratio: 1 });
  await agent.press("End");
  await expect(tabs.last()).toBeFocused();
  await expect(tabs.last()).toBeInViewport({ ratio: 1 });
  await tabs.last().press("ArrowLeft");
  await expect(agent).toBeFocused();
  await expect(agent).toBeInViewport({ ratio: 1 });
  await agent.press("Home");
  await expect(tabs.first()).toBeFocused();
  await expect(tabs.first()).toBeInViewport({ ratio: 1 });
  await expect(field).toHaveValue("arm64");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});

for (const en of [false, true]) test(`a question after file reads is one searchable message (${en ? "en" : "zh"})`, async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 600 });
  const prompt = await open(page, { en, afterFiles: true, choices: en ? ["DMG", "ZIP", "Both"] : choices });
  const writes: unknown[] = [];
  await page.route("**/build-main/clarifications", route => {
    writes.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true } });
  });
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true,
    value: { writeText: async (text: string) => { document.documentElement.dataset.copied = text; } } }));
  await page.getByRole("button", { name: en ? "Agent chat" : "Agent 对话" }).click();
  await expect(page.locator(".agent-operations")).toHaveCount(1);
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const stream = page.locator(".agent-stream");
  const group = page.getByRole("group", { name: en ? "Suggested replies" : "候选答案" });
  const keyword = "release.yml";
  await page.screenshot({ path: info.outputPath("agent-followup" + (en ? "-dark" : "") + ".png"), scale: "css" });
  await expect(stream.locator(".agent-turn, .agent-question").filter({ hasText: keyword })).toHaveCount(1);
  const question = stream.locator(".agent-question");
  await expect(question.locator("code")).toHaveText(keyword);
  await expect(question.locator("strong")).toHaveText(en ? "package" : "安装包");
  await expect(question).toBeInViewport({ ratio: 1 });
  await expect(question.locator(".agent-author")).toHaveCSS("position", "absolute");
  if (info.project.name === "mobile") {
    const bounds = await group.getByRole("button").evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height));
    expect(Math.min(...bounds)).toBeGreaterThanOrEqual(44);
    expect(await group.evaluate(node => node.getBoundingClientRect().height)).toBeLessThan(68);
  }
  await expect(group).toHaveAccessibleDescription(prompt.question.replace(/[`*]/g, ""));
  const first = group.getByRole("button").first();
  const field = page.getByRole("textbox", { name: en ? "Additional information" : "补充说明" });
  await field.fill("arm64");
  const width = await first.evaluate(node => node.getBoundingClientRect().width);
  await first.click();
  expect(await first.evaluate(node => node.getBoundingClientRect().width)).toBe(width);
  await expect(page.locator(".agent-selection")).toHaveCount(0);
  await page.getByRole("button", { name: en ? "Find in chat" : "查找对话" }).click();
  await page.getByRole("combobox").fill(keyword);
  await expect(page.getByRole("option")).toHaveCount(1);
  await page.getByRole("combobox").press("Enter");
  await expect(question.locator("mark")).toBeInViewport({ ratio: 1 });
  await page.getByRole("button", { name: en ? "Copy" : "复制", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-copied", prompt.question);
  await page.keyboard.press("Escape");
  await expect(first).toHaveAttribute("aria-pressed", "true");
  const answer = prompt.choices![0] + "\narm64";
  await expectReply(field, prompt.choices![0], "arm64");
  expect(writes).toEqual([]);
  await page.getByRole("button", { name: en ? "Send and continue" : "发送并继续" }).click();
  await expect(stream.locator('[data-role="user"]').last()).toContainText("arm64");
  await expect(stream.locator("code").filter({ hasText: keyword })).toHaveCount(1);
  await expect(group).toHaveCount(0);
  expect(writes).toEqual([{ run_id: run, answer }]);
});

test("history paging stays clear of the current question, suggestions and quoted draft", async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 480 });
  await open(page);
  await page.route("**/planning/conversations/*/1/messages?*", route => {
    const after = Number(new URL(route.request().url()).searchParams.get("after"));
    return route.fulfill({ json: {
      messages: [{ sequence: after + 1, kind: "message", created_at: build.created_at,
        payload: { role: "assistant", content: after ? "已读取打包设置。" : "正在核对脚本。" } }],
      next_cursor: after ? null : 1,
    } });
  });
  await page.getByRole("tab", { name: "Agent", exact: true }).click();
  await page.getByRole("button", { name: "展开对话" }).click();
  const more = page.getByRole("button", { name: "加载更多消息" });
  const prompt = page.locator(".agent-question");
  const group = page.getByRole("group", { name: "候选答案" });
  const input = page.getByRole("textbox", { name: "补充说明" });
  await expect(more).toBeVisible();
  expect(await more.evaluate(node => node.getBoundingClientRect().bottom)).toBeLessThanOrEqual(
    await prompt.evaluate(node => node.getBoundingClientRect().top));
  await input.fill("arm64");
  await group.getByRole("button").first().click();
  await prompt.getByText(question).click();
  await page.getByRole("button", { name: "引用", exact: true }).click();
  await expect(input).toBeFocused();
  await expectReply(input, choices[0], "arm64");
  await more.click();
  await expect(page.locator(".agent-transcript")).toContainText("已读取打包设置");
  await expect(more).toHaveCount(0);
  await expect(prompt).toHaveCount(1);
  await expect(page.locator(".agent-quote .record-line")).toHaveText(question);
  await expectReply(input, choices[0], "arm64");
  await expect(group.getByRole("button").first()).toHaveAttribute("aria-pressed", "true");
});

test("saved question, answer and next identical prompt keep separate message positions", async ({ page }) => {
  const prompt = await open(page, { en: true, afterFiles: true });
  const next = "1a999852-7ff0-49aa-b5e3-a9172562d212";
  const snapshot = { ...build, status: "needs_input", jobs: [], clarification: { ...prompt, run_id: next },
    planning_context: { clarifications: [{ question: { question: prompt.question }, answer: "DMG" }] } };
  await page.route("**/projects/by-slug/desktop-client/builds/128", route => route.fulfill({ json: snapshot }));
  await page.route("**/builds/build-main/events", route => route.fulfill({
    contentType: "text/event-stream", body: `retry: 600000\nevent: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`,
  }));
  await page.reload();
  await page.getByRole("tab", { name: "Agent", exact: true }).click();
  const thread = page.locator(".agent-transcript");
  await expect(thread.locator(".agent-operations")).toHaveCount(1);
  await expect(thread.locator("code").filter({ hasText: "release.yml" })).toHaveCount(2);
  await expect(thread.locator('.agent-exchange [data-role="user"]')).toContainText("DMG");
  await expect(thread.locator(".agent-exchange + .agent-question")).toContainText("release.yml");
  await page.getByRole("button", { name: "Find in chat" }).click();
  await page.getByRole("combobox").fill("release.yml");
  await expect(page.getByRole("option")).toHaveCount(2);
  await page.getByRole("combobox").press("Enter");
  await expect(thread.locator(".agent-question mark")).toBeVisible();
  await page.locator(".agent-matches button").first().press("Enter");
  await expect(thread.locator(".agent-question mark")).toHaveCount(0);
  await expect(thread.locator("mark")).toHaveText("release.yml");
});

test("choices keep typed notes, replace only the selected line and wait for confirmation", async ({ page }, info) => {
  await open(page);
  const sent: unknown[] = [];
  await page.route("**/build-main/clarifications", route => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true } });
  });
  const input = page.getByRole("textbox", { name: "补充说明" });
  const send = page.getByRole("button", { name: "发送并继续", exact: true });
  const group = page.getByRole("group", { name: "候选答案" });
  const first = group.getByRole("button", { name: choices[0] });
  const second = group.getByRole("button", { name: choices[1] });
  const note = "保留调试符号，方便定位问题。";
  await expect(group).toHaveAccessibleDescription(question);
  await expect(group.getByRole("button", { pressed: true })).toHaveCount(0);
  await expect(send).toBeDisabled();
  await input.fill(note);
  await first.press("Enter");
  await expect(input).toBeFocused();
  await expectReply(input, choices[0], note);
  await page.getByRole("button", { name: "Agent 对话" }).click();
  await expect(page.locator(".agent-transcript")).toContainText("两套打包脚本");
  await expect(page.locator(".agent-transcript .agent-action")).toHaveCount(0);
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await second.click();
  await expectReply(input, choices[1], note);
  await second.click();
  await expect(input).toHaveValue(note);
  await first.click();
  await page.getByRole("button", { name: "展开对话" }).click();
  await expect(send).toBeInViewport();
  await expect(group).toBeInViewport();
  const replyEnd = await page.locator(".agent-transcript").getByText(/两套打包脚本/).evaluate(node => node.getBoundingClientRect().bottom);
  const promptTop = await page.locator(".agent-question p").evaluate(node => node.getBoundingClientRect().top);
  expect(promptTop - replyEnd).toBeLessThanOrEqual(24);
  const optionsEnd = await group.evaluate(node => node.getBoundingClientRect().bottom);
  const formTop = await input.evaluate(node => node.getBoundingClientRect().top);
  expect(formTop - optionsEnd).toBeLessThanOrEqual(16);
  await page.screenshot({ path: info.outputPath("agent-choices.png"), scale: "css" });
  const audit = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(audit.violations.map(v => [v.id, v.nodes.map(node => node.target)])).toEqual([]);
  await input.fill("用内部版本号命名");
  await expectReply(input, choices[0], "用内部版本号命名");
  await second.click();
  await expectReply(input, choices[1], "用内部版本号命名");
  await second.click();
  await page.keyboard.press("Escape");
  await page.getByRole("tab", { name: "计划", exact: true }).click();
  await expect(input).toHaveValue("用内部版本号命名");
  await input.fill("");
  await first.click();
  await expectReply(input, choices[0]);
  expect(sent).toEqual([]);
  await send.click();
  await expect(page.locator(".agent-sent")).toContainText(choices[0]);
  await expect(group).toHaveCount(0);
  expect(sent).toEqual([{ run_id: run, answer: choices[0] }]);
});

for (const en of [false, true]) test(`long answers stay aligned and keyboard navigation keeps the choice visible (${en ? "en" : "zh"})`, async ({ page }, info) => {
  const mobile = page.viewportSize()!.width < 768;
  if (mobile) await page.setViewportSize({ width: 320, height: 420 });
  const options = en ? ["Signed DMG with debug symbols", "ZIP for internal testing", "Universal DMG for Intel and Apple silicon", "App bundle only"]
    : ["仅生成适用于 Apple 芯片的签名安装包", "仅生成 Intel 版本的安装包", "通用安装包，兼容两种芯片", "两种架构分别打包并保留调试符号"];
  await open(page, { en, choices: options });
  await page.getByRole("button", { name: en ? "Agent chat" : "Agent 对话" }).click();
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const group = page.locator(".agent-choices");
  const buttons = group.getByRole("button");
  const input = page.getByRole("textbox", { name: en ? "Additional information" : "补充说明" });
  const send = page.getByRole("button", { name: en ? "Send and continue" : "发送并继续" });
  const shot = (name: string) => page.screenshot({ path: info.outputPath("agent-options-" + name + (en ? "-dark" : "") + ".png"), scale: "css" });
  await expect(group).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await shot("start");
  const widths = await buttons.evaluateAll(items => items.map(item => item.clientWidth));
  await buttons.first().click();
  await expectReply(input, options[0]);
  await shot("selected");
  await expect(send).toBeInViewport({ ratio: 1 });
  if (mobile) {
    await expect(page.locator(".agent-question p")).toBeInViewport({ ratio: 1 });
    await page.getByRole("button", { name: en ? "Change answer" : "改选" }).press("Enter");
    await expect(buttons.first()).toBeInViewport({ ratio: 1 });
  }
  expect(new Set(widths).size).toBe(1);
  const rows = await buttons.evaluateAll(items => items.map(item => item.getBoundingClientRect().y));
  expect(new Set(rows).size).toBe(mobile ? 4 : 2);
  await buttons.first().press("ArrowDown");
  await expect(buttons.nth(mobile ? 1 : 2)).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(buttons.first()).toBeFocused();
  await page.keyboard.press("End");
  await expect(buttons.last()).toBeFocused();
  await expect(buttons.last()).toBeInViewport({ ratio: 1 });
  await expectReply(input, options[0]);
  await page.keyboard.press("Home");
  await expect(buttons.first()).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(buttons.nth(1)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(input).toBeFocused();
  await expectReply(input, options[1]);
  await expect(group.locator("button").nth(1)).toHaveAttribute("aria-pressed", "true");
  await expect(send).toBeEnabled();
});

test("a short chat follows keyboard focus through tall answers without submitting", async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 360 });
  const options = ["Apple 芯片", "Intel 芯片", "通用架构", "分架构"].map(tag =>
    tag + "安装包，保留调试符号并附带校验文件，使用项目默认的签名和公证配置");
  await open(page, { choices: options });
  const sent: unknown[] = [];
  await page.route("**/build-main/clarifications", route => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true } });
  });
  await page.getByRole("button", { name: "Agent 对话" }).click();
  await page.getByRole("button", { name: "展开对话" }).click();
  const group = page.locator(".agent-choices");
  const buttons = group.getByRole("button");
  const input = page.getByRole("textbox", { name: "补充说明" });
  const send = page.getByRole("button", { name: "发送并继续" });
  await input.fill("保留日志");
  await page.getByRole("button", { name: "查看 4 个选项" }).press("Enter");
  await buttons.last().press("ArrowRight");
  await expect(buttons.first()).toBeFocused();
  await expect(buttons.first()).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("ArrowLeft");
  await expect(buttons.last()).toBeFocused();
  await expect(buttons.last()).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("ArrowUp");
  await expect(buttons.nth(2)).toBeFocused();
  await expect(buttons.nth(2)).toBeInViewport({ ratio: 1 });
  await expect(input).toHaveValue("保留日志");
  await page.keyboard.press("Space");
  await expect(input).toBeFocused();
  await expectReply(input, options[2], "保留日志");
  await expect(send).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath("agent-options-short.png"), scale: "css" });
  await expect.poll(() => input.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeLessThanOrEqual(1);
  expect(sent).toEqual([]);
  await send.click();
  await expect.poll(() => sent).toEqual([{ run_id: run, answer: options[2] + "\n保留日志" }]);
});

for (const en of [false, true]) test(`the selected answer makes room for its question when the keyboard opens (${en ? "en" : "zh"})`, async ({ page, browserName }, info) => {
  await page.setViewportSize({ width: 320, height: 780 });
  const options = ["Apple", "Intel", "Universal", "ARM"].map(tag => tag + (en
    ? " build with signed packages, debug symbols and checksums" : " 版本，附带校验文件，使用项目默认的签名和公证配置"));
  const prompt = await open(page, { en, choices: options });
  const sent: unknown[] = [];
  await page.route("**/build-main/clarifications", route => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true } });
  });
  await page.getByRole("button", { name: en ? "Agent chat" : "Agent 对话" }).click();
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const input = page.locator('textarea[name="answer"]');
  const buttons = page.locator(".agent-choices").getByRole("button");
  const send = page.getByRole("button", { name: en ? "Send and continue" : "发送并继续" });
  const change = page.getByRole("button", { name: en ? "Change answer" : "改选" });
  const note = en ? "Keep logs" : "保留日志";
  await input.fill(note);
  await input.press("Shift+ArrowLeft");
  await buttons.first().press("Enter");
  await expect(input).toBeFocused();
  await expect(buttons).toHaveCount(4);
  await page.setViewportSize({ width: 320, height: 360 });
  await page.evaluate(() => document.fonts.ready);
  const shot = (name: string) => page.screenshot({ path: info.outputPath("agent-choice-" + name + (en ? "-dark" : "") + ".png"), scale: "css" });
  await shot("focus");
  await expect(page.locator(".agent-question p")).toBeInViewport({ ratio: 1 });
  await expect(change).toBeInViewport({ ratio: 1 });
  await expect(change).toHaveAccessibleDescription(options[0]);
  await expect(input).toBeFocused();
  await expect(send).toBeInViewport({ ratio: 1 });
  await expect.poll(() => input.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1);
  const report = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(report.violations.map(v => v.nodes.map(n => [n.target, n.failureSummary]))).toEqual([]);
  const previous = browserName === "webkit" ? "Alt+Shift+Tab" : "Shift+Tab";
  await input.press(previous);
  await expect(change).toBeFocused();
  await page.keyboard.press(previous);
  await expect(page.locator(".agent-choices :focus")).toHaveCount(0);
  await change.press("Enter");
  await expect(buttons.first()).toBeFocused();
  await expect(buttons.first()).toBeInViewport({ ratio: 1 });
  await buttons.first().press("Escape");
  await expect(change).toBeFocused();
  await change.click();
  await expect(buttons.first()).toBeFocused();
  await buttons.first().press("ArrowDown");
  await page.keyboard.press("Enter");
  await expectReply(input, options[1], note);
  await expect(input).toBeFocused();
  await expect(change).toHaveAccessibleDescription(options[1]);
  await expect(page.locator(".agent-question p")).toHaveText(prompt.question);
  await shot("changed");
  expect(await input.evaluate((el: HTMLTextAreaElement) => [el.value.slice(el.selectionStart, el.selectionEnd), el.selectionDirection])).toEqual([note.slice(-1), "backward"]);
  await page.setViewportSize({ width: 320, height: 780 });
  await expect(buttons.nth(1)).toHaveAttribute("aria-pressed", "true");
  await expect(change).toHaveCount(0);
  expect(sent).toEqual([]);
  await send.click();
  await expect.poll(() => sent).toEqual([{ run_id: run, answer: options[1] + "\n" + note }]);
});

test("changing answers keeps the active end of a backward selection visible", async ({ page }, info) => {
  await open(page);
  await page.getByRole("button", { name: "Agent 对话" }).click();
  await page.getByRole("button", { name: "展开对话" }).click();
  const input = page.locator('textarea[name="answer"]');
  const rows = Array.from({ length: 48 }, (_, i) => "desktop-" + (i + 1) + ".dmg");
  const note = rows.join("\n");
  const selected = rows[18];
  await input.fill(note);
  await input.evaluate((node: HTMLTextAreaElement, text) => {
    const start = node.value.indexOf(text);
    node.setSelectionRange(start, start + text.length, "backward");
    node.scrollTop = node.scrollHeight * 18 / 48;
  }, selected);
  const buttons = page.locator(".agent-choices").getByRole("button");
  for (const [index, button] of [buttons.first(), buttons.last(), buttons.last()].entries()) {
    await button.click();
    const range = await input.evaluate((node: HTMLTextAreaElement) => {
      const line = node.value.slice(0, node.selectionStart).split("\n").length - 1;
      const y = line * parseFloat(getComputedStyle(node).lineHeight) + parseFloat(getComputedStyle(node).paddingTop) - node.scrollTop;
      return { direction: node.selectionDirection, text: node.value.slice(node.selectionStart, node.selectionEnd), visible: y >= 0 && y + 24 <= node.clientHeight };
    });
    if (!index) await page.screenshot({ path: info.outputPath("agent-options-note.png"), scale: "css" });
    expect(range).toEqual({ direction: "backward", text: selected, visible: true });
  }
  await expect(input).toHaveValue(note);
});

test("choices stay readable at 320px and support custom replies in dark mode", async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 640 });
  const options = ["DesktopClient-arm64-internal-archive-with-symbols", "DMG for manual installation", "Both formats", "App bundle only"];
  await open(page, { en: true, choices: options });
  await page.getByRole("tab", { name: "Agent", exact: true }).click();
  await page.getByRole("button", { name: "Expand chat" }).click();
  const group = page.getByRole("group", { name: "Suggested replies" });
  await expect(group.getByRole("button")).toHaveCount(4);
  await expect(page.locator(".agent-transcript")).toContainText("multiple packaging scripts");
  await expect(page.getByRole("button", { name: "Send and continue" })).toBeInViewport();
  for (const target of [group, page.locator(".agent-stream"), page.locator("html")]) {
    expect(await target.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  }
  await page.screenshot({ path: info.outputPath("agent-choices-dark.png"), scale: "css" });
  const input = page.getByRole("textbox", { name: "Additional information" });
  await input.fill("x".repeat(8000));
  await group.getByRole("button").first().click();
  await expect(input).toHaveAttribute("aria-invalid", "true");
  await group.getByRole("button").first().click();
  await expect(input).toHaveValue("x".repeat(8000));
  await expect(input).toHaveAttribute("aria-invalid", "false");
});

test("short questions share space with the draft and grow into a scrolling history", async ({ page }, info) => {
  const en = info.project.name === "tablet";
  const mobile = info.project.name === "mobile";
  if (mobile) await page.setViewportSize({ width: 320, height: 670 });
  await open(page, { en, choices: en ? ["DMG", "ZIP", "Both"] : choices });
  await page.getByRole("button", { name: en ? "Agent chat" : "Agent 对话" }).click();
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const field = page.getByRole("textbox", { name: en ? "Additional information" : "补充说明" });
  const group = page.locator(".agent-choices");
  const buttons = group.getByRole("button");
  const frames = () => buttons.evaluateAll(items => items.map(item => [item.clientWidth, item.clientHeight]));
  const history = page.locator(".agent-stream");
  await expect(history.locator(".agent-question")).toBeVisible();
  await field.fill(en ? "Keep the dSYM files." : "保留调试符号，方便定位问题。");
  await page.evaluate(() => document.fonts.ready);
  const before = await frames();
  await buttons.first().click();
  await expect(buttons.first()).toHaveAttribute("aria-pressed", "true");
  await page.screenshot({ path: info.outputPath("agent-balance.png"), scale: "css", animations: "disabled" });
  expect(await frames()).toEqual(before);
  const space = await page.locator(".planning-audit").evaluate(node => {
    const rect = (selector: string) => node.querySelector(selector)!.getBoundingClientRect();
    return {
      above: rect(".agent-turn").top - rect(".agent-reading-bar").bottom,
      below: innerHeight - rect(".agent-reply form").bottom,
    };
  });
  expect(Math.abs(space.above - space.below)).toBeLessThan(48);
  await expect(group).toBeInViewport({ ratio: 1 });
  await expect(field).toBeInViewport({ ratio: 1 });
  const send = page.getByRole("button", { name: en ? "Send and continue" : "发送并继续" });
  await page.setViewportSize({ width: 320, height: 350 });
  await field.fill("检查安装目录和签名。\n".repeat(12));
  await expect.poll(() => history.evaluate(node => node.scrollHeight - node.clientHeight)).toBeGreaterThan(0);
  await expect.poll(() => history.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight)).toBeLessThanOrEqual(1);
  await expect(send).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBeLessThanOrEqual(1);
});

test("choosing, changing and clearing a reply keep the caret in a handwritten note", async ({ page }) => {
  await open(page);
  const input = page.getByRole("textbox", { name: "补充说明" });
  const group = page.locator(".agent-choices");
  const note = "签名后，保留调试符号。\n再输出校验和。";
  await input.fill(note);
  const range = () => input.evaluate((field: HTMLTextAreaElement) => [field.selectionStart, field.selectionEnd]);
  await input.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(4, 10));
  await group.getByRole("button").first().click();
  expect(await range()).toEqual([4, 10]);
  await page.getByRole("button", { name: "Agent 对话" }).click();
  await group.getByRole("button").last().press("Enter");
  await expect(input).toBeFocused();
  expect(await input.evaluate((f: HTMLTextAreaElement) => f.value.slice(f.selectionStart, f.selectionEnd))).toBe("保留调试符号");
  await group.getByRole("button").last().press("Space");
  await expect(input).toHaveValue(note);
  expect(await range()).toEqual([4, 10]);
  await input.press("ArrowRight");
  await group.getByRole("button").first().press("Enter");
  await input.press("x");
  await expectReply(input, choices[0], note.slice(0, 10) + "x" + note.slice(10));
});

for (const en of [false, true]) test(`long draft expands only on overflow and keeps the original selection (${en ? "en" : "zh"})`, async ({ page }, info) => {
  const mobile = info.project.name === "mobile";
  if (mobile) await page.setViewportSize({ width: 320, height: 600 });
  const sent: string[] = [];
  await open(page, { en });
  await page.route("**/build-main/clarifications", route => {
    sent.push(route.request().postDataJSON().answer);
    return route.fulfill({ json: { ok: true } });
  });
  await page.getByRole("button", { name: en ? "Agent chat" : "Agent 对话" }).click();
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const input = page.locator('textarea[name="answer"]');
  const expand = page.getByRole("button", { name: en ? "Expand draft" : "展开草稿" });
  const text = (en ? "Keep debug symbols for the following packages." : "下列安装包都要保留调试符号。") + "\n" +
    Array.from({ length: 25 }, (_, i) => `desktop-arm64-${i + 1}.dmg`).join("\n");
  await input.fill("arm64");
  await expect(expand).toHaveCount(0);
  await input.fill(text);
  await input.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(0, 4));
  const suffix = en ? "-dark" : "";
  await page.screenshot({ path: info.outputPath("agent-long-draft" + suffix + ".png"), scale: "css" });
  await expect(expand).toBeInViewport({ ratio: 1 });
  const send = page.locator(".agent-reply button[type=submit]");
  expect(await expand.evaluate(node => node.getBoundingClientRect().bottom)).toBeLessThanOrEqual(
    await send.evaluate(node => node.getBoundingClientRect().top));
  if (mobile) expect(await input.evaluate(node => node.clientWidth)).toBeGreaterThan(220);
  await expand.click();
  const dialog = page.getByRole("dialog", { name: en ? "Edit draft" : "编辑草稿" });
  const editor = dialog.getByRole("textbox");
  await expect(editor).toBeFocused();
  expect(await editor.evaluate((field: HTMLTextAreaElement) => [field.selectionStart, field.selectionEnd])).toEqual([0, 4]);
  expect(await editor.evaluate(node => node.clientHeight)).toBeGreaterThan(await input.evaluate(node => node.clientHeight));
  await page.screenshot({ path: info.outputPath("agent-edit-draft" + suffix + ".png"), scale: "css" });
  const audit = await new AxeBuilder({ page }).include('[role="dialog"]').withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(audit.violations.map(v => [v.id, v.nodes.map(node => node.target)])).toEqual([]);
  await editor.press("x");
  await editor.press("Control+Enter");
  await expect(editor).toHaveValue("x" + text.slice(4));
  await editor.press("Escape");
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("x" + text.slice(4));
  expect(await input.evaluate((field: HTMLTextAreaElement) => field.selectionStart)).toBe(1);
  await expand.click();
  await editor.fill("arm64");
  await dialog.getByRole("button", { name: en ? "Done" : "完成编辑" }).click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("arm64");
  await expect(expand).toHaveCount(0);
  expect(sent).toEqual([]);
  await input.press("Control+Enter");
  await expect.poll(() => sent).toEqual(["arm64"]);
});

test("over-limit draft selects whole graphemes after accounting for a quoted reply", async ({ page }, info) => {
  await open(page);
  const sent: string[] = [];
  await page.route("**/build-main/clarifications", route => {
    sent.push(route.request().postDataJSON().answer);
    return route.fulfill({ json: { ok: true } });
  });
  await page.getByRole("button", { name: "Agent 对话" }).click();
  await page.getByRole("button", { name: "展开对话" }).click();
  await page.locator(".agent-question p").click();
  await page.getByRole("button", { name: "引用", exact: true }).click();
  const input = page.locator('textarea[name="answer"]');
  const prefix = "> 构建 Agent\n> " + question + "\n\n";
  const allowed = 8000 - new TextEncoder().encode(prefix).length;
  const kept = "a".repeat(allowed - 4);
  const tail = "👩‍💻中文";
  const excess = new TextEncoder().encode(tail).length - 4;
  await input.fill(kept + tail);
  const status = page.locator(".agent-reply footer [role=status]");
  await expect(status).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath("agent-overflow.png"), scale: "css" });
  expect(await status.evaluate(node => node.clientHeight)).toBeLessThanOrEqual(36);
  await expect(page.getByRole("button", { name: "发送并继续" })).toBeDisabled();
  await expect(page.locator(".agent-reply footer")).toContainText(`超出 ${excess} 字节`);
  await page.getByRole("button", { name: "展开草稿" }).click();
  const dialog = page.getByRole("dialog", { name: "编辑草稿" });
  const editor = dialog.getByRole("textbox");
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 360 });
  const select = dialog.getByRole("button", { name: "选中超出部分" });
  await expect(select).toBeInViewport({ ratio: 1 });
  await select.click();
  await expect(editor).toBeFocused();
  expect(await editor.evaluate((f: HTMLTextAreaElement) => f.value.slice(f.selectionStart, f.selectionEnd))).toBe(tail);
  await expect(editor).toHaveValue(kept + tail);
  await page.screenshot({ path: info.outputPath("agent-excess.png"), scale: "css" });
  await editor.press("Backspace");
  await editor.pressSequentially("abcd");
  await expect(dialog).toContainText("8,000 / 8,000");
  await expect(select).toHaveCount(0);
  await dialog.getByRole("button", { name: "完成编辑" }).click();
  await expect(input).toBeFocused();
  await expect(input).toHaveAttribute("aria-invalid", "false");
  expect(sent).toEqual([]);
  await input.press("Control+Enter");
  await expect.poll(() => sent).toEqual([prefix + kept + "abcd"]);
});

test("the expanded draft follows the visible keyboard area and returns to the selected line", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 760 });
  await open(page, { en: true });
  const field = page.locator('textarea[name="answer"]');
  await field.fill("Sign the installer and check the application archive.\n".repeat(28));
  await page.getByRole("button", { name: "Expand draft" }).click();
  const dialog = page.getByRole("dialog", { name: "Edit draft" });
  const editor = dialog.getByRole("textbox");
  await expect(editor).toBeFocused();
  await page.evaluate(() => {
    const viewport = window.visualViewport!;
    Object.defineProperty(viewport, "height", { value: 324, configurable: true });
    Object.defineProperty(viewport, "offsetTop", { value: 45, configurable: true });
    viewport.dispatchEvent(new Event("resize"));
  });
  const done = dialog.getByRole("button", { name: "Done" });
  await expect.poll(() => done.evaluate(node => node.getBoundingClientRect().bottom)).toBeLessThanOrEqual(369);
  expect(await dialog.evaluate(node => node.getBoundingClientRect().top)).toBeGreaterThanOrEqual(45);
  await expect.poll(() => editor.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeLessThanOrEqual(1);
  await editor.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(0, 0));
  await editor.press("Shift+ArrowRight");
  expect(await editor.evaluate((input: HTMLTextAreaElement) => [input.selectionStart, input.selectionEnd])).toEqual([0, 1]);
  await done.click();
  await expect(field).toBeFocused();
  expect(await field.evaluate((input: HTMLTextAreaElement) => [input.selectionStart, input.selectionEnd])).toEqual([0, 1]);
  await expect.poll(() => field.evaluate(node => node.scrollTop)).toBeLessThanOrEqual(1);
});

test("a selection in the middle of a long draft survives a tab switch", async ({ page }) => {
  await open(page, { en: true });
  const field = page.locator('textarea[name="answer"]');
  const line = "package.zip\n";
  const middle = line.length * 30;
  await field.fill(line.repeat(60));
  await page.getByRole("button", { name: "Expand draft" }).click();
  const editor = page.getByRole("dialog").getByRole("textbox");
  await editor.evaluate((input: HTMLTextAreaElement, pos) => input.setSelectionRange(pos, pos), middle);
  await editor.press("Shift+ArrowLeft");
  await editor.press("Escape");
  await expect(field).toBeFocused();
  await page.getByRole("tab", { name: "Plan", exact: true }).click();
  const position = await field.evaluate((input: HTMLTextAreaElement) => ({
    start: input.selectionStart, end: input.selectionEnd, direction: input.selectionDirection,
    line: input.scrollHeight / 2 - input.scrollTop, height: input.clientHeight,
  }));
  expect(position).toMatchObject({ start: middle - 1, end: middle, direction: "backward" });
  expect(position.line).toBeGreaterThan(0);
  expect(position.line).toBeLessThan(position.height);
});

test("a later run with the same question discards old choices after a conflict", async ({ page }) => {
  const prompt = await open(page);
  const changed = "1a999852-7ff0-49aa-b5e3-a9172562d211";
  const sent: unknown[] = [];
  await page.route("**/build-main/clarifications", route => {
    sent.push(route.request().postDataJSON());
    prompt.run_id = changed;
    prompt.choices = ["仅应用", "附带说明"];
    return route.fulfill({ status: 409, json: { error: "planning question changed" } });
  });
  await page.getByRole("button", { name: choices[0] }).click();
  await page.getByRole("button", { name: "发送并继续" }).click();
  await expect(page.getByRole("button", { name: "附带说明" })).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByRole("textbox", { name: "补充说明" })).toHaveValue("");
  await expect(page.getByRole("button", { name: "发送并继续" })).toBeDisabled();
  expect(sent).toEqual([{ run_id: run, answer: choices[0] }]);
});

test("viewers see suggestions as text and retain the original audit proposal", async ({ page }) => {
  await open(page, { viewer: true });
  await page.getByRole("button", { name: "Agent 对话" }).click();
  const group = page.getByRole("group", { name: "候选答案" });
  await expect(group).toContainText(choices[1]);
  await expect(group.getByRole("button")).toHaveCount(0);
  await expect(page.locator('textarea[name="answer"]')).toHaveCount(0);
  await page.getByRole("button", { name: "操作记录", exact: true }).click();
  await expect(page.locator(".audit-workspace")).toContainText("提出信息问题");
});
