/**
 * [INPUT]: 依赖构建、活动轮次、已保存对话、澄清和权限夹具。
 * [OUTPUT]: 核对查看操作后用键盘返回回答框。验证直接补充、回答框伸缩、异步回执、提问打断编辑后的预览和插入、冲突恢复、跨页追读、展开相似消息后的回读、文件标题与参数面板、操作详情与拒绝原因、进度与权限。
 * [POS]: 分开核对所选答案和手写说明。独立于审计证据的构建 Agent 交互回归。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { build, fixtureAPI, project, workspaceURL } from "./fixtures";
import { expectReply } from "./agent-chat-fixture";
import type { Build } from "../../src/lib/types";

const question = "安装包需要签名吗？";
const answer = "使用项目默认签名，并保留调试符号。";
const path = workspaceURL(`/projects/${project.slug}/builds/${build.number}`);

async function openPlanning(page: Page, options: {
  viewer?: boolean; pinned?: boolean; status?: string; purpose?: string; en?: boolean; prompt?: boolean;
} = {}) {
  await page.clock.install();
  await fixtureAPI(page, options.viewer ? "viewer" : "admin");
  const state = { run: "initial-run", saved: [] as unknown[], modelRead: false, asking: false };
  const snapshot = () => ({
    ...build, jobs: [], status: state.asking ? "needs_input" : options.status ?? "planning",
    clarification: state.asking ? { question, run_id: state.run, choices: ["使用默认签名", "暂不签名"] } : null,
    source_manifest_id: options.pinned === false ? null : "fixed",
    planning_context: { clarifications: state.saved },
  });
  await page.route("**/projects/by-slug/desktop-client/builds/128", route => route.fulfill({ json: snapshot() }));
  await page.route("**/builds/build-main/events", route => route.fulfill({
    contentType: "text/event-stream", body: `retry: ${options.prompt ? 1000 : 600000}\nevent: snapshot\ndata: ${JSON.stringify(snapshot())}\n\n`,
  }));
  await page.route("**/builds/build-main/activity", route => route.fulfill({ json: {
    build_id: build.id, generated_at: build.created_at, source: null, events: [], truncated: false,
    planning: { plans: [], events: [], runs: [
      { id: state.run, purpose: options.purpose ?? "initial", state: state.asking ? "needs_input" : "leased", calls: 1, usage: {} },
    ] },
  } }));
  await page.route("**/planning/conversations", route => route.fulfill({ json: { conversations: [
    { run_id: "initial-run", generation: 1, started_at: build.created_at, status: "running" },
    ...(state.modelRead ? [{ run_id: state.run, generation: 1, started_at: build.created_at, status: "running" }] : []),
  ] } }));
  await page.route("**/planning/conversations/*/1/messages?*", route => {
    const first = route.request().url().includes("/initial-run/");
    const messages = first ? [{ role: "assistant", content: "已找到打包脚本，正在检查签名配置。" }] : [
      { role: "user", content: JSON.stringify({ build_id: build.id, goal: build.goal, project_context: { clarifications: state.saved } }) },
      { role: "assistant", content: "我会在打包时保留调试符号。" },
    ];
    const after = Number(new URL(route.request().url()).searchParams.get("after"));
    return route.fulfill({ json: {
      messages: messages.map((payload, i) => ({ sequence: i + 1, kind: "message", payload,
        created_at: new Date(Date.parse(build.created_at) + (first ? 0 : 1000)).toISOString() })).slice(after),
      next_cursor: null,
    } });
  });
  await page.goto(path);
  await page.getByRole("tab", { name: "Agent", exact: true }).click();
  await expect(page.getByRole("button", { name: options.en ? "Chat" : "对话", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".agent-transcript")).toContainText("正在检查签名配置");
  return state;
}

test("supplement preserves editing and sends once to the observed planning run", async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 740 });
  const state = await openPlanning(page);
  const collapse = page.getByRole("button", { name: "收起补充框", exact: true });
  const input = page.getByRole("textbox", { name: "补充要求", exact: true });
  const send = page.getByRole("button", { name: "补充并重新规划", exact: true });
  await expect(page.getByRole("button", { name: "当前问题" })).toHaveCount(0);
  await expect(input).toBeInViewport();
  await expect(input).not.toBeFocused();
  await expect(send).toBeDisabled();
  await expect(collapse).toHaveAttribute("aria-expanded", "true");
  await input.click();
  await expect(input).toBeFocused();
  await expect(input).toHaveAccessibleDescription(/结束本轮规划.*再次调用模型/);
  await input.fill("构".repeat(2667));
  await expect(send).toBeDisabled();
  await input.fill(answer);
  await input.press("Escape");
  const resume = page.getByRole("button", { name: "继续编辑" });
  await expect(resume).toBeFocused();
  await resume.click();
  await page.getByRole("tab", { name: "过程", exact: true }).click();
  await page.getByRole("button", { name: "Agent 对话", exact: true }).click();
  await expect(input).toHaveValue(answer);
  await expect(send).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".agent-progress")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: info.outputPath("agent-supplement.png"), scale: "css" });
  const submitted: unknown[] = [];
  const pending = Promise.withResolvers<void>();
  await page.route("**/build-main/planning/supplements", async route => {
    submitted.push(route.request().postDataJSON());
    await pending.promise;
    state.saved.push({ kind: "supplement", answer, run_id: "new-run" });
    await route.fulfill({ json: { run_id: "new-run" } });
  });
  try {
    await input.press("Control+Enter");
    await expect.poll(() => submitted.length).toBe(1);
    await input.press("Meta+Enter");
    await expect(page.getByRole("button", { name: "发送中" })).toBeDisabled();
  } finally { pending.resolve(); }
  const thread = page.locator(".agent-transcript");
  await expect(thread.getByText(answer, { exact: true })).toHaveCount(1);
  await expect(page.locator(".agent-receipt")).toContainText("等待新一轮规划");
  await expect(page.getByText(answer, { exact: true })).toHaveCount(1);
  await expect(input).toHaveCount(0);
  await expect(collapse).toHaveCount(0);
  state.run = "new-run";
  state.modelRead = true;
  await page.clock.fastForward(3100);
  await expect(thread).toContainText("我会在打包时保留调试符号");
  await expect(thread.getByText(answer, { exact: true })).toHaveCount(1);
  await expect(thread.locator('[data-role="supplement"]')).toContainText("补充要求");
  await expect(input).toHaveValue("");
  await expect(input).not.toBeFocused();
  await expect(page.getByRole("button", { name: "恢复上轮草稿" })).toHaveCount(0);
  expect(submitted).toEqual([{ run_id: "initial-run", message: answer }]);
});

test("supplement retries a failed request but never submits to a replacement run", async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 740 });
  await page.context().addCookies([{ name: "artifactory-locale", value: "en", url: "http://127.0.0.1" }]);
  await page.addInitScript(() => localStorage.setItem("artifactory-theme", "dark"));
  const state = await openPlanning(page, { status: "replanning", purpose: "revision", en: true });
  const runs: string[] = [];
  await page.route("**/build-main/planning/supplements", route => {
    runs.push(route.request().postDataJSON().run_id);
    if (runs.length === 1) return route.fulfill({ status: 500, json: { error: "internal server error" } });
    state.run = "replacement";
    return route.fulfill({ status: 409, json: { error: "planning run changed" } });
  });
  const add = page.getByRole("button", { name: "Add requirements" });
  const input = page.getByRole("textbox", { name: "Add requirements" });
  const send = page.getByRole("button", { name: "Send and replan" });
  await expect(input).toBeInViewport();
  await input.fill("Keep debug symbols");
  await expect(input).toHaveAccessibleDescription(/calls the model again/);
  await expect(send).toBeInViewport({ ratio: 1 });
  await input.fill("Keep debug symbols\n".repeat(16));
  await expect(send).toBeInViewport({ ratio: 1 });
  await input.fill("Keep debug symbols");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: info.outputPath("agent-replan.png"), scale: "css" });
  await send.click();
  await expect(page.getByText(/Check the chat before trying again/)).toBeVisible();
  await expect(input).toHaveValue("Keep debug symbols");
  await send.click();
  await expect(page.getByText(/Planning has changed/)).toBeVisible();
  await expect(input).toHaveCount(0);
  await add.click();
  await expect(input).toHaveValue("");
  await expect(send).toBeDisabled();
  await page.getByRole("button", { name: "Restore previous draft" }).click();
  await expect(input).toHaveValue("Keep debug symbols");
  await expect(input).toBeFocused();
  expect(runs).toEqual(["initial-run", "initial-run"]);
});

test("an incoming question closes the expanded supplement and keeps the latest edits for recovery", async ({ page }) => {
  const state = await openPlanning(page, { prompt: true });
  const writes: string[] = [];
  page.on("request", request => {
    if (request.method() === "POST" && /supplements|clarifications/.test(request.url())) writes.push(request.url());
  });
  const note = "保留调试符号。\n".repeat(20);
  const supplement = page.getByRole("textbox", { name: "补充要求" });
  await supplement.fill(note);
  await page.getByRole("button", { name: "展开草稿" }).click();
  const dialog = page.getByRole("dialog", { name: "编辑草稿" });
  const editor = dialog.getByRole("textbox");
  await editor.fill(note + "仅打包 arm64。");
  await editor.press("Meta+Enter");
  await expect(dialog).toBeVisible();
  state.asking = true;
  await page.clock.fastForward(1500);
  await expect(dialog).toHaveCount(0);
  const input = page.getByRole("textbox", { name: "补充说明" });
  await expect(input).toHaveValue("");
  const recover = page.getByRole("button", { name: "插入未发送的补充", exact: true });
  await expect(recover).toHaveAccessibleDescription(note.replaceAll("\n", " ").slice(0, 96) + "…");
  expect(await recover.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await recover.press("Enter");
  await expect(input).toHaveValue(note + "仅打包 arm64。");
  expect(writes).toEqual([]);
});

test("an incoming question allows explicit recovery of the interrupted note", async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 440 });
  const state = await openPlanning(page, { prompt: true });
  await page.getByRole("button", { name: "展开对话" }).click();
  const note = "保留调试符号";
  await page.getByRole("list", { name: "Agent 对话" }).getByText(/正在检查签名配置/).click();
  await page.getByRole("button", { name: "引用", exact: true }).click();
  await page.getByRole("textbox", { name: "补充要求" }).fill(note);
  state.asking = true;
  await page.clock.fastForward(1500);
  const input = page.getByRole("textbox", { name: "补充说明" });
  await expect(input).toHaveValue("");
  await page.getByRole("button", { name: "使用默认签名" }).click();
  const recover = page.getByRole("button", { name: "插入未发送的补充", exact: true });
  await page.screenshot({ path: info.outputPath("recover-question.png"), scale: "css" });
  await expect(recover).toBeInViewport({ ratio: 1 });
  await expect(recover).toContainText(note);
  await expect(recover).toHaveAccessibleDescription(/保留调试符号/);
  await recover.click();
  await expect(recover).toHaveCount(0);
  await expect(input).toBeFocused();
  await expectReply(input, "使用默认签名", note);
  await expect(page.locator(".agent-quote")).toContainText("正在检查签名配置");
  await page.getByRole("button", { name: "移除引用" }).click();
  await expectReply(input, "使用默认签名", note);
  await page.getByRole("button", { name: "暂不签名" }).click();
  await expectReply(input, "暂不签名", note);
});

test("supplement changed by another operator needs explicit draft recovery", async ({ page }) => {
  const state = await openPlanning(page);
  const add = page.getByRole("button", { name: "补充要求", exact: true });
  const input = page.getByRole("textbox", { name: "补充要求", exact: true });
  await expect(input).toBeInViewport();
  await input.fill(answer);
  state.run = "other-user-run";
  await page.clock.fastForward(3100);
  await expect(add).toBeVisible();
  await add.click();
  await expect(input).toHaveValue("");
  const recover = page.getByRole("button", { name: "恢复上轮草稿" });
  await recover.click();
  await expect(input).toHaveValue(answer);
  await expect(recover).toHaveCount(0);
  const requests: unknown[] = [];
  await page.route("**/build-main/planning/supplements", route => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ json: { run_id: "next" } });
  });
  await page.getByRole("button", { name: "补充并重新规划" }).click();
  await expect.poll(() => requests).toEqual([{ run_id: state.run, message: answer }]);
});

for (const options of [{ viewer: true }, { pinned: false }, { purpose: "placement" }, { status: "running" }]) {
  test(`supplement stays hidden for ${JSON.stringify(options)}`, async ({ page }) => {
    await openPlanning(page, options);
    await expect(page.getByRole("button", { name: "补充要求" })).toHaveCount(0);
    await expect(page.locator(".agent-current textarea")).toHaveCount(0);
  });
}

async function followBuild(page: Page, snapshot: Build, logAttempts: string[] = []) {
  await page.clock.install();
  const events = await fixtureAPI(page, "viewer");
  await page.route("**/builds/build-main/logs?*", route => {
    logAttempts.push(new URL(route.request().url()).searchParams.get("attempt_id") ?? "");
    return route.fulfill({ json: { logs: [], next_before: null } });
  });
  await page.route("**/projects/by-slug/desktop-client/builds/128", route => route.fulfill({ json: snapshot }));
  await page.route("**/builds/build-main/events", route => route.fulfill({
    contentType: "text/event-stream", body: `retry: 1000\nevent: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`,
  }));
  await page.route("**/planning/conversations", route => route.fulfill({ json: { conversations: [
    { run_id: "main", generation: 1, started_at: build.created_at, status: "succeeded" },
  ] } }));
  await page.route("**/planning/conversations/main/1/messages?*", route => route.fulfill({ json: {
    messages: [
      { sequence: 1, kind: "message", created_at: build.created_at, payload: { role: "assistant", content: "已确定 macOS 和 Linux 的打包步骤。" } },
      { sequence: 2, kind: "proposal_submitted", created_at: build.created_at, payload: { name: "submit_plan", proposal_id: "p",
        arguments: { plan: { summary: "先编译桌面应用，再验证安装包和签名。" } } } },
      { sequence: 3, kind: "proposal_result", created_at: build.created_at, payload: { name: "submit_plan", proposal_id: "p",
        result: { accepted: true, plan_revision_id: "v2" } } },
    ], next_cursor: null,
  } }));
  await page.goto(path);
  await page.getByRole("tab", { name: "Agent", exact: true }).click();
  await expect(page.locator(".agent-transcript")).toContainText("再验证安装包和签名");
  return events;
}

test("agent progress follows execution and opens the actual artifacts on completion", async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 740 });
  const snapshot: Build = { ...build, current_plan_id: "v2", artifacts: [] };
  const events = await followBuild(page, snapshot);
  const progress = page.locator(".agent-progress");
  await expect(progress).toContainText("正在执行构建");
  await expect(progress).toContainText("macos · verify");
  await page.screenshot({ path: info.outputPath("agent-execution.png"), scale: "css" });
  snapshot.jobs = snapshot.jobs!.map(job => ({ ...job, status: "succeeded" }));
  snapshot.status = "succeeded";
  snapshot.artifacts = [...build.artifacts!, { ...build.artifacts![0], id: "failed-attempt", attempt_status: "failed" }];
  await page.clock.fastForward(1500);
  await expect(progress).toContainText("构建已完成");
  await expect(progress).toContainText("已归档 1 项制品");
  await expect(progress).not.toContainText("verify");
  const open = page.getByRole("button", { name: "查看制品", exact: true });
  await expect(open).toBeInViewport();
  await page.screenshot({ path: info.outputPath("agent-finished.png"), scale: "css" });
  await open.click();
  const tab = page.getByRole("tab", { name: "制品", exact: true });
  await expect(tab).toBeFocused();
  await expect(tab).toBeInViewport();
  await expect(page.locator(".build-detail-output")).toContainText("DesktopClient.zip");
  expect(events.writes).toEqual([]);
});

test("agent progress selects the failed target and ignores steps from older plans", async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 740 });
  await page.context().addCookies([{ name: "artifactory-locale", value: "en", url: "http://127.0.0.1" }]);
  await page.addInitScript(() => localStorage.setItem("artifactory-theme", "dark"));
  const [mac, linux] = build.jobs!;
  const previous = mac.attempts[0];
  const logAttempts: string[] = [];
  const events = await followBuild(page, { ...build, current_plan_id: "v2", status: "failed", jobs: [
    { ...mac, status: "succeeded" },
    { ...linux, status: "failed", plan_revision_id: "v2", attempts: [
      { ...previous, status: "failed", plan_revision_id: "v1", steps: [{ ...previous.steps[0], status: "failed", name: "stale" }] },
    ] },
  ] }, logAttempts);
  await expect(page.locator(".agent-progress")).toContainText("linux");
  await expect(page.locator(".agent-progress")).not.toContainText("stale");
  expect(logAttempts).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: info.outputPath("agent-failed.png"), scale: "css" });
  await page.getByRole("button", { name: "View execution" }).click();
  await expect(page.getByRole("tab", { name: "Execution", exact: true })).toBeFocused();
  await expect(page.locator(".target-button[aria-pressed=true]")).toContainText("linux");
  await expect(page.getByRole("log")).toHaveAttribute("aria-busy", "false");
  expect(logAttempts).toEqual([]);
  await page.locator(".target-button").filter({ hasText: "macos" }).click();
  await expect.poll(() => logAttempts).toEqual([previous.id]);
  expect(events.writes).toEqual([]);
});

test("agent progress opens the existing error dialog and restores focus", async ({ page }) => {
  await followBuild(page, { ...build, status: "failed", jobs: [], artifacts: [], error: "Model endpoint unavailable" });
  const open = page.getByRole("button", { name: "查看错误", exact: true });
  await open.click();
  await expect(page.getByRole("dialog")).toContainText("Model endpoint unavailable");
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();
});

async function openQuestion(page: Page, viewer = false, prompt = question) {
  await fixtureAPI(page, viewer ? "viewer" : "admin");
  const snapshot = { ...build, status: "needs_input", jobs: [], clarification: { question: prompt } };
  await page.route("**/api/v1/projects/by-slug/desktop-client/builds/128", route => route.fulfill({ json: snapshot }));
  await page.route("**/api/v1/builds/build-main/events", route => route.fulfill({
    contentType: "text/event-stream", body: `retry: 600000\nevent: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`,
  }));
  let sessions = 0;
  await page.route("**/planning/conversations", route => {
    sessions++;
    return route.fulfill({ json: { conversations: [{
      run_id: "plan", generation: 1, started_at: build.created_at, status: "succeeded", model: "test-model",
    }] } });
  });
  const context = (clarifications: unknown[]) => ({
    role: "user", content: JSON.stringify({ build_id: build.id, goal: "构建桌面客户端", project_context: { clarifications } }),
  });
  const prior = [{ question: { question: "需要哪个平台的安装包？" }, answer: "macOS，Apple 芯片。" }];
  const payloads = [
    context([]),
    { role: "assistant", content: [{ type: "text", text: "我会先检查项目的打包配置。" },
      { type: "toolCall", name: "read_file", id: "read", arguments: { path: "package.json" } }] },
    { role: "toolResult", toolCallId: "read", toolName: "read_file", isError: false, content: "ok" },
    context(prior), context(prior),
    { role: "assistant", content: "已找到 **macOS** 构建目标，可以生成 `arm64` 安装包。" },
  ];
  await page.route("**/planning/conversations/plan/1/messages?*", route => route.fulfill({ json: {
    messages: payloads.map((payload, index) => ({ sequence: index + 1, kind: "message", payload, created_at: build.created_at })),
    next_cursor: null,
  } }));
  await page.goto(path);
  await expect(page.locator(".build-process .agent-reply")).toContainText(prompt);
  return () => sessions;
}

test("reply on process, read the conversation and send exactly once", async ({ page }, info) => {
  const reads = await openQuestion(page);
  const input = page.getByRole("textbox", { name: "补充说明" });
  const send = page.getByRole("button", { name: "发送并继续", exact: true });
  const submissions: string[] = [];
  const pending = Promise.withResolvers<void>();
  await page.route("**/build-main/clarifications", async route => {
    submissions.push(route.request().postDataJSON().answer);
    await pending.promise;
    await route.fulfill({ json: { ok: true } });
  });
  await expect(send).toBeDisabled();
  const emptyHeight = await input.evaluate(node => node.clientHeight);
  await input.fill("构".repeat(2667));
  await expect(send).toBeDisabled();
  await expect(input).toHaveAttribute("aria-invalid", "true");
  await expect(input).toHaveAccessibleDescription(/回答不能超过 8,000 字节/);
  expect(await input.evaluate(node => node.clientHeight)).toBeGreaterThan(emptyHeight);
  await expect(send).toBeInViewport({ ratio: 1 });
  await input.fill(answer);
  await expect.poll(() => input.evaluate(node => node.clientHeight)).toBe(emptyHeight);
  await expect(send).toBeEnabled();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: info.outputPath("agent-reply.png"), scale: "css", fullPage: true });
  expect(reads()).toBe(0);
  await page.getByRole("button", { name: "Agent 对话" }).click();
  const thread = page.locator(".agent-transcript");
  await expect(thread.getByText("macOS，Apple 芯片。")).toHaveCount(1);
  await expect(thread.locator("strong")).toHaveText("macOS");
  const read = thread.getByRole("button", { name: /读取文件.*package.json/ });
  await read.click();
  const inspector = page.getByRole("dialog", { name: "动作详情" });
  await expect(inspector.getByText("ok", { exact: true })).toBeVisible();
  await inspector.getByRole("tab", { name: "参数", exact: true }).click();
  await expect(inspector.locator(".agent-inspection-title")).toHaveText("package.json");
  await expect(inspector.getByRole("tabpanel", { name: "参数" }).getByText("package.json", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(inspector).toHaveCount(0);
  await expect(read).toBeFocused();
  await page.getByRole("button", { name: "当前问题" }).press("Enter");
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(answer);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: info.outputPath("agent-chat.png"), scale: "css", fullPage: true });
  await page.getByRole("button", { name: "操作记录", exact: true }).click();
  await expect(page.locator(".audit-workspace")).toBeVisible();
  await page.getByRole("tab", { name: "计划", exact: true }).click();
  await expect(input).toHaveValue(answer);
  await expect.poll(() => input.evaluate((node: HTMLTextAreaElement) => node.selectionStart)).toBe(answer.length);
  await input.press("Enter");
  await expect(input).toHaveValue(answer + "\n");
  await input.fill(answer);
  try {
    await input.press("Control+Enter");
    await expect.poll(() => submissions).toEqual([answer]);
    await page.getByRole("tab", { name: "过程", exact: true }).click();
    await expect(page.getByRole("button", { name: "发送中", exact: true })).toBeDisabled();
    await input.press("Meta+Enter");
  } finally { pending.resolve(); }
  await expect(page.locator(".agent-sent")).toContainText(answer);
  expect(submissions).toEqual([answer]);
});

test("focused chat keeps one editor, the draft selection and the tool inspector", async ({ page }, info) => {
  await page.clock.install();
  const sessions = await openQuestion(page);
  await page.getByRole("button", { name: "Agent 对话" }).click();
  const history = page.getByRole("region", { name: "对话历史" });
  const input = page.getByRole("textbox", { name: "补充说明" });
  const expand = page.getByRole("button", { name: "展开对话" });
  const collapse = page.getByRole("button", { name: "收起对话" });
  await expect(page.locator(".agent-transcript")).toContainText("arm64");
  await input.fill(answer);
  await input.press("Shift+ArrowLeft");
  const count = sessions();
  await expect(expand).toBeInViewport();
  await expand.press("Enter");
  await expect(collapse).toBeFocused();
  await expect(history).toBeInViewport();
  await expect(history.getByText(question, { exact: true })).toBeInViewport();
  await expect(page.locator(".workspace-topbar")).toBeHidden();
  await expect(page.getByRole("tab", { name: "Agent", exact: true })).toHaveCount(0);
  await expect(page.locator('textarea[name="answer"]')).toHaveCount(1);
  await expect(input).toHaveAccessibleDescription(/安装包需要签名吗/);
  await expect(input).toHaveValue(answer);
  await expect(input).toBeInViewport();
  await page.keyboard.press("Tab");
  await expect(history).toBeFocused();
  await input.focus();
  await page.screenshot({ path: info.outputPath("agent-focus.png"), scale: "css" });
  expect(await page.evaluate(() => [document.documentElement.scrollWidth - innerWidth, document.documentElement.scrollHeight - innerHeight])).toEqual([0, 0]);
  const read = history.getByRole("button", { name: /读取文件.*package.json/ });
  await read.click();
  await expect(page.getByRole("dialog", { name: "动作详情" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(read).toBeFocused();
  await expect(collapse).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(expand).toBeFocused();
  await expect(expand).toBeInViewport();
  await expect(input).toHaveValue(answer);
  expect(await input.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd])).toEqual([answer.length - 1, answer.length]);
  expect(sessions()).toBe(count);
});

test("focused supplement handles a short viewport and Escape collapses the editor first", async ({ page }, info) => {
  await page.context().addCookies([{ name: "artifactory-locale", value: "en", url: "http://127.0.0.1" }]);
  await page.addInitScript(() => localStorage.setItem("artifactory-theme", "dark"));
  await openPlanning(page, { en: true });
  const expand = page.getByRole("button", { name: "Expand chat" });
  await expand.click();
  const input = page.getByRole("textbox", { name: "Add requirements" });
  await expect(input).toBeInViewport();
  await input.click();
  await expect(input).toBeFocused();
  await input.fill("Keep debug symbols");
  await page.screenshot({ path: info.outputPath("agent-focus-editor.png"), scale: "css" });
  await page.setViewportSize({ width: 320, height: 440 });
  await expect(input).toBeInViewport();
  await expect(page.getByRole("button", { name: "Send and replan" })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("button", { name: "Collapse chat" })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  await input.press("Escape");
  const resume = page.getByRole("button", { name: "Resume editing" });
  await expect(resume).toBeFocused();
  await expect(page.getByRole("region", { name: "Chat history" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(expand).toBeFocused();
  await resume.click();
  await expect(input).toHaveValue("Keep debug symbols");
});

test("focused long questions scroll separately while the answer stays editable", async ({ page }) => {
  await openQuestion(page, false, "构建需要确认签名身份。\n".repeat(90) + question);
  const submissions: string[] = [];
  await page.route("**/build-main/clarifications", route => {
    submissions.push(route.request().postDataJSON().answer);
    return route.fulfill({ json: { ok: true } });
  });
  await page.getByRole("button", { name: "Agent 对话" }).click();
  await page.getByRole("button", { name: "展开对话" }).click();
  const history = page.getByRole("region", { name: "对话历史" });
  const input = page.getByRole("textbox", { name: "补充说明" });
  const send = page.getByRole("button", { name: "发送并继续" });
  const goal = history.getByRole("list", { name: "Agent 对话" }).getByText("构建桌面客户端", { exact: true });
  await history.press("Home");
  await expect(goal).toBeInViewport();
  await input.fill(answer.repeat(20));
  await expect(input).toBeInViewport({ ratio: 1 });
  await expect(send).toBeInViewport({ ratio: 1 });
  await expect(goal).toBeInViewport();
  await page.getByRole("button", { name: "当前问题" }).click();
  await expect(input).toBeFocused();
  await expect.poll(() => history.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeLessThanOrEqual(1);
  await input.fill(answer);
  await input.press("Control+Enter");
  await expect(history.getByText(answer, { exact: true })).toHaveCount(1);
  await expect(page.locator(".agent-receipt")).toContainText("等待构建更新");
  await expect(page.getByRole("button", { name: "当前问题" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "收起对话" })).toBeVisible();
  expect(submissions).toEqual([answer]);
});

test("focused progress exits to the selected tab and resets the reading layout", async ({ page }) => {
  await followBuild(page, { ...build, current_plan_id: "v2", artifacts: [] });
  const expand = page.getByRole("button", { name: "展开对话" });
  await expand.click();
  await page.getByRole("button", { name: "查看执行", exact: true }).click();
  const execution = page.getByRole("tab", { name: "执行", exact: true });
  await expect(execution).toBeFocused();
  await expect(execution).toBeInViewport();
  await page.getByRole("tab", { name: "Agent", exact: true }).click();
  await expect(expand).toBeInViewport();
});

test("returning to chat with arrow keys keeps focus in the tab list", async ({ page }) => {
  await openQuestion(page);
  await page.getByRole("button", { name: "Agent 对话" }).click();
  await expect(page.locator(".agent-switch button").first()).toBeFocused();
  const audit = page.getByRole("tab", { name: "Agent", exact: true });
  await audit.press("ArrowLeft");
  const targets = page.getByRole("tab", { name: "目标", exact: true });
  await expect(targets).toBeFocused();
  await targets.press("ArrowRight");
  await expect(audit).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(targets).toBeFocused();
});

test("a saved reply stays in the chat before and after the next planning context arrives", async ({ page }, info) => {
  await page.clock.install();
  await openQuestion(page);
  let resumed = false;
  const clarifications = [
    { question: { question: "需要哪个平台的安装包？" }, answer: "macOS，Apple 芯片。" },
    { question: { question }, answer },
  ];
  await page.route("**/build-main/clarifications", route => route.fulfill({ json: { ok: true } }));
  await page.route("**/projects/by-slug/desktop-client/builds/128", route => route.fulfill({ json: {
    ...build, jobs: [], status: "planning", clarification: null, planning_context: { clarifications },
  } }));
  await page.route("**/planning/conversations", route => resumed ? route.fulfill({ json: { conversations: [
    { run_id: "plan", generation: 1, started_at: build.created_at, status: "succeeded" },
    { run_id: "follow-up", generation: 1, started_at: build.created_at, status: "running" },
  ] } }) : route.fallback());
  await page.route("**/planning/conversations/follow-up/1/messages?*", route => route.fulfill({ json: {
    messages: [
      { role: "user", content: JSON.stringify({ build_id: build.id, goal: "构建桌面客户端", project_context: { clarifications } }) },
      { role: "assistant", content: "我会核对签名配置。" },
    ].map((payload, index) => ({ sequence: index + 1, kind: "message", payload, created_at: new Date(Date.parse(build.created_at) + 1000).toISOString() })),
    next_cursor: null,
  } }));
  await page.getByRole("button", { name: "Agent 对话" }).click();
  const thread = page.locator(".agent-transcript");
  await expect(thread).toContainText("已找到");
  await page.getByRole("textbox", { name: "补充说明" }).fill(answer);
  await page.getByRole("button", { name: "发送并继续" }).click();
  await expect(page.locator(".agent-current textarea")).toHaveCount(0);
  await expect(thread.getByText(answer, { exact: true })).toHaveCount(1);
  await expect(thread.getByText(question, { exact: true })).toHaveCount(1);
  await expect(page.locator(".agent-progress")).toContainText("正在生成构建计划");
  await page.screenshot({ path: info.outputPath("agent-resumed.png"), scale: "css" });
  resumed = true;
  await page.clock.fastForward(3100);
  await expect(thread).toContainText("我会核对签名配置。");
  await expect(thread.getByText(answer, { exact: true })).toHaveCount(1);
  await expect(thread.getByText(question, { exact: true })).toHaveCount(1);
  await expect(thread.getByText("macOS，Apple 芯片。")).toHaveCount(1);
});

test("live chat follows pagination through completion without advancing the action log", async ({ page }) => {
  await page.clock.install();
  await fixtureAPI(page);
  const snapshot = { ...build, status: "planning", jobs: [], artifacts: [] };
  await page.route("**/projects/by-slug/desktop-client/builds/128", route => route.fulfill({ json: snapshot }));
  await page.route("**/builds/build-main/events", route => route.fulfill({
    contentType: "text/event-stream", body: `retry: 600000\nevent: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`,
  }));
  let status = "running";
  const requests: number[] = [];
  await page.route("**/planning/conversations", route => route.fulfill({ json: { conversations: [
    { run_id: "paged", generation: 1, started_at: build.created_at, status },
  ] } }));
  await page.route("**/planning/conversations/paged/1/messages?*", route => {
    const after = Number(new URL(route.request().url()).searchParams.get("after"));
    requests.push(after);
    const sequence = after + 1;
    return route.fulfill({ json: {
      messages: [{ kind: "message", sequence, created_at: build.created_at,
        payload: { role: "assistant", content: `第 ${sequence} 页记录` } }],
      next_cursor: sequence < 5 ? sequence : null,
    } });
  });
  await page.goto(path);
  await page.getByRole("tab", { name: "Agent", exact: true }).click();
  const thread = page.locator(".agent-transcript");
  await expect(thread).toContainText("第 1 页记录");
  await page.getByRole("button", { name: "操作记录", exact: true }).click();
  await page.clock.fastForward(3100);
  expect(requests).toEqual([0]);
  await page.getByRole("button", { name: "对话", exact: true }).click();
  await page.clock.fastForward(3100);
  await expect(thread).toContainText("第 2 页记录", { timeout: 2500 });
  status = "succeeded";
  for (let i = 0; i < 4; i++) await page.clock.runFor(3100);
  await expect(thread).toContainText("第 5 页记录");
  await expect(thread.locator(".agent-turn[data-role=agent]")).toHaveCount(5);
  await expect(page.getByRole("button", { name: "加载更多消息" })).toHaveCount(0);
  await page.clock.fastForward(6100);
  expect(requests).toEqual([0, 1, 2, 3, 4]);
});

test("long chats follow the tail, pause while reading and resume on demand", async ({ page }, info) => {
  await page.clock.install();
  await fixtureAPI(page);
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 740 });
  const snapshot = { ...build, status: "planning", jobs: [] };
  await page.route("**/projects/by-slug/desktop-client/builds/128", route => route.fulfill({ json: snapshot }));
  await page.route("**/builds/build-main/events", route => route.fulfill({
    contentType: "text/event-stream", body: `retry: 600000\nevent: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`,
  }));
  await page.route("**/planning/conversations", route => route.fulfill({ json: { conversations: [
    { run_id: "long", generation: 1, started_at: build.created_at, status: "running" },
  ] } }));
  let count = 30;
  await page.route("**/planning/conversations/long/1/messages?*", route => {
    const after = Number(new URL(route.request().url()).searchParams.get("after"));
    return route.fulfill({ json: {
      messages: Array.from({ length: count - after }, (_, i) => ({
        kind: "message", sequence: after + i + 1, created_at: build.created_at,
        payload: { role: "assistant", content: `已检查第 ${after + i + 1} 个构建目标。` },
      })), next_cursor: null,
    } });
  });
  await page.goto(path);
  await page.getByRole("tab", { name: "Agent", exact: true }).click();
  const message = (n: number) => page.locator(".agent-transcript").getByText(`已检查第 ${n} 个构建目标。`);
  await expect(message(30)).toBeInViewport();
  count = 35;
  await page.clock.fastForward(3100);
  await expect(message(35)).toBeInViewport();
  await page.locator(".agent-updates summary").press("Enter");
  await message(12).evaluate(node => node.scrollIntoView({ block: "center" }));
  await expect(page.getByRole("button", { name: "回到底部" })).toBeInViewport();
  const top = await message(12).evaluate(node => node.getBoundingClientRect().top);
  const expand = page.getByRole("button", { name: "展开对话" });
  const collapse = page.getByRole("button", { name: "收起对话" });
  await expand.click();
  await expect(collapse).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBeLessThanOrEqual(1);
  await expect(message(12)).toBeInViewport();
  await expect(page.getByRole("button", { name: "回到底部" })).toBeInViewport();
  const expandedTop = await message(12).evaluate(node => node.getBoundingClientRect().top);
  count = 39;
  await page.clock.fastForward(3100);
  await expect(message(39)).toBeAttached();
  await expect(message(39)).not.toBeInViewport();
  const jump = page.getByRole("button", { name: "新消息" });
  await expect(jump).toBeInViewport();
  expect(await message(12).evaluate(node => node.getBoundingClientRect().top)).toBeCloseTo(expandedTop, 0);
  await page.screenshot({ path: info.outputPath("agent-focus-unread.png"), scale: "css" });
  await collapse.click();
  await expect(jump).toBeInViewport();
  expect(await message(12).evaluate(node => node.getBoundingClientRect().top)).toBeCloseTo(top, 0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: info.outputPath("agent-reading.png"), scale: "css" });
  await jump.click();
  await expect(message(39)).toBeInViewport();
  await expect(jump).toHaveCount(0);
  await expand.click();
  count = 42;
  await page.clock.fastForward(3100);
  await expect(message(42)).toBeInViewport();
  await collapse.click();
  await expect(message(42)).toBeInViewport();
  await page.getByRole("button", { name: "操作记录", exact: true }).click();
  await expect(page.getByRole("searchbox")).toBeInViewport();
});

test("chat keeps rejected proposals inside their action group and opens the exact record across pages", async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 740 });
  await page.context().addCookies([{ name: "artifactory-locale", value: "en", url: "http://127.0.0.1" }]);
  await page.addInitScript(() => localStorage.setItem("artifactory-theme", "dark"));
  await fixtureAPI(page);
  await page.route("**/projects/by-slug/desktop-client/builds/128", route => route.fulfill({ json: {
    ...build, status: "succeeded", jobs: [], goal: "Package the desktop app",
  } }));
  await page.route("**/planning/conversations", route => route.fulfill({ json: { conversations: [
    { run_id: "plan", generation: 1, started_at: build.created_at, status: "succeeded" },
  ] } }));
  const messages = [
    ["message", { role: "assistant", content: "Checking the package metadata." }],
    ["message", { role: "assistant", content: [
      { type: "toolCall", id: "read", name: "read_file", arguments: { path: "package.json" } },
      { type: "toolCall", id: "submit", name: "submit_plan", arguments: { plan: { summary: "Rejected plan text" } } },
    ] }],
    ["message", { role: "toolResult", toolCallId: "read", toolName: "read_file", content: "File content" }],
    ["proposal_submitted", { proposal_id: "declined", tool_call_id: "submit", name: "submit_plan" }],
    ["proposal_result", { proposal_id: "declined", name: "submit_plan", result: { accepted: false, error: "Missing platform" } }],
    ["proposal_submitted", { proposal_id: "accepted", name: "submit_plan", arguments: { plan: { summary: "Accepted plan text" } } }],
    ["proposal_result", { proposal_id: "accepted", name: "submit_plan", result: { accepted: true } }],
  ].map(([kind, payload], i) => ({ sequence: i + 1, kind, payload, created_at: build.created_at }));
  await page.route("**/planning/conversations/plan/1/messages?*", route => {
    const more = new URL(route.request().url()).searchParams.get("after") === "4";
    return route.fulfill({ json: { messages: more ? messages.slice(4) : messages.slice(0, 4), next_cursor: more ? null : 4 } });
  });
  await page.goto(path);
  await page.getByRole("button", { name: "Agent chat", exact: true }).click();
  const thread = page.locator(".agent-transcript");
  await expect(thread.getByText("Package the desktop app")).toBeVisible();
  await expect(thread.locator("details")).not.toHaveAttribute("open");
  await expect(thread.getByText("Rejected plan text")).toHaveCount(0);
  await page.getByRole("button", { name: /Load more messages/ }).click();
  await expect(thread.getByText("Accepted plan text")).toBeVisible();
  await expect(thread.getByText("Rejected plan text")).toHaveCount(0);
  const group = thread.locator("details");
  await expect(group.locator("summary")).toContainText("1 rejected");
  await expect(group.locator("summary")).not.toContainText("failed");
  await group.locator("summary").click();
  await page.getByRole("button", { name: "Expand chat" }).click();
  await expect(group).toHaveAttribute("open");
  const rejected = group.getByRole("button", { name: /rejected/i });
  expect(await rejected.locator(".status-label").evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await rejected.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Missing platform")).toBeVisible();
  await expect(dialog.locator(".audit-detail-body")).not.toContainText("false");
  await expect(dialog.getByText("File content")).toHaveCount(0);
  await expect(page.getByText(/No fixture for/)).toHaveCount(0);
  expect(await dialog.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: info.outputPath("agent-action.png"), scale: "css" });
  await page.keyboard.press("Escape");
  await expect(rejected).toBeFocused();
  await page.getByRole("button", { name: "Collapse chat" }).click();
  await expect(group).toHaveAttribute("open");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: info.outputPath("agent-tools.png"), scale: "css" });
});

test("a viewer can read a pending question and the history without a composer", async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 740 });
  await page.addInitScript(() => localStorage.setItem("artifactory-theme", "dark"));
  await openQuestion(page, true);
  await expect(page.locator('textarea[name="answer"]')).toHaveCount(0);
  await page.getByRole("button", { name: "Agent 对话" }).click();
  await expect(page.locator(".agent-transcript")).toContainText("构建桌面客户端");
  await expect(page.locator(".agent-readonly")).toBeVisible();
  await expect(page.locator('textarea[name="answer"]')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  const audit = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(audit.violations.map(v => [v.id, v.nodes.map(node => node.target)])).toEqual([]);
  await page.getByRole("button", { name: "展开对话" }).click();
  await expect(page.locator(".agent-readonly")).toBeInViewport();
  await expect(page.locator('textarea[name="answer"]')).toHaveCount(0);
  const expandedAudit = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(expandedAudit.violations.map(v => [v.id, v.nodes.map(node => node.target)])).toEqual([]);
});
