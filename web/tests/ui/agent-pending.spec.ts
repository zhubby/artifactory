/**
 * [INPUT]: 依赖本地规划快照、按代分页的动作消息与乱序回执。
 * [OUTPUT]: 验证正式回复合并成功批次时保留展开组、焦点和文件续读。验证单项成功操作的完整路径、窄屏目录与文件扩展名。验证同批工具与文件共用的等待入口和回复前后的补充按钮位置。检查标识缺失或重复、乱序回执、异常接续、预览替换、弹窗更新、键盘焦点和草稿位置。
 * [POS]: Agent 对话的等待态回归。执行和制品跳转由 agent-progress.spec.ts 验证。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { build, fixtureAPI, project, workspaceURL } from "./fixtures";

async function openPending(page: Page, mode: "group" | "single" | "reverse" | "batch" | "prior" | "tools",
  en = mode !== "group", read?: { id?: string; path: string }, earlier: string[] = []) {
  if (en) {
    await page.context().addCookies([{ name: "artifactory-locale", value: "en", url: "http://127.0.0.1" }]);
    await page.addInitScript(() => localStorage.setItem("artifactory-theme", "dark"));
  }
  await page.clock.install();
  const api = await fixtureAPI(page, en ? "admin" : "viewer");
  const snapshot = { ...build, jobs: [], status: "planning", source_manifest_id: "pinned" };
  const state = { generation: 1, complete: false, preview: false, narrated: false, nextBatch: false, failed: false, signed: false, writes: api.writes };
  const name = en ? "apps/desktop/config/production/signing/package.json" : "package.json";
  await page.route("**/projects/by-slug/desktop-client/builds/128", route => route.fulfill({ json: snapshot }));
  await page.route("**/builds/build-main/events", route => route.fulfill({
    contentType: "text/event-stream", body: `retry: 600000\nevent: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`,
  }));
  await page.route("**/builds/build-main/activity", route => route.fulfill({ json: {
    build_id: build.id, generated_at: build.created_at, source: null, events: [], truncated: false,
    planning: { plans: [], events: [], runs: [{ id: "main", purpose: "initial", state: "leased", calls: 2,
      usage: {}, runtime: { generation: state.generation, status: "running", calls: 2, usage: {} } }] },
  } }));
  await page.route("**/planning/conversations", route => route.fulfill({ json: { conversations: [
    { run_id: "main", generation: 1, started_at: build.created_at, status: "running" },
  ] } }));
  await page.route("**/planning/conversations/main/1/messages?*", route => {
    const after = Number(new URL(route.request().url()).searchParams.get("after"));
    const payloads = [
      { role: "assistant", content: en ? "I’ll check the packaging settings." : "我会先核对打包脚本。" },
      ...earlier.flatMap((path, i) => {
        const toolName = path.endsWith(".json") ? "read_file" : "list_tree";
        const id = "earlier-" + i;
        return [
          { role: "assistant", content: [{ type: "toolCall", id, name: toolName, arguments: { path } }] },
          { role: "toolResult", toolCallId: id, toolName, content: "checked " + i },
          { role: "assistant", content: en ? "Checking the next setting." : "继续核对下一项配置。" },
        ];
      }),
      ...(mode === "prior" ? [
        { role: "assistant", content: [{ type: "toolCall", id: "meta", name: "git_metadata", arguments: {} }] },
        { role: "toolResult", toolCallId: "meta", toolName: "git_metadata", content: "ok" },
      ] : []),
      { role: "assistant", content: [
        ...(mode === "group" ? [{ type: "toolCall", id: "list", name: "list_tree", arguments: {} }] : []),
        { type: "toolCall", id: read ? read.id : "read", name: "read_file", arguments: { path: read?.path ?? name } },
        ...(mode === "reverse" || mode === "prior" || mode === "tools" ? [{ type: "toolCall", id: "list", name: "list_tree", arguments: {} }] : []),
        ...(mode === "batch" ? [
          { type: "toolCall", id: "list", name: "read_file", arguments: { path: "Cargo.toml" } },
          { type: "toolCall", id: "extra", name: "read_file", arguments: { path: "signing.yaml" } },
        ] : []),
      ] },
      ...(mode !== "single" && (mode !== "tools" || state.signed || state.failed)
        ? [{ role: "toolResult", toolCallId: "list", toolName: mode === "batch" ? "read_file" : "list_tree",
          isError: mode === "tools" && state.failed, content: mode === "tools" && state.failed ? "missing directory" : "ok" }] : []),
      ...(mode === "batch" && state.failed ? [{ role: "toolResult", toolCallId: "extra", toolName: "read_file", isError: true, content: "missing profile" }] : []),
      ...(mode === "batch" && state.signed ? [{ role: "toolResult", toolCallId: "extra", toolName: "read_file", content: "ok" }] : []),
      ...(state.complete ? [{ role: "toolResult", toolCallId: "read", toolName: "read_file", content: JSON.stringify({ path: name, content: "signed-package" }) }] : []),
      ...(state.narrated ? [{ role: "assistant", content: "I found the signing settings." }] : []),
      ...(state.nextBatch ? [
        { role: "assistant", content: [{ type: "toolCall", id: "next", name: "list_tree", arguments: {} }] },
        { role: "toolResult", toolCallId: "next", toolName: "list_tree", content: "ok" },
      ] : []),
    ];
    return route.fulfill({ json: { next_cursor: null,
      preview: state.preview ? { revision: 1, text: en ? "I found the signing settings." : "已找到签名配置。" } : undefined,
      messages: payloads.map((payload, i) => ({
        sequence: i + 1, kind: "message", payload, created_at: build.created_at,
      })).slice(after) } });
  });
  await page.goto(workspaceURL(`/projects/${project.slug}/builds/${build.number}`));
  await page.getByRole("tab", { name: "Agent", exact: true }).click();
  await expect(page.locator(".agent-transcript")).toContainText(en ? "packaging settings" : "打包脚本");
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  return state;
}

for (const en of [false, true]) test(`single operations retain path context and extension (${en ? "en" : "zh"})`, async ({ page }, info) => {
  const mobile = info.project.name === "mobile";
  if (mobile) await page.setViewportSize({ width: 320, height: 600 });
  const paths = ["apps/desktop/package.json", "apps/desktop/config/production/platforms/macos",
    "apps/desktop/config/production/platforms/windows/package.json"];
  const path = "apps/desktop/electron-builder.production.universal.yml";
  const { writes } = await openPending(page, "single", en, { id: "read", path }, paths);
  const rows = page.locator(".agent-transcript > li > .agent-action");
  await expect(rows).toHaveCount(3);
  const waiting = page.locator(".agent-awaiting");
  await expect(waiting.locator("code")).toHaveAttribute("title", path);
  const file = waiting.locator("bdi");
  await expect(file).toHaveText("electron-builder.production.universal.yml");
  expect(await file.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  if (mobile) expect(await file.locator("span").evaluate(el => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0);
  for (const [index, full] of paths.entries()) {
    const row = rows.nth(index);
    await expect(row.locator("code")).toHaveAttribute("title", full);
    await expect(row).toHaveAccessibleName(new RegExp(full.replaceAll(".", "\\.")));
    const layout = await row.evaluate(el => {
      const box = el.getBoundingClientRect();
      const label = el.querySelector("code")!;
      return { width: box.width, height: box.height, text: label.innerText,
        gap: box.right - label.getBoundingClientRect().right, overflow: el.scrollWidth - el.clientWidth };
    });
    expect(layout.overflow).toBeLessThanOrEqual(1);
    expect(layout.gap).toBeLessThan(36);
    if (mobile) {
      expect(layout.height).toBe(44);
      await expect(row.locator(".agent-path-prefix > span")).toBeHidden();
      expect(layout.text).toContain(["desktop/", "platforms/macos", "windows/"][index]);
    }
  }
  const last = rows.last();
  if (mobile) await last.tap();
  else await last.press("Enter");
  await expect(page.getByRole("dialog")).toContainText(paths[2]);
  await page.keyboard.press("Escape");
  await expect(last).toBeFocused();
  await page.setViewportSize({ width: 1200, height: 800 });
  await expect(last.locator(".agent-path-prefix > span")).toBeVisible();
  await expect(last.locator("code")).toHaveAttribute("title", paths[2]);
  expect(writes).toEqual([]);
});

test("folding the supplement keeps the pending file readable with and without a draft", async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 420 });
  const { writes } = await openPending(page, "single");
  const input = page.getByRole("textbox", { name: "Add requirements" });
  const waiting = page.locator(".agent-progress").getByRole("button", { name: /Read file.*signing\/package.json/ });
  await expect(waiting).toBeVisible();
  const width = () => waiting.locator("code").evaluate(node => node.clientWidth);
  const initial = await width();
  await page.getByRole("button", { name: "Collapse editor" }).click();
  await page.screenshot({ path: info.outputPath("agent-folded-empty.png"), scale: "css" });
  expect.soft(await width()).toBeGreaterThanOrEqual(initial);
  await page.getByRole("button", { name: "Add requirements", exact: true }).click();
  await input.fill("Keep the signing settings for macOS");
  await input.press("Escape");
  await page.screenshot({ path: info.outputPath("agent-folded-wait.png"), scale: "css" });
  expect(await width()).toBeGreaterThanOrEqual(initial);
  await expect(waiting).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("button", { name: "Resume editing" })).toBeInViewport({ ratio: 1 });
  expect(writes).toEqual([]);
});

test("the folded supplement stays put from pending actions to the first reply", async ({ page }, info) => {
  const touch = info.project.use.hasTouch;
  if (touch) await page.setViewportSize({ width: 320, height: 360 });
  const state = await openPending(page, "tools");
  const input = page.getByRole("textbox", { name: "Add requirements" });
  const add = page.getByRole("button", { name: "Add requirements", exact: true });
  const batch = page.locator(".agent-batch-toggle");
  const history = page.locator(".agent-stream");
  await page.evaluate(() => document.fonts.ready);
  const initial = (await history.boundingBox())!;
  await input.press("Escape");
  await expect(add).toBeFocused();
  const folded = (await add.boundingBox())!;
  await expect(add.getByText("Add requirements", { exact: true })).toBeVisible();
  await expect(add).toBeInViewport({ ratio: 1 });
  expect(folded.height).toBeGreaterThanOrEqual(touch ? 44 : 36);
  expect((await history.boundingBox())!.height).toBeGreaterThan(initial.height);
  await expect(batch).toHaveAccessibleName("0/2 results");
  state.signed = true;
  await page.clock.fastForward(1100);
  await expect(batch).toHaveAccessibleName("1/2 results");
  await expect(batch).toBeInViewport({ ratio: 1 });
  const file = page.locator(".agent-awaiting code");
  await expect(file).toContainText("package.json");
  await expect(file).toBeInViewport({ ratio: 1 });
  const count = (await batch.boundingBox())!;
  expect(count.y + count.height).toBeLessThanOrEqual(folded.y);
  expect(await add.boundingBox()).toEqual(folded);
  state.complete = state.preview = true;
  await page.clock.fastForward(1100);
  await expect(page.locator(".agent-preview")).toBeInViewport({ ratio: 1 });
  expect(await add.boundingBox()).toEqual(folded);
  await expect(add).toBeFocused();
  if (touch) await add.tap();
  else await add.press("Enter");
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("");
  expect(state.writes).toEqual([]);
  await page.close();
});

test("pending details stay next to the draft as groups open and generations change", async ({ page }, info) => {
  const state = await openPending(page, "group");
  const group = page.locator(".agent-operations");
  const progress = page.locator(".agent-progress");
  const waiting = progress.getByRole("button", { name: /读取文件.*package.json/ });
  await page.screenshot({ path: info.outputPath("agent-pending.png"), scale: "css" });
  const count = progress.getByRole("button", { name: "已返回 1/2" });
  await expect(count).toBeInViewport({ ratio: 1 });
  await expect(group.locator("summary")).toBeHidden();
  await expect(waiting).toBeInViewport({ ratio: 1 });
  await expect(waiting).toContainText("等待结果");
  await expect(progress).not.toContainText("正在生成构建计划");
  await expect(progress).toContainText("2 次模型调用");
  await count.click();
  await expect(group.locator("summary")).toBeFocused();
  await expect(group.locator("summary")).toContainText("2 条操作记录");
  await expect(group.locator("summary")).not.toContainText("已返回");
  await expect(waiting).toBeVisible();
  await expect(group.getByRole("button", { name: /读取文件.*package.json/ })).toBeVisible();
  await group.locator("summary").click();
  await expect(count).toBeFocused();
  await waiting.press("Enter");
  const dialog = page.getByRole("dialog", { name: "动作详情" });
  await expect(dialog).toContainText("package.json");
  await expect(dialog).toContainText("等待结果记录");
  await page.keyboard.press("Escape");
  await expect(waiting).toBeFocused();
  state.generation = 2;
  await page.clock.fastForward(3100);
  await expect(waiting).toHaveCount(0);
  await expect(group.locator("summary")).not.toContainText("已返回");
  await expect(progress).toBeFocused();
  state.generation = 1;
  await page.clock.fastForward(3100);
  await expect(waiting).toBeVisible();
  state.complete = true;
  await page.clock.fastForward(1100);
  await expect(waiting).toHaveCount(0);
  await expect(progress).toContainText("正在生成构建计划");
  await expect(group.locator("summary")).toContainText("2 条操作记录");
  expect(state.writes).toEqual([]);
});

for (const en of [true, false]) test(`mixed tools share a progress row through the first reply (${en ? "en" : "zh"})`, async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 420 });
  const state = await openPending(page, "tools", en);
  const progress = page.locator(".agent-progress");
  const group = page.locator(".agent-operations");
  const waiting = progress.locator(".agent-awaiting");
  const toggle = progress.locator(".agent-batch-toggle");
  const shot = (name: string) => page.screenshot({ path: info.outputPath("agent-tools-" + name + (en ? "-dark" : "") + ".png"), scale: "css" });
  const label = en ? "Browse repository" : "浏览仓库目录";
  const draft = page.locator("textarea[name=answer]");
  if (en) await draft.fill("Keep debug symbols");
  const goal = page.locator(".agent-turn[data-role=goal]");
  const positions = () => page.locator(".planning-audit").evaluate(el =>
    Array.from(el.querySelectorAll(".agent-turn[data-role=goal], .agent-turn[data-role=agent]:not(.agent-preview), textarea")).map(node => node.getBoundingClientRect().top));
  await page.evaluate(() => document.fonts.ready);
  const initialPositions = await positions();
  await expect(waiting).toContainText(label);
  await shot("start");
  await expect(toggle).toHaveAccessibleName(en ? "0/2 results" : "已返回 0/2", { timeout: 1600 });
  const initial = await toggle.boundingBox();
  await expect(group.locator("summary")).toBeHidden();
  expect(await waiting.locator("span").first().evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await toggle.press("Enter");
  const rows = group.locator(".agent-action");
  await expect(rows).toHaveCount(2);
  await expect(rows.last()).toHaveAccessibleName(en ? /Browse repository.*Awaiting result/ : /浏览仓库目录.*等待结果/);
  await expect(rows.last()).toBeInViewport({ ratio: 1 });
  await shot("open");
  await rows.last().press("Escape");
  await expect(toggle).toBeFocused();
  if (en) await draft.focus();
  state.signed = true;
  await page.clock.fastForward(1100);
  await expect(toggle).toHaveAccessibleName(en ? "1/2 results" : "已返回 1/2");
  await expect(waiting).toContainText("package.json");
  await expect(group.locator("summary")).toBeHidden();
  if (info.project.name === "mobile") expect(await toggle.boundingBox()).toEqual(initial);
  await shot("read");
  if (en) {
    await expect(draft).toBeFocused();
    expect(await positions()).toEqual(initialPositions);
  } else await expect(toggle).toBeFocused();
  state.complete = true;
  state.preview = true;
  await page.clock.fastForward(1100);
  await expect(page.locator(".agent-preview")).toBeInViewport({ ratio: 1 });
  await expect(group.locator("summary")).toBeVisible();
  await expect(progress.getByRole("button")).toHaveCount(0);
  await expect(progress).toContainText(en ? "Writing a reply" : "正在回复");
  await shot("reply");
  const summary = group.locator("summary");
  const titles = summary.locator(".agent-operation-summary");
  await expect(summary).toHaveAccessibleName(en ? /2 actions.*Read file.*Browse repository/ : /2 条操作记录.*读取文件.*浏览仓库目录/);
  expect(await titles.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  expect(await summary.evaluate(el => el.clientHeight)).toBeLessThanOrEqual(44);
  if (en) {
    await expect(draft).toBeFocused();
    await expect(draft).toHaveValue("Keep debug symbols");
    await expect(goal).toBeInViewport({ ratio: 1, timeout: 1400 });
    expect(await positions()).toEqual(initialPositions);
  } else await expect(progress).toBeFocused();
  expect(state.writes).toEqual([]);
});

for (const reading of [false, true]) test(`a saved reply joins source batches without interrupting reading (open=${reading})`, async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 600 });
  const state = await openPending(page, "tools", true, undefined, ["first.json", "second.json"]);
  const draft = page.locator("textarea[name=answer]");
  await draft.fill("Keep debug symbols");
  const groups = page.locator(".agent-operations");
  const latest = groups.last();
  const summary = latest.locator("summary");
  await expect(groups).toHaveCount(2);
  await expect(page.locator(".agent-batch-toggle")).toHaveAccessibleName("0/2 results");
  state.signed = state.complete = state.preview = true;
  await page.clock.fastForward(1100);
  await expect(page.locator(".agent-preview")).toContainText("I found the signing settings.");
  await expect(groups).toHaveCount(2);
  await expect(summary).toHaveAccessibleName(/2 actions.*Read file.*Browse repository/);
  const file = latest.locator(".agent-action").first();
  if (reading) {
    await summary.press("Enter");
    await file.press("Enter");
    await expect(page.getByRole("dialog")).toContainText("signed-package");
  }
  state.preview = false;
  state.narrated = true;
  await page.clock.fastForward(1100);
  await expect(page.locator(".agent-preview")).toHaveCount(0);
  await expect(page.locator(".agent-transcript")).toContainText("I found the signing settings.");
  if (reading) {
    await expect(groups).toHaveCount(2);
    await expect(latest).toHaveAttribute("open", "");
    await page.keyboard.press("Escape");
    await expect(file).toBeFocused();
    await file.press("Escape");
    await expect(summary).toBeFocused();
    await expect(groups).toHaveCount(2);
    await draft.focus();
  }
  await expect(groups).toHaveCount(1);
  await expect(summary).toHaveAccessibleName("4 source lookups");
  const shortcut = page.locator(".agent-file-link");
  await expect(shortcut).toHaveAttribute("title", reading ? /signing\/package\.json$/ : "first.json");
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue("Keep debug symbols");
  expect(state.writes).toEqual([]);
});

test("a mixed tool failure restores the summary and direct evidence during a wait", async ({ page }) => {
  const state = await openPending(page, "tools");
  const toggle = page.getByRole("button", { name: "0/2 results" });
  await toggle.focus();
  state.failed = true;
  await page.clock.fastForward(1100);
  await expect(toggle).toHaveCount(0);
  await expect(page.locator(".agent-progress")).toBeFocused();
  const summary = page.locator(".agent-operations summary");
  await expect(summary).toContainText("1/2 results");
  await expect(summary).toContainText("1 failed");
  await expect(page.locator(".agent-awaiting")).toContainText("package.json");
  await page.locator(".agent-issue").click();
  await expect(page.getByRole("dialog")).toContainText("missing directory");
  expect(state.writes).toEqual([]);
});

test("batch results update out of order without obscuring failures or displacing the draft", async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 560 });
  const state = await openPending(page, "batch");
  const draft = page.getByRole("textbox", { name: "Add requirements" });
  await draft.fill("Keep debug symbols");
  const y = () => draft.evaluate(node => node.getBoundingClientRect().top);
  const top = await y();
  const summary = page.locator(".agent-operations summary");
  const waiting = page.locator(".agent-awaiting");
  await expect(waiting).toContainText("signing.yaml");
  await page.screenshot({ path: info.outputPath("agent-batch.png"), scale: "css" });
  const toggle = page.getByRole("button", { name: "1/3 results" });
  await expect(toggle).toBeInViewport({ ratio: 1 });
  await expect(summary).toBeHidden();
  expect(await waiting.locator("bdi").evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  expect(await page.locator(".agent-progress").evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  if (info.project.name === "mobile") {
    const box = await toggle.boundingBox();
    expect(Math.min(box!.width, box!.height)).toBeGreaterThanOrEqual(44);
  }
  state.failed = true;
  await page.clock.fastForward(1100);
  await expect(waiting).toContainText("package.json");
  await expect(page.locator(".agent-batch-toggle")).toHaveCount(0);
  await expect(summary).toBeVisible();
  await expect(summary).toContainText("2/3 results");
  await expect(summary).toContainText("1 failed");
  await expect(summary).not.toContainText("rejected");
  await expect(page.locator(".agent-issue")).toContainText("signing.yaml");
  await page.screenshot({ path: info.outputPath("agent-batch-error.png"), scale: "css" });
  const results = summary.locator(".agent-batch-results");
  expect(await results.evaluate(node => node.getBoundingClientRect().top)).toBeCloseTo(
    await summary.locator(".agent-failures").evaluate(node => node.getBoundingClientRect().top), 0);
  const report = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(report.violations.map(v => [v.id, v.nodes.map(node => node.target)])).toEqual([]);
  expect(await y()).toBeCloseTo(top, 0);
  expect(await summary.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await expect(draft).toBeFocused();
  await summary.press("Enter");
  await expect(page.locator(".agent-operations .agent-action")).toHaveCount(3);
  state.complete = true;
  await page.clock.fastForward(1100);
  await expect(waiting).toHaveCount(0);
  await expect(summary).not.toContainText("2/3");
  await expect(summary).toContainText("1 failed");
  await expect(summary).not.toContainText("rejected");
  await expect(summary).toBeFocused();
  await expect(page.locator(".agent-operations")).toHaveAttribute("open", "");
  await expect(draft).toHaveValue("Keep debug symbols");
  expect(state.writes).toEqual([]);
});

test("batch results open the file list and keep it open when a read fails", async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 480 });
  const state = await openPending(page, "batch");
  const toggle = page.getByRole("button", { name: "1/3 results" });
  const summary = page.locator(".agent-operations summary");
  const waiting = page.locator(".agent-awaiting");
  await waiting.click();
  await expect(page.getByRole("dialog")).toContainText("signing.yaml");
  await page.keyboard.press("Escape");
  await expect(waiting).toBeFocused();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(summary).toBeFocused();
  await expect(summary).toBeInViewport({ ratio: 1 });
  await expect(summary).not.toContainText("1/3");
  const files = page.locator(".agent-operations").getByRole("button", { name: /Read file/ });
  await expect(files).toHaveCount(3);
  await expect(files.first()).toHaveAccessibleName(/signing\/package.json.*Awaiting result record/);
  expect(await files.first().locator("bdi").last().evaluate(node => node.clientWidth)).toBeGreaterThan(60);
  await page.screenshot({ path: info.outputPath("agent-batch-open.png"), scale: "css" });
  await files.first().press("Escape");
  await expect(summary).toBeHidden();
  await expect(toggle).toBeFocused();
  await toggle.press("Enter");
  await expect(summary).toBeFocused();
  state.failed = true;
  await page.clock.fastForward(1100);
  await expect(summary).toContainText("1 failed");
  await expect(summary).toBeFocused();
  await expect(files).toHaveCount(3);
  await summary.press("Enter");
  await expect(page.locator(".agent-issue")).toContainText("signing.yaml");
  expect(state.writes).toEqual([]);
});

test("batch results stay in one line until the last read restores the file shortcut", async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 560 });
  const state = await openPending(page, "batch", false);
  const summary = page.locator(".agent-operations summary");
  const toggle = page.getByRole("button", { name: "已返回 1/3" });
  await expect(toggle).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath("agent-batch-cn.png"), scale: "css" });
  const report = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(report.violations.map(v => [v.id, v.nodes.map(node => node.target)])).toEqual([]);
  await page.getByRole("button", { name: "收起对话" }).click();
  await toggle.press("Enter");
  await expect(summary).toBeFocused();
  await expect(summary).toBeInViewport({ ratio: 1 });
  await summary.press("Enter");
  await expect(toggle).toBeFocused();
  state.signed = true;
  await page.clock.fastForward(1100);
  await expect(page.getByRole("button", { name: "已返回 2/3" })).toBeFocused();
  await expect(page.locator(".agent-awaiting")).toContainText("package.json");
  await expect(summary).toBeHidden();
  state.complete = true;
  await page.clock.fastForward(1100);
  await expect(page.locator(".agent-progress")).toBeFocused();
  await expect(page.locator(".agent-file-link")).toContainText("package.json");
  await expect(summary).toBeVisible();
  await expect(page.locator(".agent-batch-toggle")).toHaveCount(0);
  expect(state.writes).toEqual([]);
});

test("batch results return focus to progress when a preview supersedes the wait", async ({ page }) => {
  const state = await openPending(page, "batch");
  await page.getByRole("button", { name: "1/3 results" }).focus();
  state.preview = true;
  await page.clock.fastForward(1100);
  await expect(page.locator(".agent-preview")).toBeVisible();
  await expect(page.locator(".agent-progress")).toBeFocused();
  await expect(page.locator(".agent-operations summary")).toBeVisible();
  await expect(page.locator(".agent-operations summary")).not.toContainText("1/3");
  expect(state.writes).toEqual([]);
});

test("a mixed action group counts only the latest batch and drops the count on preview", async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 520 });
  const state = await openPending(page, "prior");
  const summary = page.locator(".agent-operations summary");
  await expect(summary).toContainText("3 actions");
  await page.screenshot({ path: info.outputPath("agent-batch-mixed.png"), scale: "css" });
  expect(await summary.innerText()).toContain("Latest batch · 1/2 results");
  await summary.press("Enter");
  await expect(page.locator(".agent-operations .agent-action")).toHaveCount(3);
  state.preview = true;
  await page.clock.fastForward(1100);
  await expect(page.locator(".agent-preview")).toBeVisible();
  await expect(summary).not.toContainText("1/2");
  await expect(summary).toBeFocused();
  await expect(page.locator(".agent-operations")).toHaveAttribute("open", "");
  expect(state.writes).toEqual([]);
});

test("preview and later tool batches supersede older waits while the user is typing", async ({ page }) => {
  const state = await openPending(page, "reverse");
  const draft = page.getByRole("textbox", { name: "Add requirements" });
  const progress = page.locator(".agent-progress");
  await draft.fill("Keep debug symbols");
  await expect(progress).toContainText("package.json");
  state.preview = true;
  await page.clock.fastForward(1100);
  await expect(progress).toContainText("Writing a reply");
  await expect(progress).not.toContainText("package.json");
  state.preview = false;
  state.nextBatch = true;
  await page.clock.fastForward(1100);
  await expect(progress).toContainText("Preparing the build plan");
  await expect(progress.getByRole("button")).toHaveCount(0);
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue("Keep debug symbols");
  expect(state.writes).toEqual([]);
});

for (const mode of ["single", "reverse"] as const) test(`pending tools follow only the current batch and keep the inspected result (${mode})`, async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 420 });
  const state = await openPending(page, mode);
  const draft = page.getByRole("textbox", { name: "Add requirements" });
  await draft.fill("Keep debug symbols");
  const progress = page.locator(".agent-progress");
  const waiting = progress.getByRole("button", { name: /Read file.*signing\/package.json/ });
  const history = page.getByRole("region", { name: "Chat history" });
  await expect(draft).toBeFocused();
  await page.screenshot({ path: info.outputPath("agent-wait-" + mode + ".png"), scale: "css" });
  await expect(waiting).toBeInViewport({ ratio: 1 });
  await expect(waiting).toContainText("Awaiting result");
  await expect(waiting.locator("bdi").first()).toHaveText("package.json");
  await expect(history.getByRole("button", { name: /Read file/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Send and replan" })).toBeInViewport({ ratio: 1 });
  expect(await progress.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  const audit = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(audit.violations.map(v => [v.id, v.nodes.map(node => node.target)])).toEqual([]);
  await waiting.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("apps/desktop/config/production/signing/package.json");
  await page.screenshot({ path: info.outputPath("agent-wait-detail-" + mode + ".png"), scale: "css" });
  const result = dialog.getByRole("tab", { name: "Result", exact: true });
  const raw = dialog.getByRole("tab", { name: "Raw", exact: true });
  await expect(dialog.getByText(/No saved result yet/)).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByRole("button", { name: "Copy raw records" })).toBeVisible();
  // 打开动画会移动整个弹窗。在同一帧测量所有标签。
  const tabs = await dialog.getByRole("tab").evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().top));
  expect(tabs).toHaveLength(3);
  expect(new Set(tabs).size).toBe(1);
  await result.press("ArrowRight");
  await expect(dialog.getByRole("tab", { name: "Arguments" })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(raw).toBeFocused();
  await expect(dialog.getByRole("tabpanel")).toContainText("toolCall");
  await raw.press("Home");
  state.complete = true;
  await page.clock.fastForward(1100);
  await expect(dialog).toContainText("signed-package");
  await expect(dialog.getByText("apps/desktop/config/production/signing/package.json", { exact: true })).toHaveCount(1);
  await expect(result).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(progress).toBeFocused();
  await expect(progress).toContainText("Preparing the build plan");
  if (mode === "single") await expect(history.getByRole("button", { name: /Read file.*package.json/ })).toBeVisible();
  state.preview = true;
  await page.clock.fastForward(1100);
  await expect(progress).toContainText("Writing a reply");
  await expect(draft).toHaveValue("Keep debug symbols");
  await expect(draft).not.toBeFocused();
  expect(state.writes).toEqual([]);
});

for (const [reason, read] of Object.entries({
  missing: { path: "package.json" },
  duplicate: { id: "list", path: "package.json" },
  path: { id: "read", path: " " },
})) test(`unverified tool batch keeps the original records visible (${reason})`, async ({ page }) => {
  const { writes } = await openPending(page, "tools", true, read);
  const group = page.locator(".agent-operations");
  await expect(page.locator(".agent-batch-toggle")).toHaveCount(0);
  await expect(group.locator("summary")).toBeVisible();
  await expect(group.locator("summary")).toContainText("0/2 results");
  await group.locator("summary").press("Enter");
  const rows = group.locator(".agent-action");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("Read file");
  await expect(rows.last()).toContainText("Browse repository");
  await rows.first().press("Enter");
  await page.getByRole("tab", { name: "Raw", exact: true }).click();
  const source = page.getByRole("dialog").getByRole("tabpanel");
  await expect(source).toContainText("read_file");
  await expect(source).toContainText("list_tree");
  expect(writes).toEqual([]);
});
