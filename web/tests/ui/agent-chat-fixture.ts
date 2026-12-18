/**
 * [INPUT]: 依赖本地构建快照、规划活动、已保存消息与 Playwright 路由。
 * [OUTPUT]: 打开带指定构建目标、提问和候选答案的对话。分别核对所选答案和手写说明。记录回答与补充。模拟规划预览、项目名、已确认调用次数、文件追加与换代。按消息位置发送触摸手势。
 * [POS]: 阅读、预览和发送回归共用的对话夹具。测试可单独覆盖提交或刷新。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, type Locator, type Page } from "@playwright/test";
import { build, fixtureAPI, project, workspaceURL } from "./fixtures";

export const first = "桌面端支持 **macOS** 和 Linux。\n签名配置位于 `release.yml`。";
export const last = "已检查 macOS 签名配置，可以使用项目默认证书。";
export const note = "还要保留调试符号。";
export const run = "planning-run";

export async function expectReply(field: Locator, choice: string, text = "") {
  await expect(field).toHaveValue(text);
  await expect(field.page().locator('.agent-choices button[aria-pressed="true"]')).toHaveText([choice]);
  await expect(field).not.toHaveAttribute("required");
}

export async function touchMessage(page: Page, target: ReturnType<Page["locator"]>, offset = 40) {
  const bounds = (await target.boundingBox())!;
  const client = await page.context().newCDPSession(page);
  const x = Math.round(bounds.x + offset);
  const y = Math.round(bounds.y + bounds.height / 2);
  await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  return {
    move: (dx: number, dy = 0) => client.send("Input.dispatchTouchEvent", {
      type: "touchMove", touchPoints: [{ x: x + dx, y: y + dy }],
    }),
    async release(cancel = false) {
      await client.send("Input.dispatchTouchEvent", { type: cancel ? "touchCancel" : "touchEnd", touchPoints: [] });
      await client.detach();
    },
  };
}

export async function openChat(page: Page, options: {
  viewer?: boolean; planning?: boolean; dark?: boolean; long?: boolean; goal?: string; reply?: string; answer?: string;
  prompt?: { question: string; choices: string[] };
} = {}) {
  if (options.dark) {
    await page.context().addCookies([{ name: "artifactory-locale", value: "en", url: "http://127.0.0.1" }]);
    await page.addInitScript(() => localStorage.setItem("artifactory-theme", "dark"));
  }
  await fixtureAPI(page, options.viewer ? "viewer" : "admin");
  const status = options.planning ? "planning" : "needs_input";
  const snapshot = { ...build, goal: options.goal ?? build.goal, status, jobs: [], source_manifest_id: "fixed", clarification: options.planning ? null :
    { question: "需要签名吗？", choices: ["使用默认证书", "暂不签名"], ...options.prompt, run_id: run } };
  const sent: unknown[] = [];
  await page.route("**/projects/by-slug/desktop-client/builds/128", route => route.fulfill({ json: snapshot }));
  await page.route("**/builds/build-main/events", route => route.fulfill({
    contentType: "text/event-stream", body: `retry: 600000\nevent: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`,
  }));
  await page.route("**/builds/build-main/activity", route => route.fulfill({ json: {
    build_id: build.id, generated_at: build.created_at, source: null, events: [], truncated: false,
    planning: { plans: [], events: [], runs: [{ id: run, state: "leased", purpose: "initial", calls: 1, usage: {} }] },
  } }));
  await page.route("**/planning/conversations", route => route.fulfill({ json: { conversations: [
    { run_id: run, generation: 1, started_at: build.created_at, status: options.planning ? "running" : status },
  ] } }));
  const payloads = [
    { role: "assistant", content: first },
    { role: "assistant", content: [{ type: "toolCall", name: "read_file", id: "read", arguments: { path: "package.json" } }] },
    { role: "toolResult", toolCallId: "read", toolName: "read_file", isError: false, content: "tool-only" },
    { role: "user", content: "只需要 Apple 芯片版本。" },
    ...Array.from({ length: options.reply ? 0 : 24 }, (_, n) => ({ role: "assistant", content: "已检查第 " + (n + 1) + " 个平台的依赖。" })),
    ...(options.long ? [{ role: "assistant", content: "长消息。".repeat(4100) + "\n\n**末尾标记**" }] : []),
    { role: "assistant", content: last },
    ...(options.reply ? [{ role: "assistant", content: options.reply }] : []),
    ...(options.answer ? [{ role: "user", content: options.answer }] : []),
  ];
  await page.route("**/planning/conversations/*/1/messages?*", route => {
    const after = Number(new URL(route.request().url()).searchParams.get("after"));
    return route.fulfill({ json: {
      messages: payloads.map((payload, index) => ({ sequence: index + 1, kind: "message", payload, created_at: build.created_at })).slice(after),
      next_cursor: null,
      preview: options.planning ? { revision: 1, text: "暂时预览" } : null,
    } });
  });
  await page.route(options.planning ? "**/build-main/planning/supplements" : "**/build-main/clarifications", route => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ json: options.planning ? { run_id: "next-run" } : { ok: true } });
  });
  await page.goto(workspaceURL(`/projects/${project.slug}/builds/${build.number}`));
  await page.getByRole("tab", { name: "Agent", exact: true }).click();
  await expect(page.locator(".agent-transcript")).toContainText(last);
  return sent;
}

export const start = "项目使用 **Electron**，我在核对签名配置。";
export const finish = "安装包会保留调试符号，方便定位崩溃。";

export async function openPreview(page: Page, count = 1, viewer = false, en = false,
  { confirmedCalls, projectName }: { confirmedCalls?: number; projectName?: string } = {}) {
  await page.clock.install();
  const events = await fixtureAPI(page, viewer ? "viewer" : "admin");
  const snapshot = { ...build, project_name: projectName ?? build.project_name, status: "planning", jobs: [], source_manifest_id: "fixed",
    goal: en ? "Build a signed desktop app" : build.goal };
  const state = { run: "first", generation: 1, preview: { text: start, revision: 2 } as {text: string; revision: number} | undefined,
    files: [] as string[], complete: false, finalText: start + "\n\n" + finish, previewReads: 0, disconnect: false };
  await page.route("**/projects/by-slug/desktop-client/builds/128", route => route.fulfill({ json: snapshot }));
  await page.route("**/builds/build-main/events", route => route.fulfill({
    contentType: "text/event-stream", body: `retry: 600000\nevent: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`,
  }));
  await page.route("**/builds/build-main/activity", route => route.fulfill({ json: {
    build_id: build.id, generated_at: build.created_at, source: null, events: [], truncated: false,
    planning: { plans: [], events: [], runs: [
      { id: state.run, purpose: "initial", state: "leased", calls: confirmedCalls ?? 1, usage: {},
        runtime_unavailable: confirmedCalls !== undefined,
        runtime: confirmedCalls === undefined ? { generation: state.generation, calls: 1, status: "running", usage: {} } : undefined },
    ] },
  } }));
  await page.route("**/planning/conversations", route => route.fulfill({ json: { conversations: [
    { run_id: "first", generation: 1, started_at: build.created_at, status: "running" },
  ] } }));
  await page.route("**/planning/conversations/first/1/messages?*", route => {
    const params = new URL(route.request().url()).searchParams;
    const after = Number(params.get("after"));
    const live = params.get("preview") === "true";
    if (live) state.previewReads++;
    if (state.disconnect) return route.abort("failed");
    const intro = en ? "I checked the Electron packaging settings." : "我会先检查项目的打包配置。";
    const messages = Array.from({ length: count }, (_, i) => count === 1 ? intro :
      en ? `Checked dependencies for target ${i + 1}.` : `已检查第 ${i + 1} 个构建目标。`);
    if (state.complete) messages.push(state.finalText);
    const payloads: unknown[] = messages.map(content => ({ role: "assistant", content }));
    for (const [index, path] of state.files.entries()) {
      const id = "file-" + index;
      payloads.push({ role: "assistant", content: [{ type: "toolCall", id, name: "read_file", arguments: { path } }] },
        { role: "toolResult", toolCallId: id, content: "config " + index });
    }
    return route.fulfill({ json: {
      messages: payloads.map((payload, index) => ({ sequence: index + 1, kind: "message", created_at: build.created_at,
        payload })).slice(after),
      next_cursor: null, preview: live ? state.preview : undefined,
    } });
  });
  await page.goto(workspaceURL(`/projects/${project.slug}/builds/${build.number}`));
  await page.getByRole("tab", { name: "Agent", exact: true }).click();
  await expect(page.locator(".agent-preview")).toContainText("Electron");
  await expect(page.locator(".agent-progress")).toContainText(en ? "Writing a reply" : "正在回复");
  await expect(page.locator(".agent-progress")).not.toContainText("正在生成构建计划");
  return { state, snapshot, events };
}
