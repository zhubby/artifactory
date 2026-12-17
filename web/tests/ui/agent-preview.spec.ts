/**
 * [INPUT]: 依赖 agent-chat-fixture 的可控时钟、活动规划轮次和带预览正文的分页。
 * [OUTPUT]: 验证首字输入、收起草稿与引文、提交到回执的布局与刷新、连续回复的查找、文件组导航与追加后的续读、长代码接续、相似消息展开后的短屏回读、焦点、换代、断线恢复和只读权限。
 * [POS]: 与 Worker 和协调器测试共用预览契约。草稿用例完成后先关闭轮询页面，再释放模拟路由。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { build } from "./fixtures";
import { finish, openPreview, start } from "./agent-chat-fixture";

const fileList = ["apps/desktop/config/production/signing/package.json", "apps/cli/config/production/signing/package.json",
  "scripts\\packaging\\windows\\installer.yaml", "Cargo.toml",
  ...Array.from({ length: 18 }, (_, i) => `platforms/desktop/releases/macos-arm64/target-${i}.json`)];

for (const expanded of [true, false]) test(`reading a long file group holds the first actions through live replies (expanded=${expanded})`, async ({ page }, info) => {
  if (!expanded) {
    if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 640 });
    await page.context().addCookies([{ name: "artifactory-locale", value: "en", url: "http://127.0.0.1" }]);
    await page.addInitScript(() => localStorage.setItem("artifactory-theme", "dark"));
  }
  const { state, events } = await openPreview(page, 32, false, !expanded);
  const draft = page.getByRole("textbox", { name: expanded ? "补充要求" : "Add requirements" });
  if (expanded) await page.getByRole("button", { name: "展开对话" }).click();
  await draft.fill("arm64");
  state.complete = true;
  state.finalText = expanded ? "我会核对签名配置和各平台的打包脚本。" : "Checking the signing and packaging settings.";
  state.preview = undefined;
  state.files = fileList;
  await page.clock.fastForward(1100);
  const group = page.locator(".agent-operations");
  const summary = group.locator("summary");
  const rows = group.locator(".agent-action");
  await expect(summary).toContainText("22");
  await summary.press("Enter");
  await expect(rows.first()).toBeVisible();
  const suffix = expanded ? "" : "-inline";
  await expect(rows.nth(2)).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath("agent-files" + suffix + ".png"), scale: "css" });
  const y = () => rows.first().evaluate(node => node.getBoundingClientRect().top);
  const top = await y();
  const preview = expanded ? "已找到签名配置。" : "Signing configuration found.";
  state.preview = { text: preview, revision: 3 };
  await page.clock.fastForward(1100);
  await expect(page.locator(".agent-preview")).toContainText(preview);
  await page.screenshot({ path: info.outputPath("agent-files-update" + suffix + ".png"), scale: "css" });
  expect(await y()).toBeCloseTo(top, 0);
  await expect(summary).toBeFocused();
  await expect(rows.first()).toHaveAccessibleName(/(读取文件|Read file).*apps\/desktop\/config\/production\/signing\/package.json/);
  await expect(rows.first().locator("bdi").first()).toHaveText("package.json");
  await expect(rows.nth(2).locator("bdi").first()).toHaveText("installer.yaml");
  await expect(rows.first().locator("bdi").last()).toContainText("desktop");
  await expect(rows.nth(1).locator("bdi").last()).toContainText("cli");
  await expect(rows.nth(5).locator("bdi")).toHaveCount(1);
  await expect(rows.nth(5)).toHaveAccessibleName(/platforms\/desktop\/releases\/macos-arm64\/target-1.json/);
  const report = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(report.violations.map(v => [v.id, v.nodes.map(node => node.target)])).toEqual([]);
  await rows.nth(1).press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("config 1");
  await page.keyboard.press("Escape");
  await expect(rows.nth(1)).toBeFocused();
  const jump = page.getByRole("button", { name: expanded ? "新消息" : "New messages" });
  await expect(jump).toBeInViewport();
  await jump.click();
  await expect(page.locator(".agent-preview")).toBeInViewport({ ratio: 1 });
  await expect(draft).toHaveValue("arm64");
  await expect(draft).not.toBeFocused();
  if (expanded) {
    await expect(summary).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath("agent-files-tail.png"), scale: "css" });
    await summary.click();
  } else {
    await rows.last().focus();
    await page.keyboard.press("Escape");
    await expect(summary).toBeFocused();
  }
  await expect(group).not.toHaveAttribute("open");
  await expect(summary).toBeInViewport({ ratio: 1 });
  await expect(draft).toHaveValue("arm64");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  expect(events.writes).toEqual([]);
});

test("file navigation stays in place when the index grows and the group updates", async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 420 });
  const { state } = await openPreview(page, 1, false, false);
  state.preview = undefined;
  state.files = [...fileList];
  await page.clock.fastForward(1100);
  const summary = page.locator(".agent-operations summary");
  await summary.press("Enter");
  const row = page.locator(".agent-action").nth(9);
  await row.press("Enter");
  const dialog = page.getByRole("dialog");
  const previous = dialog.getByRole("button", { name: "上一个文件" });
  await expect(dialog).toContainText("10 / 22");
  await expect.poll(() => dialog.evaluate(node => node.getAnimations().filter(a => a.playState === "running").length)).toBe(0);
  const box = await previous.boundingBox();
  await previous.click();
  await expect(dialog).toContainText("9 / 22");
  await expect(dialog).toContainText("config 8");
  expect(await previous.boundingBox()).toEqual(box);
  await dialog.getByRole("tab", { name: "原文", exact: true }).click();
  await previous.click();
  await expect(dialog).toContainText('"toolCallId": "file-7"');
  await expect(dialog).not.toContainText('"toolCallId": "file-8"');
  state.files.push("apps/new.json");
  await page.clock.fastForward(1100);
  await expect(dialog).toContainText("8 / 23");
  await expect(dialog).toContainText('"toolCallId": "file-7"');
  await expect(previous).toBeFocused();
  await expect(previous).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByRole("tab", { name: "原文", exact: true })).toHaveAttribute("aria-selected", "true");
  expect(await dialog.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await page.keyboard.press("Escape");
  await expect(row).toBeFocused();
  await row.press("Escape");
  const resume = page.locator(".agent-file-link");
  await expect(resume).toHaveAttribute("title", fileList[7]);
  const long = "app/config/" + "desktop-signing-production-".repeat(6) + "settings.json";
  state.files.push(long);
  await page.clock.fastForward(1100);
  await expect(summary).toContainText("24");
  await resume.press("Enter");
  await expect(dialog).toContainText("8 / 24");
  await expect(dialog).toContainText("config 7");
  await page.keyboard.press("Escape");
  await expect(resume).toBeFocused();
  await summary.press("Enter");
  const last = page.locator(".agent-action").last();
  await last.press("Enter");
  await expect(dialog).toContainText("config 23");
  await page.keyboard.press("Escape");
  await last.press("Escape");
  await expect(resume).toHaveAttribute("title", long);
  expect(await resume.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
});

test("inspect a file while it becomes a group and return to its summary", async ({ page }) => {
  const { state } = await openPreview(page);
  state.preview = undefined;
  state.files = fileList.slice(0, 1);
  await page.clock.fastForward(1100);
  const single = page.locator(".agent-action");
  await single.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("config 0");
  state.files = fileList.slice(0, 3);
  await page.clock.fastForward(1100);
  const summary = page.locator(".agent-operations summary");
  await expect(summary).toBeVisible();
  await expect(dialog).toContainText("config 0");
  await page.keyboard.press("Escape");
  await expect(summary).toBeFocused({ timeout: 1500 });
  await expect(summary).toBeInViewport();
  await expect(page.locator(".agent-operations[open]")).toHaveCount(0);
});

for (const en of [false, true]) test(`supplement stays still on the first keystroke and resumes the visible draft (${en ? "en" : "zh"})`, async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 440 });
  if (en) {
    await page.context().addCookies([{ name: "artifactory-locale", value: "en", url: "http://127.0.0.1" }]);
    await page.addInitScript(() => localStorage.setItem("artifactory-theme", "dark"));
  }
  const { events, state } = await openPreview(page, 1, false, en);
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const input = page.getByRole("textbox", { name: en ? "Add requirements" : "补充要求" });
  const send = page.getByRole("button", { name: en ? "Send and replan" : "补充并重新规划" });
  const picture = (name: string) => page.screenshot({ path: info.outputPath("agent-" + name + (en ? "-dark" : "") + ".png"), scale: "css" });
  const frame = () => page.locator(".agent-live").evaluate(node =>
    [".agent-progress", "textarea", "button[type=submit]"].map(selector => node.querySelector(selector)!.getBoundingClientRect().toJSON()));
  await expect(input).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await expect(send).toBeDisabled();
  const empty = await frame();
  const hint = await page.locator(".agent-replan-hint").boundingBox();
  await picture("before-typing");
  await input.click();
  await input.press("a");
  await expect(send).toBeEnabled();
  await picture("first-letter");
  expect.soft(await frame()).toEqual(empty);
  expect.soft(hint?.width).toBeGreaterThan(100);
  await input.press("Backspace");
  expect.soft(await frame()).toEqual(empty);
  await expect(send).toBeDisabled();
  const note = en ? "Keep debug symbols" : "保留调试符号";
  const answer = note + "\n" + "platform/macOS/arm64/".repeat(8);
  await input.fill(answer);
  await input.press("Shift+ArrowLeft");
  await input.press("Escape");
  const resume = page.getByRole("button", { name: en ? "Resume editing" : "继续编辑" });
  await expect(resume).toBeFocused();
  await expect(resume).toHaveAttribute("aria-expanded", "false");
  await picture("draft-folded");
  await expect(resume).toContainText(note);
  await expect(resume).toHaveAccessibleDescription(new RegExp(note));
  const audit = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(audit.violations.map(v => v.id)).toEqual([]);
  expect(await resume.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  expect(await resume.evaluate(node => node.clientHeight)).toBeLessThanOrEqual(48);
  state.preview = { text: start + "\n\n" + finish, revision: 3 };
  await page.clock.fastForward(650);
  await expect(page.locator(".agent-preview")).toContainText(finish);
  await expect(resume).toBeFocused();
  await resume.press("Enter");
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(answer);
  expect(await input.evaluate((field: HTMLTextAreaElement) => [field.selectionStart, field.selectionEnd, field.selectionDirection]))
    .toEqual([answer.length - 1, answer.length, "backward"]);
  await expect(send).toBeInViewport({ ratio: 1 });
  expect(events.writes).toEqual([]);
  await page.close();
});

test("supplement distinguishes a quote alone from an answer and keeps it unsent", async ({ page }, info) => {
  const { events } = await openPreview(page);
  await page.getByRole("button", { name: "展开对话" }).click();
  const input = page.getByRole("textbox", { name: "补充要求" });
  const text = "我会先检查项目的打包配置。";
  await page.locator(".agent-turn").getByText(text).click();
  await page.getByRole("button", { name: "引用", exact: true }).click();
  await input.press("Escape");
  const resume = page.getByRole("button", { name: "继续编辑" });
  await expect(resume).toBeFocused();
  await page.screenshot({ path: info.outputPath("agent-draft-quote.png"), scale: "css" });
  await expect(resume).toContainText("引用 " + text);
  await expect(resume).toHaveAccessibleDescription("引用 " + text);
  await resume.click();
  await expect(input).toBeFocused();
  await expect(page.locator(".agent-quote")).toContainText(text);
  await expect(page.getByRole("button", { name: "补充并重新规划" })).toBeDisabled();
  await page.getByRole("button", { name: "移除引用" }).click();
  await input.fill("  ");
  await input.press("Escape");
  await expect(page.getByRole("button", { name: "补充要求", exact: true })).toBeFocused();
  expect(events.writes).toEqual([]);
  await page.close();
});

test("a folded supplement stays out of the next run until restored", async ({ page }) => {
  const { events, state } = await openPreview(page);
  const input = page.getByRole("textbox", { name: "补充要求" });
  const note = "只打包 **arm64** 版本";
  await input.fill(note);
  await page.getByRole("button", { name: "收起补充框" }).click();
  await expect(page.getByRole("button", { name: "继续编辑" })).toContainText(note);
  state.run = "second";
  await page.clock.fastForward(3100);
  const add = page.getByRole("button", { name: "补充要求", exact: true });
  await expect(add).toBeVisible();
  await expect(page.locator(".agent-live")).not.toContainText(note);
  await add.click();
  await expect(input).toHaveValue("");
  await page.getByRole("button", { name: "恢复上轮草稿" }).click();
  await expect(input).toHaveValue(note);
  expect(events.writes).toEqual([]);
  await page.close();
});

test("live text updates in place, retains the draft and yields to one saved answer", async ({ page }, info) => {
  const { state } = await openPreview(page);
  await page.getByRole("button", { name: "展开对话" }).click();
  const draft = page.getByRole("textbox", { name: "补充要求" });
  await expect(draft).toBeInViewport();
  await expect(draft).not.toBeFocused();
  await page.screenshot({ path: info.outputPath("agent-ready.png"), scale: "css" });
  await draft.fill("只打包 Apple 芯片版本。");
  const thread = page.locator(".agent-transcript");
  await expect(thread.locator(".agent-preview strong")).toHaveText("Electron");
  const short = state.previewReads;
  state.preview = { text: start + "\n\n" + finish, revision: 3 };
  await page.clock.fastForward(600);
  await expect(thread.locator(".agent-preview")).toContainText(finish);
  expect(state.previewReads).toBeGreaterThan(short);
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue("只打包 Apple 芯片版本。");
  await expect(thread.getByText(finish, { exact: true })).toHaveCount(1);
  await page.screenshot({ path: info.outputPath("agent-preview.png"), scale: "css" });
  state.complete = true;
  state.preview = undefined;
  await page.clock.fastForward(600);
  await expect(thread.locator(".agent-preview")).toHaveCount(0);
  await expect(page.locator(".agent-progress")).toContainText("正在生成构建计划");
  await expect(thread.getByText(finish, { exact: true })).toHaveCount(1);
  await expect(draft).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});

test("streaming paragraphs leave the first line and the focused composer in place", async ({ page }, info) => {
  const { state, events } = await openPreview(page);
  await page.getByRole("button", { name: "展开对话" }).click();
  const draft = page.getByRole("textbox", { name: "补充要求" });
  await draft.fill("只打包 Apple 芯片版本。");
  await draft.press("Shift+ArrowLeft");
  await page.evaluate(() => document.fonts.ready);
  const history = page.getByRole("region", { name: "对话历史" });
  const frame = () => page.locator(".planning-audit").evaluate(node => {
    const top = (selector: string) => node.querySelector(selector)!.getBoundingClientRect().top;
    return { text: top(".agent-preview strong"), draft: top("textarea"), send: top("button[type=submit]") };
  });
  const before = await frame();
  await page.screenshot({ path: info.outputPath("agent-stream-start.png"), scale: "css" });
  state.preview = { text: start + "\n\n" + finish + "\n\n1. 读取项目配置。\n2. 生成签名安装包。", revision: 3 };
  await page.clock.fastForward(650);
  await expect(page.locator(".agent-preview")).toContainText("签名安装包");
  await page.screenshot({ path: info.outputPath("agent-stream-next.png"), scale: "css" });
  expect(await frame()).toEqual(before);
  await expect(draft).toBeFocused();
  expect(await draft.evaluate((field: HTMLTextAreaElement) => field.selectionEnd - field.selectionStart)).toBe(1);
  state.preview = { text: state.preview.text + "\n\n" + "逐项核对打包配置。\n\n".repeat(42) + finish, revision: 4 };
  await page.clock.fastForward(650);
  await expect(page.locator(".agent-preview p").last()).toHaveText(finish);
  await expect(page.locator(".agent-preview p").last()).toBeInViewport({ ratio: 1 });
  expect((await frame()).draft).toEqual(before.draft);
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue("只打包 Apple 芯片版本。");
  expect(await history.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
  expect(events.writes).toEqual([]);
});

test("a viewer keeps the start of an expanding reply in view without a composer", async ({ page }) => {
  const { state, events } = await openPreview(page, 1, true);
  await page.getByRole("button", { name: "展开对话" }).click();
  const first = page.locator(".agent-preview strong");
  const top = () => first.evaluate(node => node.getBoundingClientRect().top);
  const initial = await top();
  state.preview = { text: start + "\n\n" + finish, revision: 3 };
  await page.clock.fastForward(650);
  await expect(page.locator(".agent-preview")).toContainText(finish);
  expect(await top()).toBeCloseTo(initial, 0);
  await expect(page.locator(".agent-live textarea")).toHaveCount(0);
  await expect(page.locator(".agent-progress")).toBeInViewport({ ratio: 1 });
  expect(events.writes).toEqual([]);
});

for (const en of [false, true]) test(`a delayed send keeps its position through acknowledgment and manual refresh (${en ? "en" : "zh"})`, async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 600 });
  if (en) {
    await page.context().addCookies([{ name: "artifactory-locale", value: "en", url: "http://127.0.0.1" }]);
    await page.addInitScript(() => localStorage.setItem("artifactory-theme", "dark"));
  }
  const { snapshot } = await openPreview(page, 1, false, en);
  const ack = Promise.withResolvers<void>();
  const read = Promise.withResolvers<void>();
  const note = en ? "Keep debug symbols." : "保留调试符号。";
  const writes: unknown[] = [];
  await page.route("**/build-main/planning/supplements", async route => {
    writes.push(route.request().postDataJSON());
    await ack.promise;
    return route.fulfill({ json: { run_id: "next" } });
  });
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const input = page.locator(".agent-live textarea");
  const send = page.locator(".agent-live button[type=submit]");
  const refresh = page.getByRole("button", { name: en ? "Refresh build status" : "刷新构建状态" });
  const sent = page.locator('.agent-transcript [data-role="supplement"]');
  const shot = (name: string) => page.screenshot({ path: info.outputPath("agent-" + name + (en ? "-dark" : "") + ".png"), scale: "css" });
  const top = () => page.locator(".agent-turn").first().evaluate(node => node.getBoundingClientRect().top);
  await input.fill(note);
  await page.evaluate(() => document.fonts.ready);
  const startY = await top();
  const box = await send.boundingBox();
  const editor = await input.boundingBox();
  await shot("send-ready");
  try {
    await input.press("Control+Enter");
    await expect(send).toHaveAccessibleName(en ? "Sending" : "发送中");
    await expect(sent).toHaveCount(0);
    await shot("send-pending");
    expect(await send.boundingBox()).toEqual(box);
    expect(await input.boundingBox()).toEqual(editor);
  } finally { ack.resolve(); }
  await expect(sent).toHaveCount(1);
  await expect(sent).toContainText(note);
  await expect(refresh).toBeEnabled();
  await shot("send-accepted");
  expect(await top()).toBeCloseTo(startY, 0);
  const toast = page.locator(".notification[data-kind=success]");
  await expect(toast).toHaveText(en ? "Sent" : "已发送");
  const bounds = await toast.boundingBox();
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual((await page.locator(".agent-stream").boundingBox())!.y);
  expect(bounds!.x).toBeGreaterThan((await page.locator(".agent-chat-title").evaluate(node => node.getBoundingClientRect().right)));
  expect(bounds!.x + bounds!.width).toBeLessThan((await page.locator(".agent-reading-actions").boundingBox())!.x);
  let reads = 0;
  await page.route("**/projects/by-slug/desktop-client/builds/128", async route => {
    reads++;
    await read.promise;
    return route.fulfill({ json: snapshot });
  });
  try {
    await refresh.press("Enter");
    await expect.poll(() => reads).toBe(1);
    await refresh.press("Enter");
    await shot("send-refresh");
    await expect(refresh).toHaveAttribute("aria-busy", "true", { timeout: 1200 });
    await expect(refresh).toBeDisabled();
    await expect(refresh).toBeFocused();
  } finally { read.resolve(); }
  await expect(refresh).toBeEnabled();
  expect(reads).toBe(1);
  expect(writes).toEqual([{ run_id: "first", message: note }]);
});

test("an accepted supplement retires the old preview before the next snapshot", async ({ page }) => {
  const { state, snapshot } = await openPreview(page);
  const text = "只打包桌面端";
  const writes: unknown[] = [];
  await page.route("**/build-main/planning/supplements", route => {
    writes.push(route.request().postDataJSON());
    return route.fulfill({ json: { run_id: "next" } });
  });
  const input = page.getByRole("textbox", { name: "补充要求" });
  await input.fill(text);
  await input.press("Control+Enter");
  const receipt = page.locator(".agent-receipt");
  await expect(receipt).toContainText("等待构建更新");
  const sent = page.locator(".agent-transcript").getByText(text, { exact: true });
  await expect(sent).toHaveCount(1);
  await expect(input).toHaveCount(0);
  await expect(page.locator(".agent-preview")).toHaveCount(0);
  const reads = state.previewReads;
  await page.clock.fastForward(1600);
  expect(state.previewReads).toBe(reads);
  await page.route("**/projects/by-slug/desktop-client/builds/128", route => route.fulfill({ json: {
    ...snapshot, planning_context: { clarifications: [{ kind: "supplement", answer: text, run_id: "next" }] },
  } }));
  state.run = "next";
  await receipt.getByRole("button", { name: "刷新构建状态" }).click();
  await expect(page.locator(".agent-transcript").getByText(text, { exact: true })).toHaveCount(1);
  await expect(receipt).toHaveCount(0);
  await expect(input).toHaveValue("");
  await expect(input).not.toBeFocused();
  expect(writes).toEqual([{ run_id: "first", message: text }]);
});

test("a new run arriving first keeps the sent requirement until the build catches up without resending", async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 640 });
  const { state, snapshot } = await openPreview(page);
  const text = "只打包 Apple 芯片版本，保留调试符号。";
  const writes: unknown[] = [];
  let saved = false;
  await page.route("**/projects/by-slug/desktop-client/builds/128", route => route.fulfill({ json: {
    ...snapshot, planning_context: { clarifications: saved ? [{ kind: "supplement", answer: text, run_id: "next" }] : [] },
  } }));
  await page.route("**/build-main/planning/supplements", route => {
    writes.push(route.request().postDataJSON());
    state.run = "next";
    return route.fulfill({ json: { run_id: "next" } });
  });
  await page.getByRole("button", { name: "展开对话" }).click();
  const input = page.getByRole("textbox", { name: "补充要求" });
  await input.fill(text);
  const origin = () => page.locator(".agent-turn").first().evaluate(node => node.getBoundingClientRect().top);
  const startY = await origin();
  await input.press("Control+Enter");
  const sent = page.locator(".agent-transcript").getByText(text, { exact: true });
  await expect(sent).toHaveCount(1);
  await expect(input).toHaveCount(0);
  await expect(page.locator(".agent-preview")).toHaveCount(0);
  await expect(page.locator(".agent-receipt")).toContainText("等待构建更新");
  await expect(page.getByRole("button", { name: "刷新构建状态" })).toBeEnabled();
  await page.clock.fastForward(2500);
  await expect(sent).toBeInViewport();
  await page.screenshot({ path: info.outputPath("agent-sent-note.png"), scale: "css" });
  expect(await origin()).toBeCloseTo(startY, 0);
  saved = true;
  await page.clock.fastForward(1100);
  await expect(input).toHaveValue("");
  await expect(input).not.toBeFocused();
  await expect(page.locator(".agent-receipt")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "恢复上轮草稿" })).toHaveCount(0);
  await expect(sent).toHaveCount(1);
  expect(await origin()).toBeCloseTo(startY, 0);
  expect(writes).toEqual([{ run_id: "first", message: text }]);
});

test("the new model context takes over the receipt once and keeps its selection through a delayed snapshot", async ({ page }) => {
  const { snapshot, state } = await openPreview(page);
  const text = "保留测试报告";
  const saved = { kind: "supplement", answer: text, run_id: "next" };
  const submissions: unknown[] = [];
  await page.route("**/build-main/planning/supplements", route => {
    submissions.push(route.request().postDataJSON());
    return route.fulfill({ json: { run_id: "next" } });
  });
  const input = page.getByRole("textbox", { name: "补充要求" });
  await input.fill(text);
  await input.press("Control+Enter");
  const stream = page.locator(".agent-transcript");
  const note = stream.getByText(text, { exact: true });
  await expect(page.getByRole("button", { name: "刷新构建状态" })).toBeEnabled();
  await note.click();
  await expect(stream.locator("[data-selected=true]")).toContainText(text);
  state.run = "next";
  await page.route("**/planning/conversations", route => route.fulfill({ json: { conversations: [
    { run_id: "first", generation: 1, started_at: build.created_at, status: "canceled" },
    { run_id: "next", generation: 1, started_at: build.created_at, status: "running" },
  ] } }));
  await page.route("**/planning/conversations/next/1/messages?*", route => {
    const messages = [
      { role: "user", content: JSON.stringify({ build_id: build.id, goal: snapshot.goal, project_context: { clarifications: [saved] } }) },
      { role: "assistant", content: "报告会和安装包一起归档。" },
    ].map((payload, i) => ({ payload, sequence: i + 1, kind: "message", created_at: new Date(Date.parse(build.created_at) + 1000).toISOString() }));
    return route.fulfill({ json: { messages: messages.slice(Number(new URL(route.request().url()).searchParams.get("after"))), next_cursor: null } });
  });
  await page.clock.fastForward(3100);
  await expect(stream).toContainText("报告会和安装包一起归档。");
  await expect(note).toHaveCount(1);
  await expect(stream.locator("[data-selected=true]")).toContainText(text);
  await expect(stream.locator(".agent-turn").last()).toContainText("报告会和安装包一起归档。");
  await page.route("**/projects/by-slug/desktop-client/builds/128", route => route.fulfill({ json: {
    ...snapshot, planning_context: { clarifications: [saved] },
  } }));
  await page.clock.fastForward(3100);
  await expect(input).toHaveValue("");
  await expect(stream.locator("[data-selected=true]")).toContainText(text);
  await expect(note).toHaveCount(1);
  expect(submissions).toEqual([{ run_id: "first", message: text }]);
});

test("previews show numbered steps but only complete saved snippets offer a copy button", async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 680 });
  await page.context().addCookies([{ name: "artifactory-locale", value: "en", url: "http://127.0.0.1" }]);
  await page.addInitScript(() => localStorage.setItem("artifactory-theme", "dark"));
  const { state } = await openPreview(page, 1, true, true);
  await page.getByRole("button", { name: "Expand chat" }).click();
  const preview = page.locator(".agent-preview");
  const message = "Packaging steps\n3. Build the `arm64` package.\n4. Keep the debug symbols.\n\n```yaml\n  symbols: true";
  state.preview = { text: message + "\n```", revision: 3 };
  await page.clock.fastForward(600);
  await expect(preview.locator("ol")).toHaveAttribute("start", "3");
  await expect(preview.locator("pre")).toContainText("symbols: true");
  await expect(preview.getByRole("button")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("agent-steps-dark.png"), scale: "css" });
  state.finalText = message;
  state.complete = true;
  state.preview = undefined;
  await page.clock.fastForward(600);
  await expect(preview).toHaveCount(0);
  await expect(page.locator(".agent-turn pre")).toContainText("symbols: true");
  await expect(page.getByRole("button", { name: "Copy code" })).toHaveCount(0);
});

test("reading live code keeps the open block, position and focus when the reply is saved", async ({ page }) => {
  const { state } = await openPreview(page);
  await page.getByRole("button", { name: "展开对话" }).click();
  const stream = page.locator(".agent-stream");
  const draft = page.getByRole("textbox", { name: "补充要求" });
  await draft.fill("arm64");
  const preview = stream.locator(".agent-preview");
  const source = Array.from({ length: 96 }, (_, i) => `module_${i}: enabled`).join("\n");
  const message = "核对以下模块。\n```yaml\n" + source;
  state.preview = { text: message, revision: 3 };
  await page.clock.fastForward(600);
  const toggle = stream.locator(".agent-code-fold summary");
  await toggle.press("Enter");
  await expect(preview.locator("pre")).toBeVisible();
  await expect(preview.getByRole("button", { name: "复制代码" })).toHaveCount(0);
  await expect.poll(() => stream.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeGreaterThan(800);
  await stream.evaluate(node => { node.scrollTop = 400; });
  await expect(page.getByRole("button", { name: "回到底部" })).toBeVisible();
  const top = await stream.evaluate(node => node.scrollTop);
  state.preview = { text: message + "\n```", revision: 4 };
  await page.clock.fastForward(600);
  await expect(preview.getByRole("button", { name: "复制代码" })).toHaveCount(0);
  await expect(toggle).toBeFocused();
  expect(await stream.evaluate(node => node.scrollTop)).toBe(top);
  state.finalText = state.preview.text + "\n检查完成。";
  state.preview = undefined;
  state.complete = true;
  await page.clock.fastForward(600);
  await expect(preview).toHaveCount(0);
  await expect(stream.locator(".agent-code-fold pre")).toBeVisible();
  await expect(toggle).toBeFocused();
  await expect(stream.getByRole("button", { name: "复制代码" })).toBeInViewport({ ratio: 1 });
  expect(await stream.evaluate(node => node.scrollTop)).toBe(top);
  await expect(draft).toHaveValue("arm64");
});

test("a new generation starts its own folded code without inheriting the prior draft preview", async ({ page }) => {
  const { state } = await openPreview(page);
  const body = "配置示例\n```yaml\n" + "  name: app\n".repeat(12) + "```";
  state.preview = { text: body, revision: 3 };
  await page.clock.fastForward(650);
  const preview = page.locator(".agent-preview");
  await preview.locator("summary").click();
  await expect(preview.locator("pre")).toBeVisible();
  await page.route("**/planning/conversations", route => route.fulfill({ json: { conversations: [
    { run_id: "first", generation: 2, started_at: build.created_at, status: "running" },
  ] } }));
  await page.route("**/planning/conversations/first/2/messages?*", route => route.fulfill({ json: {
    messages: [], next_cursor: null, preview: { text: "第二代" + body, revision: 1 },
  } }));
  state.generation = 2;
  await page.clock.fastForward(3100);
  await page.clock.fastForward(1100);
  await expect(preview).toContainText("第二代");
  await expect(preview.locator("details")).not.toHaveAttribute("open");
  await expect(preview.getByRole("button", { name: "复制代码" })).toHaveCount(0);
});

test("a brief disconnect clears unconfirmed text and the next read recovers the same cursor", async ({ page }) => {
  const { state } = await openPreview(page);
  const thread = page.locator(".agent-transcript");
  state.disconnect = true;
  await page.clock.fastForward(650);
  await expect(thread.locator(".agent-preview")).toHaveCount(0);
  await expect(thread).not.toContainText("Electron");
  state.disconnect = false;
  state.complete = true;
  state.preview = undefined;
  await page.clock.fastForward(1100);
  await expect(thread.getByText(finish, { exact: true })).toHaveCount(1);
  await expect(thread.getByText("我会先检查项目的打包配置。", { exact: true })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "重试", exact: true })).toHaveCount(0);
});

for (const en of [true, false]) test(`reopen the active result and refine a search while replies arrive (${en ? "en" : "zh"})`, async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 620 });
  if (en) {
    await page.context().addCookies([{ name: "artifactory-locale", value: "en", url: "http://127.0.0.1" }]);
    await page.addInitScript(() => localStorage.setItem("artifactory-theme", "dark"));
  }
  const { state, events } = await openPreview(page, 35, false, en);
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const history = page.locator(".agent-stream");
  const draft = page.locator("textarea[name=answer]");
  await draft.fill("arm64");
  await page.getByRole("button", { name: en ? "Find in chat" : "查找对话" }).click();
  const dialog = page.getByRole("dialog");
  const input = dialog.getByRole("combobox");
  const query = en ? "TaRgEt" : "构建目标。";
  await input.fill(query);
  await input.press("ArrowUp");
  const active = dialog.getByRole("option", { selected: true });
  await expect(active).toContainText(en ? "target 1." : "第 1 个");
  await input.press("Enter");
  const bar = page.locator(".agent-selection");
  const resume = bar.getByRole("button", { name: en ? /Search results/ : /查找结果/ });
  await expect(bar.getByRole("status")).toHaveText("35 / 35");
  await expect(resume).toHaveCount(1, { timeout: 1200 });
  const selected = history.locator(".agent-turn[data-selected=true]");
  await expect(selected.locator("mark")).toBeInViewport({ ratio: 1 });
  const suffix = en ? "-dark" : "";
  await page.screenshot({ path: info.outputPath("agent-find-again" + suffix + ".png"), scale: "css" });
  const overlap = await bar.getByRole("button").evaluateAll(buttons => {
    const rects = buttons.map(button => button.getBoundingClientRect());
    return rects.slice(1).some((rect, i) => rect.left < rects[i].right - 1);
  });
  expect(overlap).toBe(false);
  expect(await bar.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  const top = await history.evaluate(node => node.scrollTop);
  await resume.press("Enter");
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(query);
  await expect(active).toBeInViewport({ ratio: 1 });
  await expect(active).toContainText(en ? "target 1." : "第 1 个");
  state.finalText = en ? "All target checks finished." : "已核对全部构建目标。";
  state.complete = true;
  state.preview = undefined;
  await page.clock.fastForward(650);
  await expect(dialog.getByRole("option")).toHaveCount(36);
  await expect(active).toContainText(en ? "target 1." : "第 1 个");
  await expect(active).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath("agent-find-list" + suffix + ".png"), scale: "css" });
  if (en) await expect(active).toContainText("Checked dependencies for target 1.");
  await expect(active).toHaveAccessibleName(en ? /Build agent/ : /构建 Agent/);
  await expect(dialog.getByRole("listbox")).toContainText(en ? "Build agent" : "构建 Agent");
  expect(await active.evaluate(node => node.clientHeight)).toBeLessThanOrEqual(60);
  await input.fill("no such file");
  await input.press("Escape");
  await expect(resume).toBeFocused();
  await expect(bar.getByRole("status")).toHaveText("36 / 36");
  expect(await history.evaluate(node => node.scrollTop)).toBe(top);
  await resume.click();
  await expect(input).toHaveValue(query);
  await dialog.getByRole("button", { name: en ? "Clear search" : "清除搜索" }).click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("");
  await expect(active).toContainText(state.finalText);
  await input.fill(en ? "target 12." : "第 12 个");
  await input.press("Enter");
  await expect(selected.locator("mark")).toHaveText(en ? "target 12." : "第 12 个");
  await expect(resume).toBeVisible();
  await expect(bar.getByRole("button", { name: en ? "Older matching message" : "较早的匹配消息" })).toHaveCount(0);
  await expect(draft).toHaveValue("arm64");
  expect(events.writes).toEqual([]);
});

test("a chat search fits the keyboard and keeps the active row visible", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await openPreview(page, 35, true);
  await page.getByRole("button", { name: "查找对话" }).click();
  const dialog = page.getByRole("dialog");
  const input = dialog.getByRole("combobox");
  await input.fill("检查");
  await input.press("ArrowUp");
  await page.evaluate(() => {
    const viewport = window.visualViewport!;
    Object.defineProperty(viewport, "height", { value: 300, configurable: true });
    Object.defineProperty(viewport, "offsetTop", { value: 36, configurable: true });
    viewport.dispatchEvent(new Event("resize"));
  });
  await page.screenshot({ path: info.outputPath("agent-find-keyboard.png"), scale: "css" });
  const bounds = await dialog.evaluate(node => node.getBoundingClientRect().toJSON());
  expect(bounds.top).toBeGreaterThanOrEqual(36);
  expect(bounds.bottom).toBeLessThanOrEqual(336);
  const active = dialog.getByRole("option", { selected: true });
  await expect(active).toContainText("第 1 个");
  await expect(active).toBeInViewport({ ratio: 1 });
  const y = await input.evaluate(node => node.getBoundingClientRect().top);
  await input.fill("第 21 个");
  expect(await input.evaluate(node => node.getBoundingClientRect().top)).toBeCloseTo(y, 0);
  await input.press("Enter");
  await expect(page.locator(".agent-turn mark")).toHaveText("第 21 个");
  await expect(page.locator(".agent-selection").getByRole("button", { name: "引用" })).toHaveCount(0);
});

test("new messages stay above the draft and jumping to them does not focus the keyboard", async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 500 });
  await page.context().addCookies([{ name: "artifactory-locale", value: "en", url: "http://127.0.0.1" }]);
  await page.addInitScript(() => localStorage.setItem("artifactory-theme", "dark"));
  const { state } = await openPreview(page, 35, false, true);
  await page.getByRole("button", { name: "Expand chat" }).click();
  const stream = page.getByRole("region", { name: "Chat history" });
  const draft = page.getByRole("textbox", { name: "Add requirements" });
  await draft.fill("Keep debug symbols");
  await stream.locator(".agent-updates summary").press("Enter");
  await stream.press("Home");
  await expect(page.getByRole("button", { name: "Jump to bottom" })).toBeVisible();
  state.preview = { text: "I found the signing profile.", revision: 4 };
  await page.clock.fastForward(650);
  const jump = page.getByRole("button", { name: "New messages" });
  await expect(jump).toBeInViewport({ ratio: 1 });
  await expect(jump.getByText("New messages")).toBeVisible();
  expect(await jump.evaluate(node => node.getBoundingClientRect().top)).toBeGreaterThanOrEqual(
    await stream.evaluate(node => node.getBoundingClientRect().bottom) - 1);
  await expect(page.getByRole("button", { name: "Send and replan" })).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath("agent-new-messages.png"), scale: "css" });
  if (info.project.name === "mobile") {
    await page.setViewportSize({ width: 320, height: 360 });
    await expect(jump).toBeInViewport({ ratio: 1 });
    await expect.poll(() => stream.evaluate(node => node.clientHeight)).toBeGreaterThanOrEqual(140);
    expect(await stream.evaluate(node => node.scrollTop)).toBe(0);
    await expect(page.getByRole("button", { name: "Collapse chat" })).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath("agent-short-reading.png"), scale: "css" });
    expect(await jump.evaluate(node => node.getBoundingClientRect().bottom)).toBeLessThanOrEqual(
      await stream.evaluate(node => node.getBoundingClientRect().top) + 1);
    await expect(page.getByRole("button", { name: "Send and replan" })).toBeInViewport({ ratio: 1 });
  }
  await jump.click();
  await expect(stream.locator(".agent-preview")).toBeInViewport();
  await expect(jump).toHaveCount(0);
  await expect(draft).not.toBeFocused();
  await expect(draft).toHaveValue("Keep debug symbols");
  await expect(stream).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});

test("replies respect scroll position, stay out of the audit and expire on generation change", async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 740 });
  await page.addInitScript(() => localStorage.setItem("artifactory-theme", "dark"));
  const { state, events } = await openPreview(page, 35, true);
  await page.getByRole("button", { name: "展开对话" }).click();
  const stream = page.getByRole("region", { name: "对话历史" });
  const preview = stream.locator(".agent-preview");
  await expect(preview).toBeInViewport();
  await expect(page.locator(".agent-current textarea")).toHaveCount(0);
  await stream.locator(".agent-updates summary").press("Enter");
  await stream.press("Home");
  await expect.poll(() => stream.evaluate(node => node.scrollTop)).toBe(0);
  await expect(page.getByRole("button", { name: "回到底部" })).toBeInViewport();
  const top = await stream.evaluate(node => node.scrollTop);
  state.preview = { text: start + "\n\n" + finish, revision: 4 };
  await page.clock.fastForward(650);
  await expect(preview).toContainText(finish);
  await expect(preview).not.toBeInViewport();
  expect(await stream.evaluate(node => node.scrollTop)).toBe(top);
  await page.getByRole("button", { name: "新消息" }).click();
  await expect(preview).toBeInViewport();
  await page.screenshot({ path: info.outputPath("agent-preview-dark.png"), scale: "css" });
  await page.getByRole("button", { name: "收起对话" }).click();
  await page.getByRole("button", { name: "操作记录", exact: true }).click();
  const before = state.previewReads;
  await page.clock.fastForward(3100);
  expect(state.previewReads).toBe(before);
  await expect(page.locator(".audit-reading")).not.toContainText("Electron");
  await page.getByRole("button", { name: "对话", exact: true }).click();
  await page.clock.fastForward(1100);
  await expect(page.locator(".agent-preview")).toContainText(finish);
  state.generation = 2;
  await page.clock.fastForward(3100);
  await expect(page.locator(".agent-preview")).toHaveCount(0);
  await page.clock.fastForward(3100);
  await expect(page.locator(".agent-transcript")).not.toContainText(finish);
  expect(events.writes).toEqual([]);
});
