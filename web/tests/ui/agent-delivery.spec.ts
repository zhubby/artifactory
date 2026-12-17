/**
 * [INPUT]: 依赖 agent-chat-fixture 的轮次切换、待回答和活动规划、模拟剪贴板与可延迟或损坏的提交回执。
 * [OUTPUT]: 验证回执校验、未确认原文的键盘阅读与复制、换轮后直接恢复草稿和选区、核对中回看原文、焦点与重试。
 * [POS]: 构建 Agent 发送异常的浏览器回归。长文测试在移除路由前关闭预览页。成功流程与预览接续由 agent-preview 覆盖。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { last, note, openChat, openPreview, run } from "./agent-chat-fixture";
import { build } from "./fixtures";

const submitAnswer = "**/build-main/clarifications";
const submitNote = "**/build-main/planning/supplements";
const snapshot = "**/projects/by-slug/desktop-client/builds/128";

async function copySubmission(page: Page, original: string, en: boolean, touch: boolean) {
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true,
    value: { writeText: async (text: string) => { document.documentElement.dataset.copied = text; } } }));
  const dialog = page.getByRole("dialog");
  const copy = dialog.getByRole("button", { name: en ? "Copy" : "复制", exact: true });
  const body = dialog.locator("[data-modal-scroll]");
  const position = await body.evaluate(el => el.scrollTop);
  await expect(copy).toBeInViewport({ ratio: 1 });
  const rect = (await copy.boundingBox())!;
  const close = (await dialog.locator(".modal-close").boundingBox())!;
  expect(Math.min(rect.width, rect.height, close.width, close.height)).toBeGreaterThanOrEqual(44);
  expect(rect.x + rect.width).toBeLessThanOrEqual(close.x);
  if (touch) await copy.tap();
  else await copy.press("Enter");
  await expect(page.locator("html")).toHaveAttribute("data-copied", original);
  const notice = page.locator(".notification[data-kind=success]");
  await expect(notice).toHaveText(en ? "Copied" : "已复制");
  const banner = (await notice.boundingBox())!;
  expect(banner.y + banner.height).toBeLessThanOrEqual((await dialog.boundingBox())!.y);
  expect(await body.evaluate(el => el.scrollTop)).toBe(position);
  await notice.locator(".notification-close").click();
}

for (const en of [false, true]) test(`restore the previous draft directly after a run change (${en ? "en" : "zh"})`, async ({ page }, info) => {
  const mobile = info.project.name === "mobile";
  if (mobile) await page.setViewportSize({ width: 320, height: 440 });
  if (en) {
    await page.context().addCookies([{ name: "artifactory-locale", value: "en", url: "http://127.0.0.1" }]);
    await page.addInitScript(() => localStorage.setItem("artifactory-theme", "dark"));
  }
  const { events, state } = await openPreview(page, 1, false, en);
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const shot = (step: string) => page.screenshot({ path: info.outputPath("recover-" + step + (en ? "-dark" : "") + ".png"), scale: "css" });
  const input = page.locator("textarea[name=answer]");
  const text = en ? "Keep debug symbols.\n  Build arm64 only." : "保留调试符号。\n  只打包 arm64。";
  await input.fill(text);
  await input.press("Shift+ArrowLeft");
  state.run = "second";
  await page.clock.fastForward(3100);
  const add = page.getByRole("button", { name: en ? "Add requirements" : "补充要求", exact: true });
  const recover = page.getByRole("button", { name: en ? "Restore previous draft" : "恢复上轮草稿", exact: true });
  await expect(add).toBeInViewport({ ratio: 1 });
  await expect(input).toHaveCount(0);
  await expect(page.locator(".agent-live")).not.toContainText("arm64");
  await shot("closed");
  await expect(recover).toBeInViewport({ ratio: 1 });
  await expect(add.locator("span")).toBeVisible();
  expect(await page.locator(".agent-live").evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  if (mobile) await recover.tap();
  else await recover.press("Enter");
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(text);
  await expect(recover).toHaveCount(0);
  expect(await input.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd, el.selectionDirection]))
    .toEqual([text.length - 1, text.length, "backward"]);
  await expect(page.locator(".agent-live button[type=submit]")).toBeInViewport({ ratio: 1 });
  await shot("restored");
  expect(events.writes).toEqual([]);
});

test("a short screen leaves room for the incoming question and interrupted draft", async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 328 });
  await openChat(page, { planning: true, dark: true });
  await page.getByRole("button", { name: "Expand chat" }).click();
  const input = page.locator("textarea[name=answer]");
  const text = "Keep debug symbols.\nBuild only for Apple silicon.";
  await input.fill(text);
  const question = "Which targets should I sign?";
  const choices = ["Sign both desktop installers", "Sign only the macOS build", "Skip signing for this build"];
  await page.route(snapshot, route => route.fulfill({ json: { ...build, status: "needs_input", jobs: [],
    source_manifest_id: "fixed", clarification: { question, choices, run_id: run } } }));
  await page.route(submitNote, route => route.fulfill({ status: 409, json: { error: "planning run changed" } }));
  await input.press("Control+Enter");
  await page.locator(".notification-close").click();
  const recover = page.getByRole("button", { name: "Insert unsent note", exact: true });
  await expect(recover).toHaveAccessibleDescription(text.replace("\n", " "));
  await page.screenshot({ path: info.outputPath("recover-short.png"), scale: "css" });
  await expect(page.locator(".agent-question").getByText(question)).toBeInViewport({ ratio: 1 });
  await expect(recover).toBeInViewport({ ratio: 1 });
  await expect(input).toHaveValue("");
  await input.fill("Sign the DMG.");
  await recover.press("Enter");
  await expect(input).toHaveValue("Sign the DMG.\n" + text);
  await expect(input).toBeFocused();
  await expect(recover).toHaveCount(0);
});

test("a previous draft with only a quote is identified before recovery and cannot be sent alone", async ({ page }) => {
  const { events, state } = await openPreview(page);
  const line = "我会先检查项目的打包配置。";
  await page.locator(".agent-turn").getByText(line).click();
  await page.getByRole("button", { name: "引用", exact: true }).click();
  await expect(page.locator(".agent-quote")).toContainText(line);
  state.run = "second";
  await page.clock.fastForward(3100);
  await page.getByRole("button", { name: "补充要求", exact: true }).click();
  const recover = page.getByRole("button", { name: "恢复上轮草稿", exact: true });
  await expect(recover).toHaveAccessibleDescription("引用 " + line);
  await expect(page.locator(".agent-quote")).toHaveCount(0);
  await recover.click();
  await expect(page.locator(".agent-quote")).toContainText(line);
  await expect(page.locator("textarea[name=answer]")).toBeFocused();
  await expect(page.getByRole("button", { name: "补充并重新规划" })).toBeDisabled();
  expect(events.writes).toEqual([]);
});

for (const planning of [false, true]) for (const en of [false, true]) {
  test(`review an unconfirmed submission without touching the edited draft (planning=${planning}, ${en ? "en" : "zh"})`, async ({ page }, info) => {
    if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 480 });
    const sent = await openChat(page, { planning, dark: en });
    await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
    const input = page.locator("textarea[name=answer]");
    const initial = en ? "Build both targets.\nKeep **debug** files." : "构建两个目标。\n保留 **调试** 文件。";
    const edit = en ? "Build the DMG only." : "只生成 DMG。";
    await page.locator(".agent-turn").getByText(last).click();
    await page.getByRole("button", { name: en ? "Quote" : "引用", exact: true }).click();
    await input.fill(initial);
    const writes: string[] = [];
    await page.route(planning ? submitNote : submitAnswer, route => {
      writes.push(route.request().postDataJSON()[planning ? "message" : "answer"]);
      return route.abort("failed");
    }, { times: 1 });
    await input.press("Control+Enter");
    await expect(page.locator(".notification[data-kind=error]")).toBeVisible();
    await page.locator(".agent-quote button").last().click();
    await input.fill(edit);
    await input.press("Shift+ArrowLeft");
    const shot = (name: string) => page.screenshot({ path: info.outputPath("agent-attempt-" + name +
      (planning ? "-plan" : "") + (en ? "-dark" : "") + ".png"), scale: "css" });
    await shot("edit");
    const review = page.getByRole("button", { name: en ? /Unconfirmed/ : /未确认送达/ });
    const check = page.getByRole("button", { name: en ? "Check status" : "核对状态" });
    await expect(review).toBeInViewport({ ratio: 1 });
    await expect(check).toBeInViewport({ ratio: 1 });
    await expect(page.locator(".agent-current button[type=submit]")).toBeInViewport({ ratio: 1 });
    const controls = await page.locator(".agent-delivery button").evaluateAll(nodes =>
      nodes.map(el => el.getBoundingClientRect().top));
    expect(controls[0]).toBeCloseTo(controls[1], 0);
    expect(await review.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    expect(await input.evaluate((el: HTMLTextAreaElement) => el.form!.scrollWidth - el.form!.clientWidth)).toBeLessThanOrEqual(1);
    if (info.project.use.hasTouch) await review.tap();
    else await review.press("Enter");
    const dialog = page.getByRole("dialog", { name: en ? "Last submission" : "上次提交" });
    await expect(dialog).toBeVisible();
    await expect(page.locator(".notification[data-kind=error]")).toHaveCount(0);
    await expect(dialog).toHaveAccessibleDescription(en ? /confirm delivery/ : /未能确认/);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toContain(last);
    expect(writes[0]).toContain(initial);
    expect(await dialog.locator("[data-modal-scroll]").textContent()).toBe(writes[0]);
    await expect(dialog.getByRole("textbox")).toHaveCount(0);
    await shot("review");
    expect((await dialog.boundingBox())!.width).toBeLessThan(500);
    await copySubmission(page, writes[0], en, !!info.project.use.hasTouch);
    await page.keyboard.press("Control+Enter");
    await page.keyboard.press("Escape");
    await expect(review).toBeFocused();
    await expect(input).toHaveValue(edit);
    await expect(page.locator(".agent-quote")).toHaveCount(0);
    expect(await input.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd, el.selectionDirection]))
      .toEqual([edit.length - 1, edit.length, "backward"]);
    expect(sent).toHaveLength(0);
    await input.press("Control+Enter");
    await expect(page.locator(".agent-receipt [role=status]")).toHaveText(en ? "Waiting for a build update" : "等待构建更新");
    await expect(review).toHaveCount(0);
    await expect(page.locator(".notification[data-kind=success]")).toHaveText(en ? "Sent" : "已发送");
    expect(sent).toEqual([planning ? { message: edit, run_id: run } : { answer: edit, run_id: run }]);
  });
}

test("a long unconfirmed submission can be read in full on a short screen", async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 360 });
  await openChat(page, { planning: true, dark: true });
  await page.getByRole("button", { name: "Expand chat" }).click();
  const input = page.locator("textarea[name=answer]");
  const original = "Build both CPU targets.\n" + "x".repeat(1500) + "\nKeep the manifest.";
  await input.fill(original);
  await page.route(submitNote, route => route.fulfill({ body: "" }));
  await input.press("Control+Enter");
  await expect(page.locator(".notification[data-kind=error]")).toBeVisible();
  await input.fill("y".repeat(8001));
  await expect(input).toHaveAttribute("aria-invalid", "true");
  const review = page.getByRole("button", { name: "Unconfirmed" });
  await expect(review).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("button", { name: "Check status" })).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".agent-current button[type=submit]")).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath("agent-attempt-limit.png"), scale: "css" });
  await review.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Last submission" });
  await expect(page.locator(".notification[data-kind=error]")).toHaveCount(0);
  const body = dialog.locator("[data-modal-scroll]");
  expect(await body.textContent()).toBe(original);
  expect(await body.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  expect(await body.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0);
  expect(await body.evaluate(el => el.clientHeight)).toBeGreaterThanOrEqual(230);
  await body.locator("[tabindex='0']").press("End");
  await expect.poll(() => body.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1);
  await copySubmission(page, original, true, !!info.project.use.hasTouch);
  const audit = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(audit.violations.map(v => v.id)).toEqual([]);
  await expect(dialog.getByRole("button").first()).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");
  await expect(review).toBeFocused();
  await expect(input).toHaveValue("y".repeat(8001));
  // 先关闭预览页，避免 WebKit 在模拟路由移除后继续轮询。
  await page.close();
});

test("review an unconfirmed submission during a status check without covering the original", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 480 });
  const writes = await openChat(page, { planning: true, dark: true });
  await page.getByRole("button", { name: "Expand chat" }).click();
  const input = page.locator("textarea[name=answer]");
  await input.fill(note);
  await page.route(submitNote, route => route.abort("failed"), { times: 1 });
  await input.press("Control+Enter");
  await expect(page.locator(".notification[data-kind=error]")).toBeVisible();
  const pending = Promise.withResolvers<void>();
  const check = page.getByRole("button", { name: "Check status" });
  await page.route(snapshot, async route => {
    await pending.promise;
    return route.fallback();
  });
  try {
    await check.click();
    await expect(check).toHaveAttribute("aria-busy", "true");
    await page.getByRole("button", { name: "Unconfirmed" }).click();
    await expect(page.getByRole("dialog")).toContainText(note);
  } finally { pending.resolve(); }
  await expect(page.locator(".agent-check")).toHaveAttribute("aria-busy", "false");
  await expect(page.locator(".notification")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(input).toHaveValue(note);
  expect(writes).toHaveLength(0);
});

for (const planning of [false, true]) test(`an empty success response never clears a draft (planning=${planning})`, async ({ page }, info) => {
  const en = planning;
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 480 });
  await page.clock.install();
  const sent = await openChat(page, { planning, dark: en });
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const input = page.getByRole("textbox", { name: en ? "Add requirements" : "补充说明" });
  const message = en ? "Keep debug symbols" : note;
  const send = page.getByRole("button", { name: en ? "Send and replan" : "发送并继续" });
  const shot = (name: string) => page.screenshot({ path: info.outputPath("agent-" + name + (en ? "-dark" : "") + ".png"), scale: "css" });
  await input.fill(message);
  await input.press("Shift+ArrowLeft");
  const endpoint = planning ? submitNote : submitAnswer;
  let attempts = 0;
  await page.route(endpoint, async route => {
    attempts++;
    return route.fulfill({ status: 200, body: "" });
  }, { times: 1 });
  await send.click();
  await expect(page.locator(".notification")).toBeVisible();
  await shot("no-ack");
  await page.locator(".notification-close").click();
  await shot("after-error");
  await expect(page.locator(".agent-receipt")).toHaveCount(0);
  await expect(input).toHaveValue(message);
  const check = page.getByRole("button", { name: en ? "Check status" : "核对状态" });
  await expect(check).toBeInViewport({ ratio: 1 });
  await expect(send).toBeInViewport({ ratio: 1 });
  const [verify, submit] = await Promise.all([check.boundingBox(), send.boundingBox()]);
  if (!verify || !submit) throw new Error("未找到核对或发送按钮");
  if (planning) expect(verify.y + verify.height).toBeLessThanOrEqual(submit.y);
  else {
    expect(verify.x + verify.width).toBeLessThanOrEqual(submit.x);
    expect(Math.abs(verify.y + verify.height / 2 - submit.y - submit.height / 2)).toBeLessThan(1);
  }
  await expect(input).toHaveAccessibleDescription(en ? /confirm delivery/ : /未能确认/);
  const report = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(report.violations.map(v => v.id)).toEqual([]);
  const pending = Promise.withResolvers<void>();
  let reads = 0;
  await page.route(snapshot, async route => {
    reads++;
    await pending.promise;
    return route.fallback();
  });
  try {
    await check.press("Enter");
    await expect(check).toHaveAttribute("aria-busy", "true");
    await expect(send).toBeDisabled();
    await input.press("Control+Enter");
    await expect.poll(() => reads).toBe(1);
  } finally { pending.resolve(); }
  await expect(send).toBeEnabled();
  await expect(page.locator(".notification[data-kind=info]")).toContainText(en ? "still unconfirmed" : "仍未确认");
  await expect(check).toBeVisible();
  await expect(input).toHaveValue(message);
  expect(await input.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd, node.selectionDirection]))
    .toEqual([message.length - 1, message.length, "backward"]);
  expect(sent).toEqual([]);
  await send.click();
  await expect(page.locator(".agent-receipt")).toBeVisible();
  await expect(check).toHaveCount(0);
  await expect(page.locator(".notification[data-kind=error]")).toHaveCount(0);
  expect(attempts).toBe(1);
  expect(sent).toEqual([planning ? { message, run_id: run } : { answer: message, run_id: run }]);
});

for (const planning of [false, true]) test(`only a matching response shape confirms delivery (planning=${planning})`, async ({ page }) => {
  await openChat(page, { planning });
  const input = page.locator("textarea[name=answer]");
  await input.fill(note);
  const invalid = planning ? [{ ok: true }, { run_id: "  " }, { run_id: run }, { run_id: 42 }] : [{ ok: false }, { ok: "true" }, { run_id: "next" }];
  for (const json of invalid) {
    await page.route(planning ? submitNote : submitAnswer, route => route.fulfill({ json }), { times: 1 });
    await input.press("Control+Enter");
    await expect(page.locator(".notification[data-kind=error]")).toBeVisible();
    await page.locator(".notification-close").click();
    await expect(input).toHaveValue(note);
    await expect(input).toBeFocused();
    await expect(page.locator(".agent-receipt")).toHaveCount(0);
  }
});

for (const edited of [false, true]) test(`a saved supplement is not offered twice, new edits survive (edited=${edited})`, async ({ page }) => {
  await page.clock.install();
  await openChat(page, { planning: true });
  const input = page.getByRole("textbox", { name: "补充要求" });
  await input.fill(note);
  let attempts = 0;
  await page.route(submitNote, route => {
    attempts++;
    return route.abort("failed");
  });
  await input.press("Control+Enter");
  const check = page.getByRole("button", { name: "核对状态" });
  await expect(check).toBeVisible();
  const replacement = "另外生成校验清单。";
  if (edited) await input.fill(replacement);
  await page.route(snapshot, route => route.fulfill({ json: { ...build, status: "planning", jobs: [], source_manifest_id: "fixed",
    planning_context: { clarifications: [{ kind: "supplement", answer: note, run_id: "next-run" }] } } }));
  if (!edited) {
    await check.click();
    await expect(page.locator(".agent-receipt")).toContainText("等待新一轮规划");
    await expect(input).toHaveCount(0);
    await expect(page.locator(".notification[data-kind=error]")).toHaveCount(0);
  }
  await page.route("**/builds/build-main/activity", route => route.fulfill({ json: {
    build_id: build.id, generated_at: build.created_at, events: [], truncated: false,
    planning: { plans: [], events: [], runs: [{ id: "next-run", state: "leased", purpose: "initial", calls: 1, usage: {} }] },
  } }));
  await page.getByRole("button", { name: edited ? "核对状态" : "刷新构建状态" }).click();
  if (edited) {
    await page.getByRole("button", { name: "补充要求", exact: true }).click();
    await page.getByRole("button", { name: "恢复上轮草稿" }).click();
  }
  await expect(input).toHaveValue(edited ? replacement : "");
  await expect(page.getByRole("button", { name: "恢复上轮草稿" })).toHaveCount(0);
  await expect(page.locator(".agent-transcript").getByText(note, { exact: true })).toHaveCount(1);
  expect(attempts).toBe(1);
});

test("new activity cannot offer the old submission while its snapshot is still loading", async ({ page }) => {
  await page.clock.install();
  const sent = await openChat(page, { planning: true });
  const input = page.locator("textarea[name=answer]");
  await input.fill(note);
  await page.route(submitNote, route => route.abort("failed"), { times: 1 });
  await input.press("Control+Enter");
  const wait = Promise.withResolvers<void>();
  await page.route(snapshot, async route => {
    await wait.promise;
    await route.fulfill({ json: { ...build, status: "planning", jobs: [], source_manifest_id: "fixed",
      planning_context: { clarifications: [{ kind: "supplement", answer: note, run_id: "next-run" }] } } });
  });
  await page.route("**/builds/build-main/activity", route => route.fulfill({ json: {
    build_id: build.id, generated_at: build.created_at, events: [], truncated: false,
    planning: { plans: [], events: [], runs: [{ id: "next-run", state: "leased", purpose: "initial", calls: 1, usage: {} }] },
  } }));
  const recover = page.getByRole("button", { name: "恢复上轮草稿" });
  try {
    await page.getByRole("button", { name: "核对状态" }).click();
    await expect(page.getByRole("button", { name: "补充要求", exact: true })).toBeVisible();
    await expect(recover).toHaveCount(0);
    await page.getByRole("button", { name: "补充要求", exact: true }).click();
    await expect(input).toHaveValue("");
    await expect(recover).toHaveCount(0);
    await input.fill("新一轮的备注");
  } finally { wait.resolve(); }
  await expect(page.locator(".agent-transcript").getByText(note, { exact: true })).toHaveCount(1);
  await expect(input).toHaveValue("新一轮的备注");
  await expect(recover).toHaveCount(0);
  expect(sent).toEqual([]);
});

test("an identical message elsewhere in history never confirms this submission", async ({ page }) => {
  await page.clock.install();
  await openChat(page, { planning: true });
  const input = page.locator("textarea[name=answer]");
  await input.fill(note);
  await page.route(submitNote, route => route.abort("failed"));
  await input.press("Control+Enter");
  const check = page.getByRole("button", { name: "核对状态" });
  const matchingText = { kind: "supplement", answer: note, run_id: "later" };
  const unrelated = { ...matchingText, answer: last };
  for (const record of [unrelated, { ...matchingText, kind: "answer" }, { ...matchingText, run_id: run }]) {
    await page.route(snapshot, route => route.fulfill({ json: { ...build, status: "planning", jobs: [], source_manifest_id: "fixed",
      planning_context: { clarifications: [record, matchingText] } } }), { times: 1 });
    await check.click();
    await expect(check).toHaveAttribute("aria-busy", "false");
    await expect(input).toHaveValue(note);
    await expect(page.locator(".agent-receipt")).toHaveCount(0);
  }
});

test("long edits with a quote keep check and expand controls reachable", async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 480 });
  await openChat(page);
  await page.getByRole("button", { name: "展开对话" }).click();
  await page.locator(".agent-turn").getByText(last).click();
  await page.getByRole("button", { name: "引用", exact: true }).click();
  const input = page.locator("textarea[name=answer]");
  await input.fill(note.repeat(30));
  await page.route(submitAnswer, route => route.fulfill({ body: "invalid json" }));
  await input.press("Control+Enter");
  const check = page.getByRole("button", { name: "核对状态" });
  await expect(check).toBeVisible();
  await page.locator(".notification-close").click();
  const expand = page.getByRole("button", { name: "展开草稿" });
  await expect(expand).toBeInViewport({ ratio: 1 });
  await input.fill(note.repeat(300));
  await expect(input).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByRole("button", { name: "发送并继续" })).toBeDisabled();
  await expect(check).toBeInViewport({ ratio: 1 });
  await expect(expand).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".agent-reply form").last().evaluate(form => form.scrollWidth - form.clientWidth)).resolves.toBe(0);
  await page.screenshot({ path: info.outputPath("agent-long-check.png"), scale: "css" });
  await expand.click();
  await expect(page.getByRole("dialog", { name: "编辑草稿" })).toBeVisible();
});

for (const edited of [false, true]) test(`interrupted answer keeps only later edits after confirmation (edited=${edited})`, async ({ page }) => {
  await openChat(page);
  await page.getByRole("button", { name: "展开对话" }).click();
  const input = page.locator("textarea[name=answer]");
  await page.locator(".agent-turn").getByText(last).click();
  await page.getByRole("button", { name: "引用", exact: true }).click();
  await input.fill(note);
  const writes: string[] = [];
  await page.route(submitAnswer, route => {
    writes.push(route.request().postDataJSON().answer);
    return route.abort("failed");
  });
  await input.press("Control+Enter");
  const check = page.getByRole("button", { name: "核对状态" });
  await expect(check).toBeVisible();
  await expect(page.locator(".agent-quote")).toContainText(last);
  const change = "请再检查一次版本。";
  if (edited) await input.fill(change);
  await page.route(snapshot, route => route.fulfill({ json: { ...build, status: "planning", jobs: [], source_manifest_id: "fixed",
    planning_context: { clarifications: [{ question: { question: "需要签名吗？" }, answer: writes[0] }] } } }));
  await check.click();
  await expect(page.locator(".agent-transcript").getByText(note, { exact: true })).toHaveCount(1);
  await expect(check).toHaveCount(0);
  await expect(page.locator(".notification[data-kind=error]")).toHaveCount(0);
  if (edited) {
    await page.getByRole("button", { name: "补充要求", exact: true }).click();
    await page.getByRole("button", { name: "恢复上轮草稿" }).click();
    await expect(page.locator(".agent-quote")).toContainText(last);
  }
  await expect(input).toHaveValue(edited ? change : "");
  await expect(page.getByRole("button", { name: "恢复上轮草稿" })).toHaveCount(0);
  expect(writes).toEqual(["> 构建 Agent\n> " + last + "\n\n" + note]);
});
