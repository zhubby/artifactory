/**
 * [INPUT]: 依赖分页终态会话、等待中的文件结果、澄清快照和平台回执。
 * [OUTPUT]: 验证切回对话后文件组保持展开、从全部消息返回后按路径查找、已读文件详情与返回、折叠组的文件直达与续读、滚动时的同名文件标题、计划标题、审计顺序、跨页缺失判定、异常分类与详情切换、失败原因与原文、焦点恢复。
 * [POS]: 构建对话中的操作与阅读回归。验证异常筛选、窄屏目录、键盘定位与无障碍。区分正文引用与文件详情。只请求本地模拟接口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { build, fixtureAPI, project, workspaceURL } from "./fixtures";

async function open(page: Page, en = false, many = false) {
  if (en) {
    await page.context().addCookies([{ name: "artifactory-locale", value: "en", url: "http://127.0.0.1" }]);
    await page.addInitScript(() => localStorage.setItem("artifactory-theme", "dark"));
  }
  const api = await fixtureAPI(page, "viewer");
  const reads: number[] = [];
  await page.route("**/projects/by-slug/desktop-client/builds/128", route => route.fulfill({ json: {
    ...build, jobs: [], status: "succeeded", goal: en ? "Build the desktop app" : "构建桌面客户端",
  } }));
  await page.route("**/planning/conversations", route => route.fulfill({ json: { conversations: [
    { run_id: "run", generation: 1, started_at: build.created_at, status: "succeeded" },
  ] } }));
  const file = (id: string, path: string) => ({ type: "toolCall", name: "read_file", id, arguments: { path } });
  const model = (content: unknown) => ({ kind: "message", payload: { role: "assistant", content } });
  const result = (toolCallId: string, content: string, isError = false) => ({
    kind: "message", payload: { role: "toolResult", toolCallId, content, isError },
  });
  const extra = many ? ["ci/build.yml", "ci/archive.yml", "ci/log.yml", "ci/verify.yml", "ci/package.yml", "ci/signing-settings.yaml",
    ...Array.from({ length: 12 }, (_, i) => "artifacts/output-" + i + ".yml")] : [];
  const messages = [
    model(en ? "Checking the build scripts." : "我会先核对构建脚本。"),
    model([file("a", "package.json"), file("b", "build.sh"), file("c", "README.md")]),
    result("a", "file contents"), result("b", "shell script"), result("c", "documentation"),
    model(en ? "Checking signing settings." : "再检查签名配置。"),
    model([...extra.map((path, i) => file("extra-" + i, path)), file("first", "signing.conf"), file("missing", "config.json"),
      file("last", "platform/desktop/release/signing/profiles/production/signing-settings.yaml")]),
    ...extra.map((_, i) => result("extra-" + i, "read " + i)),
    result("last", "profile unavailable", true), result("first", "signing file missing", true),
    model(en ? "Using the project defaults." : "使用项目默认配置。"),
    model([...(en ? [] : [{ type: "text", text: "生成安装包。" }]),
      { type: "toolCall", id: "plan", name: "submit_plan", arguments: { plan: { summary: en ? "Package the app." : "生成安装包。" } } }]),
    { kind: "proposal_submitted", payload: { name: "submit_plan", proposal_id: "p", tool_call_id: "plan" } },
    { kind: "proposal_result", payload: { name: "submit_plan", proposal_id: "p", result: { accepted: true, plan_revision_id: "v3" } } },
    result("plan", "echo only"),
  ].map((message, index) => ({ ...message, sequence: index + 1, created_at: build.created_at }));
  await page.route("**/planning/conversations/run/1/messages?*", route => {
    const after = Number(new URL(route.request().url()).searchParams.get("after"));
    reads.push(after);
    return route.fulfill({ json: { messages: after ? messages.slice(7) : messages.slice(0, 7), next_cursor: after ? null : 7 } });
  });
  await page.goto(workspaceURL(`/projects/${project.slug}/builds/${build.number}`));
  await page.getByRole("tab", { name: "Agent", exact: true }).click();
  await expect(page.locator(".agent-operations")).toHaveCount(2);
  return { reads, writes: api.writes };
}

for (const en of [false, true]) test(`long groups reveal issues first and restore the full sequence (${en ? "en" : "zh"})`, async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 560 });
  const { reads, writes } = await open(page, en, true);
  const group = page.locator(".agent-operations").last();
  const summary = group.locator("summary");
  const rows = group.locator(".agent-action");
  await summary.click();
  await expect(rows).toHaveCount(21);
  await expect(group.getByRole("button", { name: /Show all|展开全部/ })).toHaveCount(0);
  await summary.click();
  await page.getByRole("button", { name: en ? "Load more messages" : "加载更多消息" }).click();
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const shortcut = page.locator(".agent-issue");
  await expect(shortcut.locator("bdi").last()).toContainText("production/");
  expect(await shortcut.locator("bdi").last().evaluate(node => node.clientWidth)).toBeGreaterThan(24);
  await summary.click();
  const show = group.getByRole("button", { name: en ? "Show all 21 actions" : "展开全部 21 项" });
  await expect(show).toHaveAttribute("aria-expanded", "false");
  await expect(rows).toHaveCount(3);
  await expect(rows.first()).toContainText("signing.conf");
  await expect(rows.nth(1)).toContainText("config.json");
  await expect(rows.last().locator("bdi").last()).toContainText("production/");
  await expect(rows.last()).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath("agent-issues.png"), scale: "css", animations: "disabled" });
  await expect(show).toBeInViewport({ ratio: 1 });
  if (info.project.name === "mobile") expect((await show.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await rows.last().locator("bdi").last().evaluate(node => node.clientWidth)).toBeGreaterThan(24);
  const audit = await new AxeBuilder({ page }).include(".agent-operations[open]").withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(audit.violations.map(item => item.id)).toEqual([]);
  await rows.first().press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("1 / 3");
  await dialog.getByRole("button", { name: en ? "Next" : "下一条", exact: true }).press("ArrowLeft");
  await expect(dialog).toContainText("profile unavailable");
  await page.keyboard.press("Escape");
  await expect(rows.first()).toBeFocused();
  await page.setViewportSize({ width: info.project.name === "mobile" ? 375 : 1080, height: 800 });
  await page.locator(".agent-stream").evaluate(node => { node.scrollTop = node.scrollHeight; });
  await show.press("Enter");
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const filter = group.getByRole("button", { name: en ? "Issues only" : "只看异常" });
  await expect(filter).toBeFocused();
  await expect(filter).toBeInViewport({ ratio: 1 });
  await expect(rows).toHaveCount(21);
  await expect(rows.first()).toBeInViewport({ ratio: 1 });
  expect((await filter.boundingBox())!.y).toBeGreaterThanOrEqual((await summary.boundingBox())!.y + (await summary.boundingBox())!.height - 1);
  await expect(rows.first()).toContainText("build.yml");
  await expect(rows.nth(5).locator("bdi").last()).toHaveText("ci/");
  await expect(rows.last().locator("bdi").last()).toContainText("production/");
  expect(await group.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await filter.click();
  await expect(rows).toHaveCount(3);
  await show.press("Escape");
  await expect(summary).toBeFocused();
  await expect(shortcut).toBeVisible();
  expect(reads).toEqual([0, 7]);
  expect(writes).toEqual([]);
});

async function narratedReads(page: Page, en: boolean, mode: "done" | "split" | "late" | "browse" = "done") {
  const split = mode === "split";
  const late = mode === "late";
  if (late) await page.clock.install();
  if (en) {
    await page.context().addCookies([{ name: "artifactory-locale", value: "en", url: "http://127.0.0.1" }]);
    await page.addInitScript(() => localStorage.setItem("artifactory-theme", "dark"));
  }
  const api = await fixtureAPI(page);
  const notes = en ? ["I’ll check how the app is packaged.", "The desktop app uses Electron.",
    "Both DMG and ZIP builds are available.", "Signing uses the project certificate."]
    : ["我先核对打包配置。", "桌面端使用 Electron。", "项目支持 DMG 和 ZIP 两种格式。", "签名会用项目证书。"];
  const question = en ? "Which format should I build?" : "这次需要哪种安装包？";
  const paths = mode === "browse"
    ? ["apps/desktop/production/config.yml", "apps/desktop/staging/config.yml", "ci/package.sh", "ci/signing.yml"]
    : ["package.json", "desktop/builder.yml", "ci/package.sh", "ci/signing.yml"];
  const run = "run";
  const snapshot = { ...build, jobs: [], status: "needs_input", goal: en ? "Build the desktop app" : "构建桌面客户端",
    clarification: { question, choices: ["DMG", "ZIP"], run_id: run } };
  await page.route("**/projects/by-slug/desktop-client/builds/128", route => route.fulfill({ json: snapshot }));
  await page.route("**/builds/build-main/events", route => route.fulfill({
    contentType: "text/event-stream", body: `retry: 600000\nevent: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`,
  }));
  const session = { run_id: run, generation: 1, started_at: build.created_at, status: late ? "running" : "needs_input" };
  await page.route("**/planning/conversations", route => route.fulfill({ json: {
    conversations: split ? [session, { ...session, generation: 2 }] : [session],
  } }));
  const read = (i: number) => [
    { role: "assistant", content: notes[i] },
    { role: "assistant", content: [{ type: "toolCall", id: "read-" + i, name: "read_file", arguments: { path: paths[i] } }] },
    { role: "toolResult", toolCallId: "read-" + i, content: mode === "browse"
      ? JSON.stringify({ path: paths[i], content: ["target: macos\nsigning: true", "target: linux\n".repeat(70),
        "npm run package", "signing: false"][i] }) : "contents " + i },
  ];
  const messages = split ? [
    [...read(0), ...read(1), { role: "user", content: "只打包桌面端。" }, ...read(2)],
    [...read(3), ...read(0), { role: "assistant", content: "核对图标。" },
      ...read(2).slice(1, 2), { role: "toolResult", toolCallId: "read-2", isError: true, content: "missing icon" },
      ...read(1)],
  ] : [paths.flatMap((_, i) => read(i))];
  const deferred = late ? messages[0].pop() : undefined;
  for (const [i, items] of messages.entries()) {
    await page.route(`**/planning/conversations/run/${i + 1}/messages?*`, route => {
      const after = Number(new URL(route.request().url()).searchParams.get("after"));
      return route.fulfill({ json: {
        messages: items.slice(after).map((payload, n) => ({ sequence: after + n + 1, kind: "message", payload, created_at: build.created_at })),
        next_cursor: null,
      } });
    });
  }
  await page.goto(workspaceURL(`/projects/${project.slug}/builds/${build.number}`));
  await page.getByRole("button", { name: en ? "Agent chat" : "Agent 对话" }).click();
  const thread = page.locator(".agent-transcript");
  await expect(thread).toContainText(notes[3]);
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  return { thread, notes, question, paths, writes: api.writes, finish: async () => {
    if (deferred) messages[0].push(deferred);
    await page.clock.fastForward(3100);
  } };
}

for (const en of [false, true]) test(`narrated reads leave the question and reply together (${en ? "en" : "zh"})`, async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 600 });
  const { thread, notes, question, paths, writes } = await narratedReads(page, en);
  const field = page.getByRole("textbox", { name: en ? "Additional information" : "补充说明" });
  await field.fill("arm64");
  const suffix = en ? "-dark" : "";
  await page.screenshot({ path: info.outputPath("agent-narration" + suffix + ".png"), scale: "css" });
  const summary = thread.locator("summary");
  await expect(summary).toHaveCount(1);
  await expect(summary).toContainText(en ? "Read file · 4×" : "读取文件 · 4 次");
  const messages = thread.locator(".agent-turn[data-role=agent] .audit-document");
  await expect(messages).toHaveText([...notes, question]);
  const gaps = await messages.evaluateAll(nodes => nodes.slice(1).map((node, index) =>
    node.getBoundingClientRect().top - nodes[index].getBoundingClientRect().bottom));
  expect(gaps[2]).toBeLessThan(gaps[3]);
  await expect(thread.getByText(notes[0], { exact: true })).toBeInViewport({ ratio: 1 });
  await expect(thread.locator(".agent-question")).toBeInViewport({ ratio: 1 });
  await expect(field).toBeInViewport({ ratio: 1 });
  await summary.press("Enter");
  const rows = thread.locator(".agent-action");
  await expect(rows).toHaveCount(4);
  for (const [i, path] of paths.entries()) await expect(rows.nth(i).locator("code")).toHaveAttribute("title", path);
  await page.screenshot({ path: info.outputPath("agent-narration-files" + suffix + ".png"), scale: "css" });
  await rows.nth(2).press("Enter");
  await expect(page.getByRole("dialog")).toContainText("contents 2");
  await page.keyboard.press("Escape");
  await expect(rows.nth(2)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(summary).toBeFocused();
  await expect(field).toHaveValue("arm64");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: en ? "Action log" : "操作记录", exact: true }).click();
  await expect(page.locator(".audit-action-list .audit-action-copy > span")).toHaveText(
    notes.flatMap((note, i) => [note, paths[i]]));
  await page.getByRole("button", { name: en ? "Chat" : "对话", exact: true }).click();
  await expect(summary).toHaveCount(1);
  await expect(field).toHaveValue("arm64");
  expect(writes).toEqual([]);
});

test("action log preserves the open file group and the draft selection", async ({ page }) => {
  const { thread, writes } = await narratedReads(page, false);
  const draft = page.locator("textarea[name=answer]");
  await draft.fill("macOS arm64");
  await draft.press("Shift+ArrowLeft");
  await page.getByRole("button", { name: "收起对话" }).click();
  await thread.locator("summary").press("Enter");
  const file = thread.locator(".agent-action").nth(2);
  await expect(file).toBeVisible();
  await page.getByRole("button", { name: "操作记录", exact: true }).click();
  await expect(thread).toBeHidden();
  await page.getByRole("button", { name: "对话", exact: true }).click();
  await expect(draft).toHaveValue("macOS arm64");
  expect(await draft.evaluate((input: HTMLTextAreaElement) => [input.selectionStart, input.selectionEnd])).toEqual([10, 11]);
  await expect(file).toBeVisible();
  await file.press("Enter");
  await expect(page.getByRole("dialog")).toContainText("contents 2");
  expect(writes).toEqual([]);
});

for (const en of [false, true]) test(`find files by path and return to the same search and draft (${en ? "en" : "zh"})`, async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 600 });
  const { thread, paths, writes } = await narratedReads(page, en, "browse");
  const draft = page.locator("textarea[name=answer]");
  await draft.fill("arm64");
  const stream = page.locator(".agent-stream");
  const scroll = () => stream.evaluate(el => el.scrollTop);
  const top = await scroll();
  const find = page.getByRole("button", { name: en ? "Find in chat" : "查找对话" });
  await find.click();
  const dialog = page.getByRole("dialog", { name: en ? "Find in chat" : "查找对话" });
  const input = dialog.getByRole("combobox");
  const files = dialog.getByRole("button", { name: en ? "Files read" : "已读文件" });
  const selected = dialog.getByRole("option", { selected: true });
  const shot = (name: string) => page.screenshot({
    path: info.outputPath("agent-find-" + name + (en ? "-dark" : "") + ".png"), scale: "css",
  });
  await expect(dialog).toHaveCSS("opacity", "1");
  await shot("initial");
  const options = dialog.getByRole("option");
  await expect(options.nth(1)).toHaveAccessibleName(en ? /Build agent/ : /构建 Agent/);
  expect(await options.nth(1).evaluate(el => el.clientHeight)).toBeLessThan(await options.first().evaluate(el => el.clientHeight));
  expect(await input.evaluate(el => {
    const style = getComputedStyle(el);
    const canvas = document.createElement("canvas").getContext("2d")!;
    canvas.font = style.fontSize + " " + style.fontFamily;
    return canvas.measureText((el as HTMLInputElement).placeholder).width <= el.clientWidth - parseFloat(style.paddingRight);
  })).toBe(true);
  await input.fill("CONFIG");
  await shot("paths");
  await expect(files).toHaveAttribute("aria-pressed", "true");
  await files.click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("CONFIG");
  await expect(dialog.getByRole("option")).toHaveCount(2);
  await expect(selected).toHaveAccessibleName(paths[1]);
  if (info.project.name !== "mobile") {
    await options.last().hover();
    await expect(selected).toHaveAccessibleName(paths[0]);
    await input.press("ArrowUp");
  }
  await input.press("ArrowDown");
  await expect(selected).toHaveAccessibleName(paths[0]);
  await expect(selected).toContainText("production/");
  await expect(selected.locator("mark")).toHaveText("config");
  await expect(dialog.getByRole("button", { name: en ? "Quote message" : "引用消息" })).toHaveCount(0);
  await expect(input).not.toHaveAttribute("aria-keyshortcuts", /Enter/);
  await input.press("Shift+Enter");
  await expect(input).toBeFocused();
  await expect(selected).toHaveAccessibleName(paths[0]);
  await shot("files");
  expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  const audit = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(audit.violations.map(v => v.id)).toEqual([]);
  await input.press("Enter");
  const detail = page.getByRole("dialog").filter({ hasText: "target: macos" });
  await expect(detail).toContainText(paths[0]);
  await expect(page.locator(".modal-panel-compact")).toHaveCSS("opacity", "0");
  await shot("opened");
  await page.keyboard.press("Escape");
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("CONFIG");
  await expect(selected).toHaveAccessibleName(paths[0]);
  await expect(dialog).toHaveCSS("opacity", "1");
  await input.fill("target: linux");
  await expect(dialog.getByRole("option")).toHaveCount(0);
  await expect(dialog.getByText(en ? "No matching files" : "没有匹配的文件")).toBeInViewport();
  await input.fill("Desktop\\STAGING");
  await expect(dialog.getByRole("option")).toHaveCount(1);
  await selected.click();
  await expect(page.getByRole("dialog")).toContainText("target: linux");
  await page.keyboard.press("Escape");
  await expect(input).toBeFocused();
  await input.press("Escape");
  await expect(find).toBeFocused();
  await expect(thread.locator(".agent-file-link")).toHaveAttribute("title", paths[1]);
  await expect(thread.locator("details[open]")).toHaveCount(0);
  await expect(draft).toHaveValue("arm64");
  expect(await scroll()).toBeCloseTo(top, 0);
  expect(writes).toEqual([]);
});

test("find files automatically after returning to an unfiltered chat without Q&A", async ({ page }) => {
  const { paths, writes } = await narratedReads(page, true, "browse");
  await page.getByRole("button", { name: "Find in chat" }).click();
  await page.getByRole("option").nth(1).click();
  await page.getByRole("button", { name: "All messages" }).click();
  await page.getByRole("combobox").fill("CONFIG");
  await expect(page.getByRole("button", { name: "Files read" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("option", { selected: true })).toHaveAccessibleName(paths[1]);
  expect(writes).toEqual([]);
});

test("find files via a message count and keep the original text selection", async ({ page }) => {
  const { paths, writes } = await narratedReads(page, true, "browse");
  await page.getByRole("button", { name: "Find in chat" }).click();
  const input = page.getByRole("combobox");
  await input.fill("Desktop");
  const rows = page.getByRole("option");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("Electron");
  await input.press("ArrowDown");
  await input.press("Enter");
  const count = page.locator(".agent-refine");
  await expect(count).toContainText("2 / 2");
  await count.click();
  await page.getByRole("button", { name: "Files read" }).click();
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toHaveAccessibleName(paths[1]);
  await input.press("Enter");
  await expect(page.getByRole("dialog")).toContainText("target: linux");
  await page.keyboard.press("Escape");
  await expect(input).toBeFocused();
  await page.getByRole("button", { name: "All messages" }).click();
  await expect(input).toHaveValue("Desktop");
  await expect(page.getByRole("option", { selected: true })).toContainText("Build the desktop app");
  await input.press("Escape");
  await expect(count).toBeFocused();
  await expect(count).toContainText("2 / 2");
  expect(writes).toEqual([]);
});

test("find files excludes unread, incomplete and failed calls in read-only chat", async ({ page }) => {
  const { reads, writes } = await open(page);
  for (const cursor of [0, 7]) {
    if (cursor) await page.getByRole("button", { name: "加载更多消息" }).click();
    await page.getByRole("button", { name: "查找对话" }).click();
    await page.getByRole("button", { name: "已读文件" }).click();
    await expect(page.getByRole("option")).toHaveText(["README.md", "build.sh", "package.json"]);
    await page.getByRole("combobox").press("Escape");
  }
  expect(reads).toEqual([0, 7]);
  expect(writes).toEqual([]);
});

test("find files lists each path once across generations and keeps the latest successful read", async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 600 });
  const { paths } = await narratedReads(page, true, "split");
  await page.getByRole("button", { name: "Find in chat" }).click();
  await page.getByRole("button", { name: "Files read" }).click();
  const rows = page.getByRole("option");
  await expect(rows).toHaveCount(4);
  await expect(rows.first()).toHaveAccessibleName(paths[1]);
  const input = page.getByRole("combobox");
  await page.evaluate(() => {
    const viewport = window.visualViewport!;
    Object.defineProperty(viewport, "height", { value: 300, configurable: true });
    viewport.dispatchEvent(new Event("resize"));
  });
  await input.press("ArrowUp");
  const selected = page.getByRole("option", { selected: true });
  await expect(selected).toHaveAccessibleName(paths[2]);
  // 滚动后指针停在上一行。布局变化产生的零位移事件不能改选。
  await rows.nth(2).dispatchEvent("pointermove", { pointerType: "mouse", movementX: 0, movementY: 0 });
  await expect(selected).toHaveAccessibleName(paths[2]);
  await expect(selected).toBeInViewport({ ratio: 1 });
  expect(await selected.evaluate(node => node.getBoundingClientRect().bottom)).toBeLessThanOrEqual(300);
  await page.screenshot({ path: info.outputPath("agent-find-keyboard.png"), scale: "css", clip: { x: 0, y: 0, width: 320, height: 300 } });
  await input.press("Enter");
  await expect(page.getByRole("dialog")).toContainText("contents 2");
  await page.keyboard.press("Escape");
  await expect(input).toBeFocused();
  await input.press("ArrowDown");
  await input.press("Enter");
  await expect(page.getByRole("dialog")).toContainText("contents 1");
  await expect(page.getByRole("button", { name: "Next file" })).toHaveCount(0);
});

test("find files keeps the selected read when a later receipt arrives", async ({ page }) => {
  const { paths, finish } = await narratedReads(page, false, "late");
  await page.getByRole("button", { name: "查找对话" }).click();
  await page.getByRole("button", { name: "已读文件" }).click();
  const rows = page.getByRole("option");
  const selected = page.getByRole("option", { selected: true });
  await expect(rows).toHaveCount(3);
  const input = page.getByRole("combobox");
  await input.press("ArrowDown");
  await expect(selected).toHaveAccessibleName(paths[1]);
  await finish();
  await expect(rows).toHaveCount(4);
  await expect(selected).toHaveAccessibleName(paths[1]);
  await input.press("Enter");
  await expect(page.getByRole("dialog")).toContainText("contents 1");
});

for (const en of [false, true]) test(`folded reads resume the inspected file without moving the conversation (${en ? "en" : "zh"})`, async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 600 });
  const { thread, question, paths, writes } = await narratedReads(page, en, "browse");
  const input = page.locator("textarea[name=answer]");
  await input.fill("arm64");
  await page.evaluate(() => document.fonts.ready);
  const summary = thread.locator("summary");
  const shortcut = thread.locator(".agent-file-link");
  const dialog = page.getByRole("dialog");
  const layout = () => thread.evaluate(node => [node.querySelector("summary"), node.querySelector(".agent-question"),
    document.querySelector("textarea[name=answer]")].map(el => el!.getBoundingClientRect().top));
  const initial = await layout();
  const shot = (name: string) => page.screenshot({
    path: info.outputPath("agent-read-" + name + (en ? "-dark" : "") + ".png"), scale: "css",
  });
  await shot("folded");
  await expect(shortcut).toHaveAccessibleName(new RegExp(paths[0]));
  await expect(shortcut).toHaveAttribute("title", paths[0]);
  await expect(shortcut.locator("bdi")).toHaveText(["config.yml", "production/"]);
  expect(await shortcut.locator("bdi").last().evaluate(node => node.clientWidth)).toBeGreaterThan(24);
  await expect(shortcut).toBeInViewport({ ratio: 1 });
  await expect(thread.getByText(question)).toBeInViewport({ ratio: 1 });
  const link = await shortcut.boundingBox();
  expect(link!.y).toBeCloseTo(initial[0], 0);
  expect(link!.height).toBeGreaterThanOrEqual(info.project.name === "mobile" ? 44 : 36);
  expect(link!.width).toBeGreaterThanOrEqual(80);
  await shortcut.click();
  await expect(dialog).toContainText(paths[0]);
  await expect(dialog).toContainText("1 / 4");
  const next = dialog.getByRole("button", { name: en ? "Next file" : "下一个文件" });
  await next.press("ArrowRight");
  await expect(dialog).toContainText(paths[1]);
  await page.keyboard.press("Escape");
  await expect(shortcut).toBeFocused();
  await expect(shortcut).toHaveAccessibleName(new RegExp(paths[1]));
  await expect(shortcut.locator("bdi")).toHaveText(["config.yml", "staging/"]);
  await shot("same-name");
  await expect(thread.locator("details[open]")).toHaveCount(0);
  expect(await layout()).toEqual(initial);
  await shortcut.press("Enter");
  await expect(dialog).toContainText("2 / 4");
  await expect(dialog).toContainText("target: linux");
  await next.click();
  await expect(next).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(dialog).toContainText(paths[1]);
  await page.keyboard.press("ArrowRight");
  await expect(dialog).toContainText("npm run package");
  await page.keyboard.press("Escape");
  await expect(shortcut).toBeFocused();
  await expect(shortcut).toHaveAttribute("title", paths[2]);
  await expect(shortcut.locator("bdi")).toHaveText(["package.sh"]);
  await shot("resume");
  await summary.press("Enter");
  await expect(shortcut).toBeHidden();
  const last = thread.locator(".agent-action").last();
  await last.press("Enter");
  await expect(dialog).toContainText(paths[3]);
  await page.keyboard.press("Escape");
  await expect(last).toBeFocused();
  await last.press("Escape");
  await expect(shortcut).toHaveAttribute("title", paths[3]);
  await expect(shortcut).toBeVisible();
  await expect(input).toHaveValue("arm64");
  expect(await layout()).toEqual(initial);
  await page.getByRole("button", { name: en ? "Collapse chat" : "收起对话" }).click();
  await page.getByRole("button", { name: en ? "Action log" : "操作记录", exact: true }).click();
  await page.getByRole("button", { name: en ? "Chat" : "对话", exact: true }).click();
  await expect(shortcut).toHaveAttribute("title", paths[3]);
  await expect(input).toHaveValue("arm64");
  await shortcut.click();
  await expect(dialog).toContainText("signing: false");
  await page.keyboard.press("Escape");
  await expect(shortcut).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  const report = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(report.violations.map(v => v.id)).toEqual([]);
  expect(writes).toEqual([]);
});

for (const en of [false, true]) test(`completed file reads open in one continuous viewer (${en ? "en" : "zh"})`, async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 600 });
  const { thread, paths, writes } = await narratedReads(page, en, "browse");
  const input = page.locator("textarea[name=answer]");
  await input.fill("arm64");
  const summary = thread.locator("summary");
  await summary.press("Enter");
  const rows = thread.locator(".agent-action");
  const first = rows.first();
  await expect(first).toHaveAccessibleName(en ? /production.*Completed/ : /production.*完成/);
  const shot = (name: string) => page.screenshot({
    path: info.outputPath("agent-file-" + name + (en ? "-dark" : "") + ".png"), scale: "css",
  });
  await shot("group");
  await expect(first.locator("bdi").last()).toHaveText("…/production/");
  await expect(rows.nth(1).locator("bdi").last()).toHaveText("…/staging/");
  await first.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(paths[0]);
  await expect.poll(() => dialog.evaluate(node => node.getAnimations().filter(a => a.playState === "running").length)).toBe(0);
  await shot("start");
  const title = dialog.locator(".agent-inspection-title");
  const heading = dialog.getByRole("heading", { level: 2 });
  await expect(title).toHaveText("config.yml");
  await expect(heading.getByText("production/", { exact: true })).toBeVisible();
  await expect(dialog).toHaveAccessibleName(new RegExp(paths[0]));
  const headerBox = await heading.boundingBox();
  expect(await title.evaluate(el => el.clientHeight <= Math.ceil(parseFloat(getComputedStyle(el).lineHeight)))).toBe(true);
  const next = dialog.getByRole("button", { name: en ? "Next file" : "下一个文件" });
  const previous = dialog.getByRole("button", { name: en ? "Previous file" : "上一个文件" });
  await expect(next).toBeFocused();
  await expect(dialog).toContainText("1 / 4");
  const at = await next.boundingBox();
  await next.press("ArrowRight");
  await expect(dialog).toContainText(paths[1]);
  await expect(dialog).toContainText("target: linux");
  await expect(dialog).not.toContainText("target: macos");
  await expect(next).toBeFocused();
  expect(await next.boundingBox()).toEqual(at);
  const body = dialog.locator("[data-modal-scroll]");
  await body.evaluate(node => { node.scrollTop = node.scrollHeight; });
  expect(await body.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
  await expect(previous).toBeInViewport({ ratio: 1 });
  await expect(title).toHaveText("config.yml");
  await expect(heading.getByText("staging/", { exact: true })).toBeInViewport({ ratio: 1 });
  await expect(dialog).toHaveAccessibleName(new RegExp(paths[1]));
  expect(await heading.boundingBox()).toEqual(headerBox);
  await previous.click();
  await expect(dialog).toContainText(paths[0]);
  expect(await body.evaluate(node => node.scrollTop)).toBe(0);
  await previous.press("ArrowLeft");
  await expect(dialog).toContainText("4 / 4");
  await expect(title).toHaveText("signing.yml");
  await expect(dialog).toContainText(paths[3]);
  await next.click();
  await expect(dialog).toContainText("1 / 4");
  const args = dialog.getByRole("tab", { name: en ? "Arguments" : "参数", exact: true });
  await args.click();
  await next.click();
  await expect(args).toHaveAttribute("aria-selected", "true");
  await expect(dialog).toContainText(paths[1]);
  await expect(dialog).not.toContainText("target: linux");
  await args.press("ArrowLeft");
  await expect(dialog).toContainText("2 / 4");
  await expect(dialog).toContainText("target: linux");
  await shot("next");
  expect(await dialog.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  const report = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(report.violations.map(v => v.id)).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(first).toBeFocused();
  await expect(rows.locator(".agent-action-done")).toHaveCount(0);
  await expect(input).toHaveValue("arm64");
  expect(writes).toEqual([]);
});

test("narrated reads stop at a user reply, generation change and failed read", async ({ page }) => {
  const { thread, writes } = await narratedReads(page, false, "split");
  await expect(thread.locator("summary")).toHaveText(["读取文件 · 2 次", "读取文件 · 2 次"]);
  await expect(thread.getByText("只打包桌面端。")).toBeVisible();
  const single = thread.locator(":scope > li > .agent-action");
  await expect(single).toHaveCount(3);
  await expect(single.nth(1)).toContainText("失败");
  await single.nth(1).press("Enter");
  await expect(page.getByRole("dialog")).toContainText("missing icon");
  await expect(page.getByRole("button", { name: "下一个文件" })).toHaveCount(0);
  expect(writes).toEqual([]);
});

test("a late file receipt keeps its inspector and returns to the combined reads", async ({ page }) => {
  const { thread, finish, writes } = await narratedReads(page, false, "late");
  const summary = thread.locator("summary");
  await expect(summary).toContainText("读取文件 · 3 次");
  await thread.getByRole("button", { name: /读取文件.*signing.yml/ }).press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("等待结果记录");
  await finish();
  await expect(dialog).toContainText("contents 3");
  await expect(dialog).toContainText("4 / 4");
  await dialog.getByRole("button", { name: "下一个文件" }).click();
  await expect(dialog).toContainText("contents 0");
  await page.keyboard.press("Escape");
  await expect(summary).toContainText("读取文件 · 4 次");
  await expect(summary).toBeFocused();
  await expect(thread.locator(".agent-file-link")).toHaveAttribute("title", "package.json");
  await expect(thread.locator("details[open]")).toHaveCount(0);
  expect(writes).toEqual([]);
});

test("folded actions distinguish unread pages from missing evidence and preserve accepted proposals", async ({ page }, info) => {
  const { reads, writes } = await open(page);
  const thread = page.getByRole("list", { name: "Agent 对话" });
  const first = thread.locator("details").first();
  const second = thread.locator("details").last();
  await expect(first.locator("summary")).toContainText("读取文件 · 3 次");
  await expect(thread.locator(".agent-issue")).toHaveCount(0);
  await second.locator("summary").click();
  await expect(second.getByText("记录未读完")).toHaveCount(3);
  await expect(second.getByText("未记录结果")).toHaveCount(0);
  await second.locator("summary").click();
  expect(reads).toEqual([0]);
  await page.getByRole("button", { name: "加载更多消息" }).click();
  await expect(second.locator("summary")).toContainText("2 次失败");
  await expect(second.locator("summary")).toContainText("1 条不完整");
  await expect(second.locator("summary")).not.toContainText("拒绝");
  await expect(thread.getByText("生成安装包。")).toHaveCount(1);
  await expect(thread.getByText("生成安装包。")).toBeVisible();
  await page.getByRole("button", { name: "展开对话" }).click();
  await expect(thread.getByText("echo only")).toHaveCount(0);
  await expect(thread.getByText("profile unavailable")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("agent-operations.png"), scale: "css" });
  await expect(thread.locator(".agent-file-link")).toHaveCount(1);
  await expect(thread.locator(".agent-file-link")).toHaveAttribute("title", "package.json");
  const receipt = thread.getByRole("button", { name: "计划已确认" });
  const heading = await receipt.boundingBox();
  const body = await thread.getByText("生成安装包。").boundingBox();
  expect(heading!.y + heading!.height).toBeLessThanOrEqual(body!.y);
  await thread.getByRole("button", { name: "计划已确认" }).click();
  await expect(page.getByRole("dialog")).toContainText("v3");
  await expect(page.getByRole("button", { name: "下一条" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await second.locator("summary").click();
  await expect(thread.locator(".agent-issue")).toBeHidden();
  await expect(second.getByText("未记录结果")).toHaveCount(1);
  expect(reads).toEqual([0, 7]);
  expect(writes).toEqual([]);
});

test("open the latest failure and navigate only the affected actions without expanding the group", async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 680 });
  const { reads, writes } = await open(page, true);
  await page.getByRole("button", { name: /Load more messages/ }).click();
  await page.getByRole("button", { name: "Expand chat" }).click();
  const shortcut = page.locator(".agent-issue");
  await expect(shortcut).toHaveAccessibleName(/Read file.*signing-settings.yaml/);
  await expect(shortcut).toHaveAccessibleDescription("Failed");
  expect(await shortcut.locator("span").first().evaluate(node => node.getBoundingClientRect().width)).toBeLessThanOrEqual(1);
  const counts = page.locator(".agent-issue-counts");
  await expect(counts).toContainText("2 failed");
  await expect(counts).toContainText("1 incomplete");
  expect(await counts.locator("span").evaluateAll(items => new Set(items.map(node => node.getBoundingClientRect().top)).size)).toBe(1);
  await expect(shortcut).toBeInViewport();
  await expect(shortcut.locator("bdi")).toHaveText("signing-settings.yaml");
  expect(await shortcut.locator("code").evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: info.outputPath("agent-operations-dark.png"), scale: "css" });
  await shortcut.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("profile unavailable");
  await expect(dialog.getByRole("button", { name: "Next file" })).toHaveCount(0);
  await expect(dialog).toContainText("platform/desktop/release/signing/profiles/production/signing-settings.yaml");
  await expect(dialog).toContainText("3 / 3");
  const next = dialog.getByRole("button", { name: "Next", exact: true });
  await next.press("Enter");
  await expect(dialog).toContainText("signing file missing");
  await expect(next).toBeFocused();
  await next.press("Enter");
  await expect(dialog).toContainText("No recorded result");
  await expect(dialog).toContainText("config.json");
  await expect(dialog).toContainText("The session ended");
  await expect(dialog).not.toContainText("file contents");
  await expect(dialog).toContainText("2 / 3");
  expect(await dialog.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: info.outputPath("agent-issue.png"), scale: "css", animations: "disabled" });
  await dialog.getByRole("button", { name: "Previous", exact: true }).click();
  await expect(dialog).toContainText("signing file missing");
  const report = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(report.violations.map(violation => violation.id)).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(shortcut).toBeFocused();
  await expect(page.locator(".agent-operations[open]")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  expect(reads).toEqual([0, 7]);
  expect(writes).toEqual([]);
});

for (const en of [false, true]) test(`review distinct failures, rejections and missing records in place (${en ? "en" : "zh"})`, async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 580 });
  if (en) {
    await page.context().addCookies([{ name: "artifactory-locale", value: "en", url: "http://127.0.0.1" }]);
    await page.addInitScript(() => localStorage.setItem("artifactory-theme", "dark"));
  }
  const api = await fixtureAPI(page, "viewer");
  const goal = en ? "Package the desktop client" : "打包桌面客户端";
  const problem = en ? "Specify a target platform." : "需要指定目标平台。";
  const readError = en ? "The configuration is incomplete." : "配置文件不完整。";
  await page.route("**/projects/by-slug/desktop-client/builds/128", route => route.fulfill({ json: {
    ...build, status: "failed", jobs: [], goal,
  } }));
  await page.route("**/planning/conversations", route => route.fulfill({ json: { conversations: [
    { run_id: "plan", generation: 1, started_at: build.created_at, status: "failed" },
  ] } }));
  const path = "apps/desktop/release/config.yml";
  const messages = [
    { kind: "message", payload: { role: "assistant", content: en ? "Checking the build plan." : "正在核对构建计划。" } },
    { kind: "message", payload: { role: "assistant", content: [
      { type: "toolCall", id: "config", name: "read_file", arguments: { path } },
      { type: "toolCall", id: "ok", name: "read_file", arguments: { path: "ok.md" } },
      { type: "toolCall", id: "missing", name: "read_file", arguments: { path: "missing.yml" } },
      { type: "toolCall", id: "plan", name: "submit_plan", arguments: { plan: { summary: "Preview only" } } },
    ] } },
    { kind: "message", payload: { role: "toolResult", toolCallId: "config", isError: true,
      content: JSON.stringify({ path, content: "arch: arm64\n".repeat(90), error: readError }) } },
    { kind: "message", payload: { role: "toolResult", toolCallId: "ok", content: "success" } },
    { kind: "proposal_submitted", payload: { name: "submit_plan", proposal_id: "declined", tool_call_id: "plan" } },
    { kind: "proposal_result", payload: { proposal_id: "declined", result: { accepted: false, error: problem, target: "desktop" } } },
  ];
  await page.route("**/planning/conversations/plan/1/messages?*", route => route.fulfill({ json: {
    messages: messages.map((item, i) => ({ ...item, created_at: build.created_at, sequence: i + 1 })), next_cursor: null,
  } }));
  await page.goto(workspaceURL(`/projects/${project.slug}/builds/${build.number}`));
  await page.getByRole("tab", { name: "Agent", exact: true }).click();
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const summary = page.locator(".agent-operations summary");
  const shortcut = page.locator(".agent-issue");
  const shot = (name: string) => page.screenshot({ path: info.outputPath("agent-mixed-" + name + (en ? "-dark" : "") + ".png"),
    scale: "css", animations: "disabled" });
  await expect(shortcut).toBeVisible();
  await shot("group");
  await shortcut.click();
  const dialog = page.getByRole("dialog");
  const result = dialog.locator(".audit-detail-body");
  await expect(result).toContainText(problem);
  const title = dialog.locator(".agent-inspection-title");
  expect(await title.evaluate(el => el.clientHeight / parseFloat(getComputedStyle(el).lineHeight))).toBeLessThanOrEqual(2.05);
  await shot("rejected");
  const next = dialog.getByRole("button", { name: en ? "Next" : "下一条", exact: true });
  await next.press("Enter");
  await expect(dialog).toContainText(path);
  await shot("failed");
  await expect(result).toContainText(readError, { timeout: 1200 });
  await expect(result).toContainText("arch: arm64");
  await expect(result.getByText(readError, { exact: true })).toBeInViewport({ ratio: 1 });
  await expect(dialog).toContainText("1 / 3");
  const body = dialog.locator("[data-modal-scroll]");
  await body.evaluate(el => { el.scrollTop = el.scrollHeight; });
  expect(await body.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  const anchor = await next.boundingBox();
  await next.press("ArrowRight");
  await expect(next).toBeFocused();
  await expect(dialog).toContainText("2 / 3");
  await expect(dialog).toContainText("missing.yml");
  expect(await body.evaluate(el => el.scrollTop)).toBe(0);
  const args = dialog.getByRole("tab", { name: en ? "Arguments" : "参数", exact: true });
  await args.click();
  await next.click();
  await expect(args).toHaveAttribute("aria-selected", "true");
  await expect(result).toContainText("Preview only");
  const raw = dialog.getByRole("tab", { name: en ? "Raw" : "原文", exact: true });
  await raw.click();
  await expect(result).toContainText('"accepted": false');
  await next.press("ArrowRight");
  await expect(raw).toHaveAttribute("aria-selected", "true");
  await expect(result).toContainText(readError);
  await next.press("ArrowLeft");
  await dialog.getByRole("tab", { name: en ? "Result" : "结果", exact: true }).click();
  await expect(result).toContainText(problem);
  await expect(result).not.toContainText("false");
  await expect(result).toContainText("desktop");
  expect(await next.boundingBox()).toEqual(anchor);
  expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  const report = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(report.violations.map(v => [v.id, v.nodes.map(n => n.target)])).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(shortcut).toBeFocused();
  await expect(summary).toContainText(en ? "1 failed" : "1 次失败");
  await expect(summary).toContainText(en ? "1 rejected" : "1 次拒绝");
  await expect(summary).toContainText(en ? "1 incomplete" : "1 条不完整");
  await expect(page.locator(".agent-transcript")).not.toContainText(problem);
  await expect(page.locator(".agent-transcript")).not.toContainText(readError);
  expect(api.writes).toEqual([]);
});
