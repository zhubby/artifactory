/**
 * [INPUT]: 依赖本地模拟对话、带调用标识的源码操作与澄清问题。
 * [OUTPUT]: 核对消息和文件的命中数与焦点。验证短屏操作计数、异常直达与首尾同屏。验证长标识符与路径的高亮、区别目录和原文引用。覆盖失败文件与次数同行、混合组同名文件目录、文件标题和工具名切换、长文件名扩展名、同批混合源码操作、同名工具、跨说明合组、单项和文件组交错、窄屏路径、文件续读、按入口切换详情、异常分隔、草稿、焦点与操作原序。
 * [POS]: 检查对话中的源码查看。纯文件组和活动批次另测。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { build, fixtureAPI, project, workspaceURL } from "./fixtures";

const deepFiles = [
  "apps/desktop/production/packaging/distribution/internal/signatures/manifest.json",
  "apps/client/production/packaging/distribution/internal/signatures/manifest.json",
  "apps/desktop/staging/packaging/distribution/internal/signatures/manifest.json",
  "apps/desktop/production/packaging/package-desktop-application-distribution-macos-arm64.yml",
  "apps/desktop/staging/packaging/package-desktop-application-distribution-macos-x64.yml",
];

async function conversation(page: Page, en: boolean, mode: "done" | "issue" | "running" | "user" | "device" = "done",
  shape: "groups" | "separate" | "batch" | "pair" | "same" | "directories" | "deep" = "groups") {
  if (en) {
    await page.context().addCookies([{ name: "artifactory-locale", value: "en", url: "http://127.0.0.1" }]);
    await page.addInitScript(() => localStorage.setItem("artifactory-theme", "dark"));
  }
  const api = await fixtureAPI(page);
  const goal = en ? "Package the desktop app for macOS." : "为 macOS 打包桌面客户端。";
  const question = en ? "Which package do you need?" : "你需要哪种安装包？";
  const snapshot = { ...build, jobs: [], status: "needs_input", goal, source_manifest_id: "fixed",
    clarification: { question, choices: ["DMG", "ZIP"], run_id: "run" } };
  await page.route("**/projects/by-slug/desktop-client/builds/128", route => route.fulfill({ json: snapshot }));
  await page.route("**/builds/build-main/events", route => route.fulfill({
    contentType: "text/event-stream", body: `retry: 600000\nevent: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`,
  }));
  await page.route("**/planning/conversations", route => route.fulfill({ json: { conversations: [
    { run_id: "run", generation: 1, started_at: build.created_at, status: mode === "running" ? "running" : "needs_input" },
  ] } }));
  const notes = en ? ["I’ll check the packaging settings.", "The desktop app uses Electron.", "The build script supports two formats.", "The project includes a signing profile.", "DMG includes an installer. ZIP contains the app only."]
    : ["我先核对打包配置。","桌面端使用 Electron。","打包脚本支持两种格式。","项目已配置签名。","DMG 带安装界面，ZIP 里只有应用。"];
  const folder = ["list_tree", "apps/desktop"];
  const manifest = ["read_file", "apps/desktop/package.json"];
  const search = ["search_source", "electron-builder"];
  const config = ["read_file", "apps/desktop/builder.yml"];
  const signing = ["read_file", "ci/signing.yml"];
  const metadata = ["git_metadata", ""];
  const calls = {
    deep: [deepFiles.map(path => ["read_file", path])],
    batch: [[folder, manifest, search, config, signing, metadata]],
    pair: [[folder, ["read_file", "apps/desktop/release/package-universal-production-macos-apple-silicon.sh"]]],
    same: [[folder, manifest], [search, config], [folder, ["read_file", "apps/desktop/staging/config.yml"],
      ["read_file", "apps/desktop/production/config.yml"]], [search, signing]],
    directories: [[folder, ["list_tree", "ci"]]],
    separate: [[folder], [manifest], [search], [["read_file", "ci/package.sh"], signing]],
    groups: [
      [metadata, folder, manifest], [search, config],
      [["list_tree", "ci"], ["read_file", "ci/package.sh"], signing],
      [["search_source", "dmg"], ["read_file", "release/mac.yml"]],
    ],
  }[shape];
  if (shape === "deep") notes[0] = "WWWWWWWWWWWWWWWWWWWWWWWWWWWWMARKER end";
  if (mode === "device") calls[2][0] = ["query_nodes", ""];
  const payloads = notes.flatMap((content, index) => {
    const batch = (calls[index] ?? []).map(([name,path], i) => ({ type: "toolCall", id: "call-" + index + "-" + i,
      name, arguments: name === "search_source" ? { query: path } : path ? { path } : {} }));
    return [...(mode === "user" && index === 2 ? [{ role: "user", content: "只要 DMG。" }] : []), { role: "assistant", content }, ...(batch.length ? [{ role: "assistant", content: batch }] : []),
      ...batch.map(call => ({ role: "toolResult", toolCallId: call.id, toolName: call.name,
        isError: mode === "issue" && call.id === (shape === "separate" ? "call-2-0" : "call-2-1"), content: "result " + call.id }))];
  });
  await page.route("**/planning/conversations/run/1/messages?*", route => {
    const after = Number(new URL(route.request().url()).searchParams.get("after"));
    return route.fulfill({ json: { next_cursor: null,
      messages: payloads.map((payload, i) => ({ sequence: i + 1, kind: "message", payload, created_at: build.created_at })).slice(after) } });
  });
  await page.goto(workspaceURL(`/projects/${project.slug}/builds/${build.number}`));
  await page.getByRole("tab", { name: "Agent", exact: true }).click();
  await expect(page.locator(".agent-transcript")).toContainText(notes[4]);
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  return { api, notes };
}

for (const en of [false, true]) test(`search shows both counts while keeping the chosen list (${en ? "en" : "zh"})`, async ({ page }) => {
  const { api } = await conversation(page, en, "done", "deep");
  await page.getByRole("button", { name: en ? "Find in chat" : "查找对话" }).click();
  await page.setViewportSize({ width: 320, height: 240 });
  const panel = page.getByRole("dialog");
  const input = panel.getByRole("combobox");
  const messages = panel.getByRole("button", { name: en ? "All messages" : "全部消息", exact: true });
  const files = panel.getByRole("button", { name: en ? "Files read" : "已读文件", exact: true });
  const options = panel.getByRole("option");
  await input.fill("macOS");
  await expect(messages).toHaveAccessibleDescription(en ? "1 message" : "1 条消息");
  await expect(files).toHaveAccessibleDescription(en ? "2 files" : "2 个文件");
  await expect(messages).toContainText("1");
  await expect(files).toContainText("2");
  await expect(panel.locator(".agent-search-count")).toBeHidden();
  await expect(panel.locator(".command-scope")).toBeHidden();
  await expect(options).toHaveCount(1);
  await files.click();
  await expect(options).toHaveCount(2);
  await expect(input).toBeFocused();
  await input.fill("Electron");
  await expect(options).toHaveCount(0);
  await expect(files).toHaveAttribute("aria-pressed", "true");
  await expect(files).toContainText("0");
  await expect(messages).toContainText("1");
  await expect(messages).toBeInViewport({ ratio: 1 });
  await expect(panel.locator(".command-keys")).toHaveCount(0);
  await input.press("Enter");
  await expect(files).toHaveAttribute("aria-pressed", "true");
  await messages.click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("Electron");
  await expect(options).toContainText("Electron");
  await expect(panel.locator(".command-keys")).toHaveCount(1);
  await expect(panel.locator(".agent-search-count")).toHaveText("1");
  await input.fill("");
  await expect(messages).toHaveText(en ? "All messages" : "全部消息");
  await expect(files).toHaveText(en ? "Files read" : "已读文件");
  expect(api.writes).toEqual([]);
});

for (const en of [false, true]) test(`long search hits stay visible in filenames, folders and messages (${en ? "en" : "zh"})`, async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 660 });
  const { api, notes } = await conversation(page, en, "done", "deep");
  const draft = page.locator("textarea[name=answer]");
  await draft.fill("arm64");
  const find = page.getByRole("button", { name: en ? "Find in chat" : "查找对话" });
  await find.click();
  const dialog = page.getByRole("dialog");
  const input = dialog.getByRole("combobox");
  const marks = dialog.locator(".agent-match mark");
  await dialog.getByRole("button", { name: en ? "Files read" : "已读文件" }).click();
  const names = dialog.locator(".agent-match-path > bdi");
  await expect(names).toHaveCount(deepFiles.length);
  const visibleTail = async () => {
    const ends = names.filter({ hasText: /\.yml$/ }).locator("span:last-child > bdi");
    await expect(ends).toHaveText([/x64\.yml$/, /arm64\.yml$/]);
    for (const end of await ends.all()) await expect(end).toBeInViewport({ ratio: 0.99 });
  };
  await visibleTail();
  const folders = dialog.locator(".agent-match-path > span > span:first-child");
  await expect(folders.nth(2)).toHaveText("apps/desktop/staging/");
  await expect(folders.nth(3)).toHaveText("apps/client/production/");
  await expect(folders.nth(4)).toHaveText("apps/desktop/production/");
  await dialog.getByRole("button", { name: en ? "All messages" : "全部消息", exact: true }).click();
  await input.press("Escape");
  await find.click();
  for (const [query, count] of [["production", 3], ["macos-", 2], ["packaging\\package", 4], ["MARKER", 1]] as const) {
    await input.fill(query);
    await expect(marks).toHaveCount(count);
    for (const mark of await marks.all()) await expect(mark).toBeInViewport({ ratio: 0.99 });
  }
  await input.fill("macos-");
  await visibleTail();
  const selected = dialog.getByRole("option", { selected: true });
  await input.press("ArrowDown");
  await expect(selected).toHaveAccessibleName(deepFiles[3]);
  await input.press("Enter");
  await expect(page.getByRole("dialog").filter({ hasText: "result call-0-3" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(input).toBeFocused();
  await expect(selected).toHaveAccessibleName(deepFiles[3]);
  await dialog.getByRole("button", { name: en ? "All messages" : "全部消息", exact: true }).click();
  await input.fill("MARKER");
  await input.press("Shift+Enter");
  await expect(page.locator(".agent-quote")).toContainText(notes[0]);
  await expect(draft).toHaveValue("arm64");
  expect(api.writes).toEqual([]);
});

for (const en of [false, true]) test(`completed source groups leave the conversation readable (${en ? "en" : "zh"})`, async ({ page }, info) => {
  if (info.project.use.hasTouch) await page.setViewportSize({ width: 320, height: 600 });
  const { api, notes } = await conversation(page, en);
  const thread = page.locator(".agent-transcript");
  const groups = thread.locator(".agent-operations");
  await expect(groups).toHaveCount(1);
  await expect(thread.locator(".agent-turn[data-role=agent] .audit-document").filter({ hasNotText: /哪种安装包|Which package/ })).toHaveText(notes);
  const summary = groups.locator("summary");
  await expect(summary).toHaveAccessibleName(en ? "10 source lookups" : "查看源码 · 10 次");
  await expect(summary).toBeInViewport({ ratio: 1 });
  await expect(thread.getByText(notes[4])).toBeInViewport({ ratio: 1 });
  const draft = page.locator("textarea[name=answer]");
  await draft.fill("arm64");
  await summary.press("Enter");
  const rows = groups.locator(".agent-action");
  await expect(rows).toHaveCount(10);
  await expect.poll(() => rows.first().evaluate(el => {
    const title = el.closest("details")!.querySelector("summary")!.getBoundingClientRect();
    const row = el.getBoundingClientRect();
    return row.top >= title.bottom - 1 && row.bottom <= el.closest(".agent-stream")!.getBoundingClientRect().bottom + 1;
  })).toBe(true);
  await expect(rows.locator(".agent-action-done")).toHaveCount(0);
  await expect(rows.nth(2)).toHaveAccessibleName(en ? /Read file.*apps\/desktop\/package.json.*Completed/ : /读取文件.*apps\/desktop\/package.json.*完成/);
  await expect(rows.locator("code")).toHaveText([/apps\/desktop/, /package.json/, /electron-builder/, /builder.yml/, /ci/, /package.sh/, /signing.yml/, /dmg/, /mac.yml/]);
  expect(await groups.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  const audit = await new AxeBuilder({ page }).include(".agent-operations[open]").withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(audit.violations.map(v => v.id)).toEqual([]);
  await rows.last().press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("result call-3-1");
  const next = dialog.getByRole("button", { name: en ? "Next" : "下一条", exact: true });
  await expect(next).toBeFocused();
  await next.press("ArrowRight");
  await expect(dialog).toContainText("result call-0-0");
  await next.press("ArrowLeft");
  await expect(dialog).toContainText("result call-3-1");
  await page.keyboard.press("Escape");
  await expect(rows.last()).toBeFocused();
  await rows.last().press("Escape");
  await expect(summary).toBeFocused();
  await expect(rows.first()).toBeHidden();
  await expect(draft).toHaveValue("arm64");
  expect(api.writes).toEqual([]);
});

for (const en of [false, true]) test(`saved explanations collect completed source batches during a run (${en ? "en" : "zh"})`, async ({ page }, info) => {
  if (info.project.use.hasTouch) await page.setViewportSize({ width: 320, height: 600 });
  const { api, notes } = await conversation(page, en, "running");
  const thread = page.locator(".agent-transcript");
  const summary = thread.locator(".agent-operations summary");
  await expect(summary).toHaveCount(1);
  await expect(summary).toHaveAccessibleName(en ? "10 source lookups" : "查看源码 · 10 次");
  await expect(thread.locator(".agent-turn[data-role=goal]")).toBeInViewport({ ratio: 1 });
  for (const note of notes) await expect(thread.getByText(note, { exact: true })).toBeInViewport({ ratio: 1 });
  await expect(thread.locator(".agent-question")).toBeInViewport({ ratio: 1 });
  const draft = page.locator("textarea[name=answer]");
  await draft.fill("arm64");
  const shortcut = thread.locator(".agent-file-link");
  await expect(shortcut).toHaveAttribute("title", "apps/desktop/package.json");
  if (info.project.use.hasTouch) await shortcut.tap();
  else await shortcut.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("1 / 5");
  await page.getByRole("button", { name: en ? "Previous file" : "上一个文件" }).press("ArrowLeft");
  await expect(dialog).toContainText("result call-3-1");
  await page.keyboard.press("Escape");
  await expect(shortcut).toBeFocused();
  await expect(shortcut).toHaveAttribute("title", "release/mac.yml");
  await summary.press("Enter");
  const rows = thread.locator(".agent-action");
  await expect(rows).toHaveCount(10);
  await rows.nth(3).press("Enter");
  await expect(dialog).toContainText("4 / 10");
  await expect(dialog).toContainText("result call-1-0");
  await page.keyboard.press("Escape");
  await expect(rows.nth(3)).toBeFocused();
  await expect(draft).toHaveValue("arm64");
  expect(api.writes).toEqual([]);
});

for (const en of [false, true]) test(`failed file fits beside the count with a direct shortcut (${en ? "en" : "zh"})`, async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 600 });
  const { api } = await conversation(page, en, "issue");
  const shortcut = page.locator(".agent-issue");
  const summary = page.locator(".agent-operations").nth(1).locator("summary");
  await expect(summary).toContainText(en ? "1 failed" : "1 次失败");
  await expect(shortcut).toHaveAccessibleName(en ? /Read file.*ci\/package.sh/ : /读取文件.*ci\/package.sh/);
  await expect(shortcut).toHaveAccessibleDescription(en ? "Failed" : "失败");
  const rect = (await shortcut.boundingBox())!;
  const title = (await summary.boundingBox())!;
  expect(rect.y).toBeCloseTo(title.y, 0);
  expect(rect.x).toBeGreaterThanOrEqual(title.x + title.width);
  expect(rect.height).toBeGreaterThanOrEqual(44);
  expect(await shortcut.locator("bdi > span").evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  const draft = page.locator("textarea[name=answer]");
  await draft.fill("arm64");
  if (info.project.use.hasTouch) await shortcut.tap();
  else await shortcut.press("Enter");
  await expect(page.getByRole("dialog")).toContainText("result call-2-1");
  await page.keyboard.press("Escape");
  await expect(shortcut).toBeFocused();
  await summary.press("Enter");
  await expect(shortcut).toBeHidden();
  await expect(page.locator(".agent-operations[open] .agent-action")).toHaveCount(3);
  await page.keyboard.press("Escape");
  await expect(summary).toBeFocused();
  await expect(draft).toHaveValue("arm64");
  expect(api.writes).toEqual([]);
});

test("a mixed group identifies both directories when one file failed", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 600 });
  const { api } = await conversation(page, false, "issue", "same");
  const shortcut = page.locator(".agent-issue");
  await expect(shortcut).toHaveAccessibleName(/读取文件.*staging\/config.yml/);
  await expect(shortcut.locator("bdi")).toHaveText(["config.yml", "staging/"]);
  expect(await shortcut.locator("bdi").evaluateAll(nodes => nodes.every(node => node.scrollWidth <= node.clientWidth + 1))).toBe(true);
  const group = page.locator(".agent-operations").nth(1);
  await group.locator("summary").press("Enter");
  await expect(group.locator(".agent-file bdi + bdi")).toHaveText(["staging/", "production/"]);
  expect(await group.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  expect(api.writes).toEqual([]);
});

for (const en of [false, true]) for (const mode of ["device", "issue"] as const) {
  test(`compact action groups keep the goal and question together (${mode}, ${en ? "en" : "zh"})`, async ({ page }, info) => {
    await page.setViewportSize({ width: 320, height: 660 });
    const { api } = await conversation(page, en, mode);
    await page.evaluate(() => document.fonts.ready);
    const group = page.locator(".agent-operations").nth(1);
    const summary = group.locator("summary");
    const goal = page.locator('.agent-turn[data-role="goal"]');
    const question = page.locator(".agent-question");
    const draft = page.locator("textarea[name=answer]");
    for (const item of [goal, question, draft]) await expect(item).toBeInViewport({ ratio: 1 });
    expect(await page.locator(".agent-stream").evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
    expect(await summary.evaluate(el => el.clientHeight)).toBe(44);
    if (mode === "device") {
      const caption = summary.locator(".agent-operation-summary");
      await expect(caption).toHaveText(en ? "Query authorized devices · Read file ×2" : "查询授权设备 · 读取文件 ×2");
      await expect(summary).toHaveAccessibleName(en ? /3 actions.*Query authorized devices.*Read file/ : /3 条操作记录.*查询授权设备.*读取文件/);
      expect(await caption.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    } else {
      const issue = page.locator(".agent-issue");
      await expect(summary.locator(".agent-failures")).toBeVisible();
      await expect(issue).toContainText("package.sh");
      await issue.press("Enter");
      await expect(page.getByRole("dialog")).toContainText("result call-2-1");
      await page.keyboard.press("Escape");
      await expect(issue).toBeFocused();
    }
    await draft.fill("arm64");
    if (info.project.use.hasTouch) await summary.tap();
    else await summary.press("Enter");
    const actions = group.locator(".agent-action");
    await expect(actions).toHaveCount(3);
    await expect(actions.nth(1)).toContainText("package.sh");
    await expect(actions.last()).toContainText("signing.yml");
    await actions.last().press("Escape");
    await expect(summary).toBeFocused();
    await expect(goal).toBeInViewport({ ratio: 1 });
    await expect(question).toBeInViewport({ ratio: 1 });
    await expect(draft).toHaveValue("arm64");
    expect(api.writes).toEqual([]);
    await page.close();
  });
}

for (const mode of ["issue", "user", "device"] as const) test(`source groups preserve the ${mode} boundary`, async ({ page }) => {
  const { api } = await conversation(page, false, mode);
  const groups = page.locator(".agent-operations");
  await expect(groups).toHaveCount(mode === "user" ? 2 : 3);
  await expect(groups.first().locator("summary")).toHaveAccessibleName("查看源码 · 5 次");
  if (mode === "issue") {
    const issue = page.locator(".agent-issue");
    await expect(issue).toContainText("package.sh");
    await issue.press("Enter");
    await expect(page.getByRole("dialog")).toContainText("result call-2-1");
    await page.keyboard.press("Escape");
    await expect(issue).toBeFocused();
  }
  if (mode === "user") {
    await expect(page.locator(".agent-transcript").getByText("只要 DMG。")).toBeVisible();
    await expect(groups.last().locator("summary")).toHaveAccessibleName("查看源码 · 5 次");
  }
  if (mode === "device") await expect(groups.nth(1).locator("summary")).toContainText("查询授权设备");
  expect(api.writes).toEqual([]);
});

for (const en of [false, true]) test(`separate source lookups share a row and resume only files (${en ? "en" : "zh"})`, async ({ page }, info) => {
  const phone = info.project.use.hasTouch;
  if (phone) await page.setViewportSize({ width: 320, height: 600 });
  const { api, notes } = await conversation(page, en, "done", "separate");
  const thread = page.locator(".agent-transcript");
  const summary = thread.locator("summary");
  const shortcut = thread.locator(".agent-file-link");
  await expect(thread.locator(":scope > li:not(.agent-turn)")).toHaveCount(1);
  await expect(summary).toHaveAccessibleName(en ? "5 source lookups" : "查看源码 · 5 次");
  await expect(shortcut).toHaveAccessibleName(en ? /Read file.*apps\/desktop\/package.json/ : /读取文件.*apps\/desktop\/package.json/);
  await expect(shortcut).toBeInViewport({ ratio: 1 });
  await expect(thread.locator(".agent-turn[data-role=goal]")).toBeInViewport({ ratio: 1 });
  await expect(thread.locator(".agent-question")).toBeInViewport({ ratio: 1 });
  for (const note of notes) await expect(thread.getByText(note, { exact: true })).toBeInViewport({ ratio: 1 });
  const bounds = (await shortcut.boundingBox())!;
  expect(bounds.y).toBeCloseTo((await summary.boundingBox())!.y, 0);
  expect(bounds.height).toBeGreaterThanOrEqual(phone ? 44 : 36);
  expect(await thread.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  const draft = page.locator("textarea[name=answer]");
  await draft.fill("arm64");
  if (phone) await shortcut.tap();
  else await shortcut.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("result call-1-0");
  await expect(dialog).toContainText("1 / 3");
  const nextFile = page.getByRole("button", { name: en ? "Next file" : "下一个文件" });
  await nextFile.press("ArrowRight");
  await expect(dialog).toContainText("result call-3-0");
  await page.keyboard.press("Escape");
  await expect(shortcut).toBeFocused();
  await expect(shortcut).toHaveAttribute("title", "ci/package.sh");
  await summary.press("Enter");
  await expect(shortcut).toBeHidden();
  const rows = thread.locator(".agent-action");
  await expect(rows).toHaveCount(5);
  await expect(rows.locator("code")).toHaveText([/apps\/desktop/, /package.json/, /electron-builder/, /package.sh/, /signing.yml/]);
  const layout = await rows.evaluateAll(items => items.map(row => {
    const title = row.querySelector(".agent-action-label > span")!.getBoundingClientRect();
    const path = row.querySelector("code")!;
    const rect = path.getBoundingClientRect();
    return { stacked: rect.top >= title.bottom - 1, aligned: Math.abs(rect.x - title.x) < 1,
      clipped: Array.from(path.querySelectorAll<HTMLElement>(".record-line")).some(node => node.scrollWidth > node.clientWidth + 1),
      height: row.getBoundingClientRect().height };
  }));
  if (phone) {
    expect(layout.every(row => row.stacked && row.aligned && !row.clipped && row.height >= 44)).toBe(true);
    await expect(rows.nth(1).locator(".agent-path-prefix > span")).toBeVisible();
  } else expect(layout.every(row => !row.stacked)).toBe(true);
  await rows.nth(1).press("Enter");
  await expect(dialog).toContainText("2 / 5");
  await page.getByRole("button", { name: en ? "Next" : "下一条", exact: true }).press("ArrowRight");
  await expect(dialog).toContainText("result call-2-0");
  await page.keyboard.press("Escape");
  await expect(rows.nth(1)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(summary).toBeFocused();
  await expect(shortcut).toHaveAttribute("title", "ci/package.sh");
  await page.getByRole("button", { name: en ? "Find in chat" : "查找对话" }).click();
  const search = page.getByRole("combobox");
  await search.fill("signing.yml");
  await search.press("Enter");
  await expect(nextFile).toBeFocused();
  await expect(page.locator(".agent-inspection")).toContainText("result call-3-1");
  await page.keyboard.press("Escape");
  await expect(search).toBeFocused();
  await search.press("Escape");
  await expect(shortcut).toHaveAttribute("title", "ci/signing.yml");
  await expect(draft).toHaveValue("arm64");
  expect(api.writes).toEqual([]);
});

for (const mode of ["running", "issue"] as const) test(`separate lookups preserve ${mode} entries`, async ({ page }) => {
  const { api } = await conversation(page, false, mode, "separate");
  const thread = page.locator(".agent-transcript");
  if (mode === "running") {
    await expect(thread.locator(":scope > li > .agent-action")).toHaveCount(3);
    await expect(thread.locator(".agent-operations[data-source]")).toHaveCount(0);
  } else {
    await expect(thread.locator(".agent-operations[data-source] summary")).toHaveAccessibleName("查看源码 · 2 次");
    await expect(thread.locator(".agent-operations[data-files=true] summary")).toHaveAccessibleName("读取文件 · 2 次");
    const issue = thread.locator(":scope > li > .agent-action");
    await expect(issue).toContainText("失败");
    await issue.press("Enter");
    await expect(page.getByRole("dialog")).toContainText("result call-2-0");
  }
  expect(api.writes).toEqual([]);
});

for (const en of [false, true]) test(`one mixed batch opens files and all source results separately (${en ? "en" : "zh"})`, async ({ page }, info) => {
  if (info.project.use.hasTouch) await page.setViewportSize({ width: 320, height: 600 });
  const { api } = await conversation(page, en, "done", "batch");
  const summary = page.locator(".agent-operations summary");
  const file = page.locator(".agent-file-link");
  await expect(summary).toHaveAccessibleName(en ? "6 source lookups" : "查看源码 · 6 次");
  await expect(file).toHaveAttribute("title", "apps/desktop/package.json");
  expect((await file.boundingBox())!.y).toBeCloseTo((await summary.boundingBox())!.y, 0);
  const draft = page.locator("textarea[name=answer]");
  await draft.fill("arm64");
  if (info.project.use.hasTouch) await file.tap();
  else await file.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("1 / 3");
  await expect(dialog).toContainText("result call-0-1");
  await page.keyboard.press("ArrowRight");
  await expect(dialog).toContainText("result call-0-3");
  await page.keyboard.press("Escape");
  await expect(file).toBeFocused();
  await expect(file).toHaveAttribute("title", "apps/desktop/builder.yml");
  await summary.press("Enter");
  await expect(file).toBeHidden();
  const actions = page.locator(".agent-operations .agent-action");
  await expect(actions).toHaveCount(6);
  await expect(actions.locator(".agent-action-done")).toHaveCount(0);
  await expect(actions.nth(2)).toHaveAccessibleName(en ? /Search source.*electron-builder.*Completed/ : /搜索源码.*electron-builder.*完成/);
  expect(await actions.locator("code, .record-line").evaluateAll(nodes =>
    nodes.filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.textContent))).toEqual([]);
  await actions.nth(2).press("Enter");
  const heading = dialog.locator(".agent-inspection-title");
  await expect(heading).toContainText(en ? "Search source" : "搜索源码");
  await expect(dialog).toContainText("3 / 6");
  await page.keyboard.press("ArrowRight");
  await expect(heading).toHaveText("builder.yml");
  await expect(dialog).toContainText("4 / 6");
  await expect(dialog).toContainText("result call-0-3");
  await page.keyboard.press("Escape");
  await expect(actions.nth(2)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(summary).toBeFocused();
  await expect(draft).toHaveValue("arm64");
  expect(api.writes).toEqual([]);
});

test("one mixed pair has a direct file with no redundant file navigation", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 600 });
  const { api } = await conversation(page, false, "done", "pair");
  await expect(page.locator(".agent-operations summary")).toHaveAccessibleName("查看源码 · 2 次");
  await page.locator(".agent-file-link").press("Enter");
  await expect(page.getByRole("dialog")).toContainText("result call-0-1");
  const title = page.locator(".agent-inspection-title");
  await expect(title).toHaveText("package-universal-production-macos-apple-silicon.sh");
  await expect(title.locator("bdi > span")).toBeVisible();
  expect(await title.evaluate(node => {
    const stem = node.querySelector("bdi > span")!;
    return stem.scrollWidth > stem.clientWidth && stem.getBoundingClientRect().right + 10 < node.getBoundingClientRect().right;
  })).toBe(true);
  await expect(page.locator(".agent-action-nav")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.locator(".agent-file-link")).toBeFocused();
  expect(api.writes).toEqual([]);
});

test("identical tools in one batch keep the tool name", async ({ page }) => {
  const { api } = await conversation(page, false, "done", "directories");
  await expect(page.locator(".agent-operations summary")).toHaveAccessibleName("浏览仓库目录 · 2 次");
  await expect(page.locator(".agent-file-link")).toHaveCount(0);
  expect(api.writes).toEqual([]);
});
