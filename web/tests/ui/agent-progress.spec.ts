/**
 * [INPUT]: 依赖按目标区分的构建快照和本地构建事件流。
 * [OUTPUT]: 验证长目标后缀、步骤、排队原因与退出码的可见范围。核对目标顺序、成功项并排、执行中异常定位、失联证据、单项制品直显、同名文件的目标、长文件名收放、多项清单接续、状态更新时的未读判断、进度跳转后的回读与焦点。
 * [POS]: Agent 只读观察者的浏览器回归。日志由执行页按需读取。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { build, fixtureAPI, project, workspaceURL } from "./fixtures";
import type { Build, ImageExecution, Job } from "../../src/lib/types";

const [mac, linux] = build.jobs!;
const attempt = mac.attempts[0];
const waiting = { ...linux, blocked_reason: "等待 Linux 构建设备空闲" };
const plan = "先打包桌面客户端，再检查安装包签名。";
const image: ImageExecution = { id: "img", job_id: linux.id, operation: "build", status: "succeeded", tags: [],
  spec: { name: "desktop-client", platforms: ["linux/amd64", "linux/arm64"] }, root_digest: "sha256:" + "a".repeat(64),
  destination_repository: "candidate/client", destination_credential: null, parent_id: null, error: null };

async function open(page: Page, snapshot: Build, options: { en?: boolean; long?: boolean } = {}) {
  if (options.en) {
    await page.context().addCookies([{ name: "artifactory-locale", value: "en", url: "http://127.0.0.1" }]);
    await page.addInitScript(() => localStorage.setItem("artifactory-theme", "dark"));
  }
  await page.clock.install();
  const api = await fixtureAPI(page, "viewer");
  const logs: string[] = [];
  await page.route("**/builds/build-main/logs?*", route => {
    logs.push(route.request().url());
    return route.fulfill({ json: { logs: [], next_before: null } });
  });
  await page.route("**/projects/by-slug/desktop-client/builds/128", route => route.fulfill({ json: snapshot }));
  await page.route("**/builds/build-main/events", route => route.fulfill({
    contentType: "text/event-stream", body: `retry: 1000\nevent: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`,
  }));
  await page.route("**/planning/conversations", route => route.fulfill({ json: { conversations: [
    { run_id: "main", generation: 1, started_at: build.created_at, status: "succeeded" },
  ] } }));
  const proposal = { name: "submit_plan", proposal_id: "proposal" };
  const messages = [
    ...Array.from({ length: options.long ? 50 : 1 }, (_, i) => ({
      kind: "message", payload: { role: "assistant", content: options.long ? `正在检查第 ${i + 1} 个模块。` : "已找到 macOS 和 Linux 的构建脚本。" },
    })),
    { kind: "proposal_submitted", payload: { ...proposal, arguments: { plan: { summary: plan } } } },
    { kind: "proposal_result", payload: { ...proposal, result: { accepted: true, plan_revision_id: "plan-v2" } } },
  ];
  await page.route("**/planning/conversations/main/1/messages?*", route => route.fulfill({ json: {
    messages: messages.map((message, i) => ({ ...message, sequence: i + 1, created_at: build.created_at })), next_cursor: null,
  } }));
  await page.goto(workspaceURL(`/projects/${project.slug}/builds/${build.number}`));
  await page.getByRole("tab", { name: "Agent", exact: true }).click();
  await expect(page.locator(".agent-transcript")).toContainText(plan);
  return { logs, writes: api.writes };
}

function failed(): Job {
  return { ...mac, status: "failed", plan_revision_id: "v2", attempts: [
    { ...attempt, status: "failed", plan_revision_id: "v2", steps: [
      { ...attempt.steps[1], status: "failed", exit_code: 23 },
      { ...attempt.steps[1], status: "failed", name: "unrelated", exit_code: 42 },
    ] },
  ] };
}

test("in-chat targets show the live step, blocked reason and direct selection without reading logs", async ({ page }, info) => {
  const { logs, writes } = await open(page, { ...build, jobs: [mac, waiting] });
  const receipt = page.getByRole("button", { name: "计划已确认" });
  await receipt.click();
  await expect(page.getByRole("dialog")).toContainText("plan-v2");
  await page.keyboard.press("Escape");
  await expect(receipt).toBeFocused();
  const toggle = page.getByRole("button", { name: /正在执行构建/ });
  const list = page.getByRole("list", { name: "各目标进度" });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.press("Enter");
  await expect(list).toBeInViewport();
  await expect(toggle).toContainText("已完成 0/2 个目标");
  await expect(list).toContainText("Mac Studio · 第 2/2 步 · verify");
  await expect(list).toContainText(waiting.blocked_reason);
  await page.getByRole("button", { name: "展开对话" }).click();
  await expect(list).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath("agent-targets.png"), scale: "css" });
  const audit = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(audit.violations.map(v => [v.id, v.nodes.map(node => node.target)])).toEqual([]);
  await list.getByRole("button", { name: /linux/ }).press("Escape");
  await expect(toggle).toBeFocused();
  await expect(page.getByRole("button", { name: "收起对话" })).toBeVisible();
  await toggle.click();
  expect(logs).toEqual([]);
  await list.getByRole("button", { name: /linux/ }).click();
  await expect(page.getByRole("tab", { name: "执行", exact: true })).toBeFocused();
  await expect(page.locator(".target-button[aria-pressed=true]")).toContainText("linux");
  await expect(page.locator(".build-execution-error")).toContainText(waiting.blocked_reason);
  expect(writes).toEqual([]);
});

for (const en of [false, true]) test(`a single archived output is visible without opening a list (image=${en})`, async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 480 });
  const file = { ...build.artifacts![0], delivery_filename: "DesktopClient.zip", size: 1023 * 1024 ** 2 };
  const snapshot: Build = { ...build, status: "succeeded", jobs: [{ ...(en ? linux : mac), status: "succeeded" }],
    artifacts: [...(en ? [] : [file]), { ...file, id: "old", delivery_filename: "discard.zip", attempt_status: "failed" }],
    image_executions: [...(en ? [image] : []), { ...image, id: "draft", spec: { ...image.spec, name: "unconfirmed" }, root_digest: null }] };
  const { writes, logs } = await open(page, snapshot, { en });
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const footer = page.locator(".agent-next");
  const action = footer.getByRole("button", { name: en ? "View artifacts" : "查看制品", exact: true });
  await expect(action).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath(en ? "agent-image-only.png" : "agent-file-only.png"), scale: "css" });
  const output = footer.getByRole("list", { name: en ? "Archived artifacts" : "已归档制品" });
  await expect(output).toBeInViewport({ ratio: 1 });
  await expect(output.getByRole("listitem")).toHaveCount(1);
  await expect(output).toContainText(en ? "desktop-client" : "DesktopClient.zip");
  await expect(output).toContainText(en ? "linux/amd64 · linux/arm64" : "1023.0 MiB");
  await expect(action).toHaveAccessibleDescription(en ? /desktop-client.*linux\/amd64.*linux\/arm64/ : /DesktopClient.zip.*1023.0 MiB/);
  await expect(footer).not.toContainText(/unconfirmed|discard|dist\//);
  await expect(footer.getByRole("button")).toHaveCount(1);
  await expect(footer.locator("[aria-expanded]")).toHaveCount(0);
  expect(await footer.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  const report = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(report.violations.map(v => [v.id, v.nodes.map(node => node.target)])).toEqual([]);
  expect({ writes, logs }).toEqual({ writes: [], logs: [] });
});

for (const suffix of ["arm64.dmg", "x86_64.tar.gz"]) test(`a single long filename remains identifiable when it replaces a focused target (${suffix})`, async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 420 });
  const name = "DesktopClient-" + "packaging-release-".repeat(8) + suffix;
  const snapshot: Build = { ...build, jobs: [mac, waiting], artifacts: [] };
  const { writes, logs } = await open(page, snapshot, { long: true });
  await page.getByRole("button", { name: "展开对话" }).click();
  await page.locator(".agent-progress button").press("Enter");
  await page.locator(".agent-target").first().focus();
  snapshot.status = "succeeded";
  snapshot.jobs = snapshot.jobs!.map(job => ({ ...job, status: "succeeded" }));
  snapshot.artifacts = [{ ...build.artifacts![0], delivery_filename: name, size: 1023 * 1024 ** 2 }];
  await page.clock.fastForward(1500);
  const result = page.locator(".agent-next");
  await expect(result.locator(".agent-progress")).toBeFocused();
  const filename = result.getByTitle(name);
  await expect(filename).toHaveText(name);
  await expect(filename).toBeInViewport({ ratio: 1 });
  await expectVisibleText(filename, suffix);
  await expect(result.getByRole("button", { name: "查看制品" })).toHaveAccessibleDescription(name + " · 1023.0 MiB");
  expect(await filename.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: info.outputPath("agent-long-output.png"), scale: "css" });
  const size = result.getByText("1023.0 MiB");
  expect(await size.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  expect(await result.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  expect(await result.evaluate(el => el.clientHeight)).toBeLessThan(112);
  await expect(result.getByRole("button", { name: "查看制品" })).toBeInViewport({ ratio: 1 });
  expect({ writes, logs }).toEqual({ writes: [], logs: [] });
});

for (const en of [false, true]) test(`long archive names expand in place and identical files identify their targets (en=${en})`, async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 600 });
  const prefix = "DesktopClient-2026.12.17-production-signed-release-";
  const files = ["x86_64", "aarch64", "armv7"].map(arch => ({
    ...build.artifacts![0], id: arch, delivery_filename: prefix + arch + ".tar.gz", size: 850 * 1024 ** 2,
  }));
  const copies = ["windows-x64", "windows-arm64"].map(target => ({
    ...build.artifacts![0], id: target, target, delivery_filename: "DesktopClient.zip",
  }));
  const { logs, writes } = await open(page, { ...build, status: "succeeded",
    jobs: [mac, linux].map(job => ({ ...job, status: "succeeded" })),
    artifacts: [...files, ...copies, { ...build.artifacts![0], path: "out/".repeat(20) + "LICENSE" }],
    image_executions: [image] }, { en });
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const toggle = page.locator(".agent-progress button");
  await toggle.press("Enter");
  const panel = page.locator(".agent-breakdown");
  const items = panel.getByRole("listitem");
  await expect(items).toHaveCount(7);
  for (const [i, file] of files.entries()) {
    const row = items.nth(i).getByRole("button", { name: file.delivery_filename + " · 850.0 MiB", exact: true });
    await expect(row).toHaveAttribute("aria-expanded", "false");
    await expectVisibleText(row, file.id + ".tar.gz", "850.0 MiB");
    expect(await row.evaluate(node => node.clientHeight)).toBe(44);
  }
  for (const [i, copy] of copies.entries()) {
    const row = items.nth(3 + i);
    await expect(row).toContainText(copy.target);
    expect(await row.evaluate(node => node.clientHeight)).toBe(44);
    await expect(row.getByRole("button")).toHaveCount(0);
  }
  await expect(items.nth(3)).toBeInViewport({ ratio: 1 });
  const first = items.first().getByRole("button");
  if (info.project.use.hasTouch) await first.tap();
  else await first.press("Enter");
  await expect(first).toHaveAttribute("aria-expanded", "true");
  await expect(first.getByText(files[0].delivery_filename, { exact: true })).toBeVisible();
  expect(await first.evaluate(node => node.clientHeight)).toBeGreaterThan(44);
  expect(await panel.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await first.press("Escape");
  await expect(first).toHaveAttribute("aria-expanded", "false");
  await expect(first).toBeFocused();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await page.setViewportSize({ width: 1200, height: 900 });
  await expect(first).toHaveCount(0);
  await expect(panel).toBeFocused();
  await page.setViewportSize({ width: 320, height: 600 });
  await expect(first).toHaveCount(1);
  const raw = items.nth(5).getByRole("button");
  await panel.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await raw.press("Enter");
  await expect(raw).toHaveAttribute("aria-expanded", "true");
  await expect(raw).toBeInViewport({ ratio: 1, timeout: 1500 });
  await raw.press("Escape");
  await panel.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await expect(items.last()).toBeInViewport({ ratio: 1 });
  const top = await panel.evaluate(node => node.scrollTop);
  expect(top).toBeGreaterThan(0);
  await page.getByRole("button", { name: en ? "View artifacts" : "查看制品" }).click();
  await page.locator(".build-chat-return").click();
  await expect(items.last()).toBeInViewport({ ratio: 1 });
  expect(await panel.evaluate(node => node.scrollTop)).toBeCloseTo(top, 0);
  await panel.press("Escape");
  await expect(toggle).toBeFocused();
  expect({ logs, writes }).toEqual({ logs: [], writes: [] });
});

test("progress follows the live snapshot into archived native and OCI outputs", async ({ page }, info) => {
  const snapshot: Build = { ...build, status: "queued", jobs: [{ ...mac, status: "queued" }, waiting], artifacts: [] };
  const { logs, writes } = await open(page, snapshot);
  await page.getByRole("button", { name: "展开对话" }).click();
  const toggle = page.locator(".agent-progress button");
  await expect(toggle).toContainText(waiting.blocked_reason);
  await toggle.click();
  const list = page.getByRole("list", { name: "各目标进度" });
  await expect(list).not.toContainText("Mac Studio");
  await expect(list).not.toContainText("verify");
  snapshot.status = "running";
  snapshot.jobs = [mac, { ...linux, status: "succeeded" }];
  await page.clock.fastForward(1500);
  await expect(toggle).toContainText("已完成 1/2 个目标");
  await expect(list).toContainText("verify");
  snapshot.image_executions = [image, { ...image, id: "draft", spec: { ...image.spec, name: "unconfirmed" }, root_digest: null }];
  snapshot.artifacts = [{ ...build.artifacts![0], delivery_filename: "DesktopClient.zip", size: 2048 },
    { ...build.artifacts![0], id: "old", path: "discard.zip", attempt_status: "failed" }];
  snapshot.jobs = snapshot.jobs.map(job => ({ ...job, status: "succeeded" }));
  snapshot.status = "succeeded";
  await page.clock.fastForward(1500);
  const outputs = page.getByRole("list", { name: "已归档制品" });
  await expect(toggle).toContainText("已归档 2 项制品");
  await expect(list).toHaveCount(0);
  await expect(outputs.getByRole("listitem")).toHaveCount(2);
  await expect(outputs).toContainText("DesktopClient.zip");
  await expect(outputs).toContainText("2.0 KiB");
  await expect(outputs).toContainText("linux/arm64");
  await expect(outputs).not.toContainText(/unconfirmed|discard/);
  await page.screenshot({ path: info.outputPath("agent-outputs.png"), scale: "css" });
  await page.getByRole("button", { name: "查看制品" }).click();
  const back = page.locator(".build-chat-return");
  await expect(back).toHaveCount(1);
  await expect(page.locator(".build-detail-output .section-title").first()).toContainText("返回对话");
  await back.click();
  await expect(outputs).toBeInViewport();
  expect(logs).toEqual([]);
  expect(writes).toEqual([]);
});

test("narrow failure view reports only current step evidence and ignores a previous revision", async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 600 });
  const stale = { ...failed(), id: "older-job", target: "linux-" + "a".repeat(55), plan_revision_id: "v3" };
  const { logs, writes } = await open(page, { ...build, status: "failed", jobs: [failed(), stale] }, { en: true });
  await page.getByRole("button", { name: "Expand chat" }).click();
  await page.locator(".agent-progress button").click();
  const list = page.getByRole("list", { name: "Target progress" });
  await expect(page.locator(".agent-progress")).toContainText("2/2 failed");
  await expect(list).toContainText("Step 2/2 · verify · Exit code 23");
  await expect(list).not.toContainText("unrelated");
  await expect(list.getByRole("button").last()).not.toContainText("Mac Studio");
  for (const selector of ["html", ".agent-current", ".agent-breakdown"]) {
    expect(await page.locator(selector).evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  }
  await page.screenshot({ path: info.outputPath("agent-targets-failed.png"), scale: "css" });
  expect(logs).toEqual([]);
  expect(writes).toEqual([]);
});

function finishedTargets() {
  return ["windows-x64", "windows-arm64", "android", "ios", "linux-arm64", "linux-riscv64"].map(target => ({
    ...linux, target, id: target, status: "succeeded",
  }));
}

for (const lost of [false, true]) test(`many targets show the current work ahead of finished jobs (${lost ? "lost" : "running"})`, async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 600 });
  const snapshot: Build = { ...build, status: lost ? "failed" : "running",
    jobs: [...finishedTargets(), lost ? { ...waiting, status: "canceled" } : waiting, lost ? { ...mac, status: "lost" } : mac] };
  const { logs, writes } = await open(page, snapshot, { en: lost });
  await page.getByRole("button", { name: lost ? "Expand chat" : "展开对话" }).click();
  const toggle = page.locator(".agent-progress button");
  const suffix = lost ? "-dark" : "";
  await page.screenshot({ path: info.outputPath("agent-many" + suffix + ".png"), scale: "css" });
  await toggle.press("Enter");
  const list = page.getByRole("list", { name: lost ? "Target progress" : "各目标进度" });
  const active = list.getByRole("button", { name: /macos/ });
  await expect(list.getByRole("button")).toHaveCount(8);
  await page.screenshot({ path: info.outputPath("agent-many-open" + suffix + ".png"), scale: "css" });
  await expect(active).toBeInViewport({ ratio: 1 });
  const completed = list.getByRole("button", { name: /windows-/ });
  const boxes = await completed.evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect()));
  expect(boxes[0].top).toBeCloseTo(boxes[1].top, 0);
  expect(boxes[0].right).toBeLessThanOrEqual(boxes[1].left);
  expect(boxes[0].height).toBeGreaterThanOrEqual(44);
  await expect(completed.first()).toHaveAccessibleName(lost ? /Succeeded/ : /成功/);
  await expect(list.getByRole("button").last()).toBeInViewport({ ratio: 1 });
  await expect(page.locator('.agent-turn[data-role="goal"]')).toBeInViewport({ ratio: 1 });
  await expect(list.getByRole("button").first()).toContainText("macos");
  if (lost) {
    await expect(toggle).toContainText("1/8 lost");
    await expect(active).toContainText("Execution lost");
    await expect(active).not.toContainText("verify");
  } else {
    await expect(list.getByRole("button").nth(1)).toContainText(waiting.blocked_reason);
    await expect(active).toContainText("verify");
  }
  await active.press("Escape");
  await expect(toggle).toBeFocused();
  await expect(toggle).toContainText("6/8");
  const ratio = page.locator(".agent-target-line");
  expect(await ratio.evaluate(node => node.getBoundingClientRect().width / node.parentElement!.clientWidth)).toBeCloseTo(0.75, 2);
  const title = toggle.locator(".agent-progress-copy > span").first();
  expect(await title.evaluate(node => node.getBoundingClientRect().height)).toBeLessThan(28);
  await expect(toggle).toHaveAccessibleName(lost ? /6\/8 complete/ : /已完成 6\/8 个目标/);
  await expect(toggle).toContainText("macos");
  await expect(page.getByRole("button", { name: lost ? "View execution" : "查看执行" })).toBeInViewport({ ratio: 1 });
  await toggle.press("Enter");
  await expect(active).toBeInViewport({ ratio: 1 });
  const last = list.getByRole("button").last();
  await expect(last).toContainText("linux-riscv64");
  await last.focus();
  await expect(last).toBeInViewport({ ratio: 1 });
  await last.press("Escape");
  await toggle.press("Enter");
  await expect(active).toBeInViewport({ ratio: 1 });
  for (const selector of ["html", ".agent-current", ".agent-breakdown"]) {
    expect(await page.locator(selector).evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  }
  expect(logs).toEqual([]);
  expect(writes).toEqual([]);
});

// 省略号不会改变 DOM 原文。逐层核对关键文字与裁剪边界。
async function expectVisibleText(detail: Locator, ...parts: string[]) {
  await expect(detail).toBeInViewport({ ratio: 1 });
  for (const part of parts) {
    expect(await detail.evaluate((root, value) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const text = walker.currentNode;
        const start = text.textContent!.indexOf(value);
        if (start === -1) continue;
        const range = document.createRange();
        range.setStart(text, start);
        range.setEnd(text, start + value.length);
        const rect = range.getBoundingClientRect();
        for (let el = text.parentElement; el; el = el.parentElement) {
          if (el !== root && getComputedStyle(el).overflowX === "visible") continue;
          const box = el.getBoundingClientRect();
          if (rect.left < box.left - 1 || rect.right > box.right + 1 ||
            rect.top < box.top - 1 || rect.bottom > box.bottom + 1) return false;
          if (el === root) break;
        }
        return rect.width > 0 && rect.height > 0 && rect.height <= parseFloat(getComputedStyle(root).lineHeight) + 1;
      }
      return false;
    }, part), part).toBe(true);
  }
}

for (const en of [false, true]) test(`long target keeps the current step, exit code and queue reason visible (en=${en})`, async ({ page }, info) => {
  if (info.project.use.hasTouch) await page.setViewportSize({ width: 320, height: 600 });
  const target = "desktop-client-production-release-macos-x86_64";
  const name = "Verify application codesign and notarization for distribution";
  function longJob(job: Job) {
    const rename = <T extends { name: string }>(step: T) => step.name === "verify" ? { ...step, name } : step;
    return { ...job, target, target_config: { ...job.target_config, steps: job.target_config.steps.map(rename) },
      attempts: job.attempts.map(run => ({ ...run, steps: run.steps.map(rename) })) };
  }
  const snapshot: Build = { ...build, jobs: [longJob(mac), { ...linux, status: "running" }] };
  const { logs, writes } = await open(page, snapshot, { en, long: true });
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const history = page.locator(".agent-stream");
  await history.locator(".agent-updates summary").press("Enter");
  await history.press("Home");
  await expect.poll(() => history.evaluate(node => node.scrollTop)).toBe(0);
  const toggle = page.locator(".agent-progress button");
  await expect(toggle).toHaveAccessibleName(/desktop-client-production-release-macos-x86_64.*Verify application/);
  await expect(toggle.getByTitle(name)).toBeVisible();
  const detail = toggle.locator(".agent-progress-detail");
  await expectVisibleText(detail, "macos-x86_64", "Verify");
  const exit = en ? "Exit code 23" : "退出码 23";
  snapshot.jobs![0] = longJob(failed());
  await page.clock.fastForward(1500);
  await expect(toggle).toContainText(exit);
  await expect(toggle).not.toContainText(/unrelated|42/);
  await expectVisibleText(detail, "macos-x86_64", "Verify", exit);
  await expect(history).toBeFocused();
  expect(await history.evaluate(node => node.scrollTop)).toBe(0);
  await toggle.press("Enter");
  const first = page.locator(".agent-target").first();
  await expect(first).toContainText(target);
  await expect(first).toContainText(name + " · " + exit);
  await first.press("Escape");
  const reason = en ? "Waiting for an available macOS builder" : "等待 macOS 构建设备空闲";
  snapshot.jobs = [{ ...waiting, target, blocked_reason: reason }];
  await page.clock.fastForward(1500);
  await expect(toggle).toHaveAccessibleName(en ? /Waiting for execution resources.*Waiting for an available/ : /等待可用的执行资源.*等待 macOS/);
  await expect(toggle).not.toContainText(exit);
  await expectVisibleText(detail, "macos-x86_64", en ? "Waiting for" : "等待 macOS");
  await expect(toggle).toBeFocused();
  expect(await page.locator(".agent-next").evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  expect({ logs, writes }).toEqual({ logs: [], writes: [] });
});

for (const lost of [false, true]) test(`live progress leads to the affected target while another keeps running (lost=${lost})`, async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 600 });
  const other = { ...linux, status: "running" };
  const snapshot: Build = { ...build, jobs: [other, mac, ...finishedTargets()] };
  const { logs, writes } = await open(page, snapshot, { en: lost });
  await page.getByRole("button", { name: lost ? "Expand chat" : "展开对话" }).click();
  const toggle = page.locator(".agent-progress button");
  await expect(toggle).toContainText("linux");
  snapshot.jobs![1] = lost ? { ...mac, status: "lost" } : failed();
  await page.clock.fastForward(1500);
  await expect(toggle).toContainText("macos");
  await expect(toggle).toContainText(lost ? "Execution lost" : "失败");
  await page.screenshot({ path: info.outputPath(lost ? "agent-live-lost.png" : "agent-live-failure.png"), scale: "css" });
  const title = toggle.locator(".agent-progress-copy > span").first();
  expect(await title.evaluate(node => node.getBoundingClientRect().height)).toBeLessThan(28);
  await expect(toggle).not.toContainText(lost ? /verify|Exit code/ : /unrelated|42/);
  if (!lost) {
    await expect(toggle).toHaveAccessibleName(info.project.name === "mobile" ? /构建中/ : /正在执行构建/);
    await expect(toggle).toContainText("verify · 退出码 23");
    await expectVisibleText(toggle.locator(".agent-progress-detail"), "verify", "退出码 23");
  }
  await expect(toggle).toHaveAccessibleName(/6\/8/);
  expect(logs).toEqual([]);
  await page.getByRole("button", { name: lost ? "View execution" : "查看执行" }).click();
  await expect(page.locator(".target-button[aria-pressed=true]")).toContainText("macos");
  expect(writes).toEqual([]);
});

for (const en of [false, true]) test(`return from execution keeps the selected target and chat reading position (en=${en})`, async ({ page }, info) => {
  const mobile = info.project.name === "mobile";
  if (mobile) await page.setViewportSize({ width: 320, height: 600 });
  const stopped = failed();
  stopped.attempts[0].steps[0].finished_at = "2026-11-10T08:31:17Z";
  const snapshot: Build = { ...build, jobs: [...finishedTargets(), waiting, stopped, { ...mac, id: "another", target: "ios-arm64" }] };
  const { writes } = await open(page, snapshot, { long: true, en });
  const shot = (name: string) => page.screenshot({ path: info.outputPath("agent-visit-" + name + (en ? "-dark" : "") + ".png"), scale: "css" });
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const stream = page.locator(".agent-stream");
  await stream.locator(".agent-updates summary").press("Enter");
  await page.locator(".agent-progress button").press("Enter");
  const origin = page.locator(".agent-target").filter({ hasText: "macos" });
  await stream.press("Home");
  await stream.evaluate(el => { el.scrollTop = 480; });
  await expect(page.locator(".agent-return")).toBeInViewport();
  const before = await stream.evaluate(el => el.scrollTop);
  expect(before).toBeGreaterThan(100);
  await shot("origin");
  if (mobile) await origin.tap();
  else await origin.press("Enter");
  await expect(page.getByRole("tab", { name: en ? "Execution" : "执行", exact: true })).toBeFocused();
  await shot("execution");
  const selected = page.locator(".target-button[aria-pressed=true]");
  await expect(selected).toContainText("macos");
  await expect(selected).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".build-execution-step").filter({ hasText: "verify" })).toBeInViewport({ ratio: 1 });
  const audit = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(audit.violations.map(v => [v.id, v.nodes.map(node => node.target)])).toEqual([]);
  const back = page.getByRole("button", { name: en ? "Back to chat" : "返回对话", exact: true });
  await expect(back).toBeInViewport({ ratio: 1 });
  if (mobile) await back.tap();
  else await back.press("Enter");
  await expect(page.getByRole("button", { name: en ? "Collapse chat" : "收起对话" })).toBeVisible();
  await expect(origin).toBeFocused();
  await expect(origin).toBeInViewport({ ratio: 1 });
  await expect(stream.locator(".agent-updates")).toHaveAttribute("open", "");
  expect(await stream.evaluate(el => el.scrollTop)).toBeCloseTo(before, 0);
  await shot("returned");
  const title = page.locator(".agent-progress-copy > span").first();
  expect(await title.evaluate(el => el.getBoundingClientRect().height)).toBeLessThan(28);
  const exit = origin.getByText(en ? "Exit code 23" : "退出码 23", { exact: true });
  expect(await exit.evaluate(el => el.getClientRects().length)).toBe(1);
  await origin.press("Escape");
  await expect(page.locator(".agent-progress button")).toBeFocused();
  expect(writes).toEqual([]);
});

for (const en of [false, true]) for (const [destination, action, title] of [
  ["process", en ? "View progress" : "查看过程", en ? "Process" : "过程"],
  ["plan", en ? "View current plan" : "查看当前计划", en ? "Plan" : "计划"],
  ["artifacts", en ? "View artifacts" : "查看制品", en ? "Artifacts" : "制品"],
]) test(`return from ${destination} resumes the same chat passage (en=${en})`, async ({ page }, info) => {
  const mobile = info.project.name === "mobile";
  if (mobile) await page.setViewportSize({ width: 320, height: 600 });
  const snapshot: Build = destination === "artifacts"
    ? { ...build, status: "succeeded", jobs: [{ ...(en ? linux : mac), status: "succeeded" }],
      artifacts: en ? [] : [{ ...build.artifacts![0], size: 1023 * 1024 ** 2 }], image_executions: en ? [image] : [] }
    : { ...build, status: "queued", jobs: [], artifacts: [], current_plan_id: destination === "plan" ? "plan-v2" : null };
  const { writes, logs } = await open(page, snapshot, { en, long: true });
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const stream = page.locator(".agent-stream");
  await stream.locator(".agent-updates summary").press("Enter");
  if (destination === "artifacts") await expect(page.locator(".agent-outputs")).toBeInViewport();
  await stream.press("Home");
  await stream.evaluate(el => { el.scrollTop = 480; });
  await expect(page.locator(".agent-return")).toBeInViewport();
  const before = await stream.evaluate(el => el.scrollTop);
  expect(before).toBeGreaterThan(100);
  const origin = page.getByRole("button", { name: action, exact: true });
  const shot = (state: string) => page.screenshot({ path: info.outputPath("agent-" + state + "-" + destination + (en ? "-dark" : "") + ".png"), scale: "css" });
  if (mobile) await shot("leave");
  if (mobile) await origin.tap();
  else await origin.press("Enter");
  const tab = page.getByRole("tab", { name: title, exact: true });
  await expect(tab).toBeFocused();
  await shot("visit");
  const back = page.getByRole("button", { name: en ? "Back to chat" : "返回对话", exact: true });
  await expect(back).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".build-chat-return")).toHaveCount(1);
  await expect(page.locator(".build-process-summary:visible > button")).toHaveCount(destination === "process" ? 1 : 0);
  if (destination === "artifacts" && !en) {
    const size = page.getByRole("cell", { name: "1023.0 MiB" });
    await expect(size).toBeInViewport({ ratio: 1 });
    expect(await size.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  }
  if (destination === "plan") {
    await expect(page.locator(".build-plan-sync")).toBeVisible();
    await expect(page.locator(".build-plan-empty")).toHaveCount(0);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  if (mobile) await back.tap();
  else await back.press("Enter");
  await expect(origin).toBeFocused();
  await expect(origin).toBeInViewport({ ratio: 1 });
  await expect(stream.locator(".agent-updates")).toHaveAttribute("open", "");
  await expect(stream).toHaveAttribute("role", "region");
  expect(await stream.evaluate(el => el.scrollTop)).toBeCloseTo(before, 0);
  if (destination === "artifacts") await expect(page.locator(".agent-outputs")).toBeInViewport();
  if (mobile) await shot("resume");
  await page.getByRole("button", { name: en ? "Collapse chat" : "收起对话" }).click();
  await tab.click();
  await expect(page.locator(".build-chat-return")).toHaveCount(0);
  if (destination === "process") await expect(page.getByRole("button", { name: en ? "Agent chat" : "Agent 对话" })).toBeVisible();
  expect({ writes, logs }).toEqual({ writes: [], logs: [] });
});

for (const changeJob of [true, false]) test(`return to chat focuses the summary when the progress action changed (job=${changeJob})`, async ({ page }) => {
  const snapshot: Build = { ...build, status: "queued", jobs: changeJob ? [waiting] : [], current_plan_id: "plan-v2" };
  await open(page, snapshot);
  await page.getByRole("button", { name: changeJob ? "查看执行" : "查看当前计划" }).press("Enter");
  const back = page.getByRole("button", { name: "返回对话" });
  await expect(back).toBeVisible();
  snapshot.jobs = [mac];
  snapshot.status = "running";
  await page.clock.fastForward(1500);
  await expect(page.locator(".agent-next")).toContainText("macos");
  await back.click();
  await expect(page.locator(".agent-progress button")).toBeFocused();
  await expect(page.locator(".agent-progress button")).toBeInViewport();
});

test("return to chat follows new outputs if the inspected target has finished", async ({ page }) => {
  const snapshot: Build = { ...build, jobs: [mac, waiting] };
  const { writes } = await open(page, snapshot, { long: true });
  await page.getByRole("button", { name: "展开对话" }).click();
  const toggle = page.locator(".agent-progress button");
  await toggle.press("Enter");
  await page.locator(".agent-target").first().click();
  const back = page.getByRole("button", { name: "返回对话" });
  await expect(back).toBeVisible();
  snapshot.jobs = snapshot.jobs!.map(job => ({ ...job, status: "succeeded" }));
  snapshot.status = "succeeded";
  await page.clock.fastForward(1500);
  await expect(page.locator(".target-button[aria-pressed=true]")).toContainText("成功");
  await back.press("Enter");
  const result = page.locator(".agent-progress");
  await expect(result).toContainText("构建已完成");
  await expect(result).toBeFocused();
  await expect(toggle).toHaveCount(0);
  await expect(page.getByRole("list", { name: "已归档制品" })).toBeInViewport();
  await expect(page.getByRole("button", { name: "收起对话" })).toBeVisible();
  await page.getByRole("button", { name: "查看制品" }).press("Enter");
  await expect(page.getByRole("tab", { name: "制品", exact: true })).toBeFocused();
  expect(writes).toEqual([]);
});

test("an inline execution visit returns to the action and a manual tab change clears it", async ({ page }) => {
  await open(page, { ...build, jobs: [mac, waiting] }, { long: true });
  const see = page.getByRole("button", { name: "查看执行", exact: true });
  const back = page.getByRole("button", { name: "返回对话" });
  const tab = page.getByRole("tab", { name: "执行", exact: true });
  await tab.click();
  await expect(back).toHaveCount(0);
  await page.getByRole("tab", { name: "Agent", exact: true }).click();
  await see.click();
  await back.click();
  await expect(see).toBeFocused();
  await expect(see).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("button", { name: "展开对话" })).toBeVisible();
  await see.click();
  await page.getByRole("tab", { name: "Agent", exact: true }).click();
  await tab.click();
  await expect(back).toHaveCount(0);
});

test("compact targets preserve names, keyboard order and direct navigation on retry", async ({ page, browserName }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 480 });
  const name = "windows-desktop-" + "x".repeat(44);
  const [first, second] = finishedTargets();
  const snapshot: Build = { ...build, jobs: [mac, { ...first, target: name }, second] };
  const { logs, writes } = await open(page, snapshot);
  await page.getByRole("button", { name: "展开对话" }).click();
  const toggle = page.locator(".agent-progress button");
  await toggle.click();
  await expect(toggle).toBeFocused();
  const list = page.getByRole("list", { name: "各目标进度" });
  const target = list.getByRole("button", { name: new RegExp(name) });
  const next = list.getByRole("button", { name: /windows-arm64/ });
  await expect(target).toHaveAccessibleName(/成功/);
  const audit = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(audit.violations.map(v => v.id)).toEqual([]);
  expect(await list.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await target.focus();
  await page.keyboard.press(browserName === "webkit" ? "Alt+Tab" : "Tab");
  await expect(next).toBeFocused();
  snapshot.jobs![1] = { ...snapshot.jobs![1], status: "queued", blocked_reason: "等待设备" };
  await page.clock.fastForward(1500);
  await expect(target).toContainText("等待设备");
  await expect(target).not.toHaveAccessibleName(/成功/);
  await expect(next).toBeFocused();
  expect(await target.evaluate(node => node.clientWidth)).toBe(await list.evaluate(node => node.clientWidth));
  expect(logs).toEqual([]);
  if (info.project.name === "mobile") await next.tap();
  else await next.press("Enter");
  await expect(page.locator(".target-button[aria-pressed=true]")).toContainText(second.target);
  expect(writes).toEqual([]);
});

test("reading a target keeps focus as jobs change and hands it to the output summary on completion", async ({ page, browserName }) => {
  const snapshot: Build = { ...build, jobs: [...finishedTargets(), waiting, mac], artifacts: [] };
  await open(page, snapshot);
  await page.getByRole("button", { name: "展开对话" }).click();
  const toggle = page.locator(".agent-progress button");
  await toggle.press("Enter");
  const list = page.getByRole("list", { name: "各目标进度" });
  const active = list.getByRole("button", { name: /macos/ });
  await active.focus();
  const y = await active.evaluate(node => node.getBoundingClientRect().top);
  snapshot.jobs = [...finishedTargets(), { ...waiting, status: "running" }, { ...mac, status: "succeeded" }];
  await page.clock.fastForward(1500);
  await expect(active).toContainText("成功");
  await expect(active).toBeFocused();
  expect(await active.evaluate(node => node.getBoundingClientRect().top)).toBeCloseTo(y, 0);
  await list.getByRole("button").last().focus();
  snapshot.jobs = snapshot.jobs.map(job => ({ ...job, status: "succeeded" }));
  snapshot.status = "succeeded";
  snapshot.artifacts = Array.from({ length: 10 }, (_, i) => ({ ...build.artifacts![0], id: "file" + i, delivery_filename: "build-" + i + ".zip" }));
  await page.clock.fastForward(1500);
  await expect(list).toHaveCount(0);
  await expect(toggle).toBeFocused();
  const outputs = page.getByRole("list", { name: "已归档制品" });
  await expect(outputs.getByText("build-0.zip", { exact: true })).toBeInViewport({ ratio: 1 });
  const tab = browserName === "webkit" ? "Alt+Tab" : "Tab";
  await page.keyboard.press(tab);
  await expect(page.getByRole("button", { name: "查看制品" })).toBeFocused();
  await page.keyboard.press(tab);
  const scroller = page.locator(".agent-breakdown");
  await expect(scroller).toBeFocused();
  await page.keyboard.press("End");
  await expect(outputs.getByText("build-9.zip", { exact: true })).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("button", { name: "收起对话" })).toBeVisible();
});

for (const reading of [true, false]) test(`a closing progress panel preserves the current focus area (reading=${reading})`, async ({ page }) => {
  const snapshot: Build = { ...build, jobs: [mac, waiting], artifacts: [] };
  await open(page, snapshot);
  await page.getByRole("button", { name: "展开对话" }).click();
  const history = page.getByRole("region", { name: "对话历史" });
  const progress = page.locator(".agent-progress");
  await progress.getByRole("button").press("Enter");
  if (reading) await history.focus();
  snapshot.status = "succeeded";
  snapshot.jobs = snapshot.jobs!.map(job => ({ ...job, status: "succeeded" }));
  await page.clock.fastForward(1500);
  await expect(progress).toContainText("尚无已验证制品");
  await expect(progress.getByRole("button")).toHaveCount(0);
  await expect(reading ? history : progress).toBeFocused();
});

for (const grouped of [true, false]) test(`opening target details while reading keeps the visible history and focus stable (grouped=${grouped})`, async ({ page }) => {
  const snapshot = { ...build, jobs: [mac, waiting] };
  await open(page, snapshot, { long: true });
  await page.getByRole("button", { name: "展开对话" }).click();
  const history = page.getByRole("region", { name: "对话历史" });
  const summary = history.locator(".agent-updates summary");
  await expect(summary).toContainText("48");
  if (!grouped) await summary.press("Enter");
  await history.press("Home");
  await expect.poll(() => history.evaluate(node => node.scrollTop)).toBe(0);
  const first = history.getByRole("list", { name: "Agent 对话" }).getByText("正在检查第 1 个模块。", { exact: true });
  await expect(first).toBeInViewport();
  const y = await first.evaluate(node => node.getBoundingClientRect().top);
  const toggle = page.locator(".agent-progress button");
  await toggle.click();
  await expect(toggle).toBeFocused();
  await expect(page.getByRole("list", { name: "各目标进度" })).toBeVisible();
  await expect(first).toBeInViewport();
  expect(await history.evaluate(node => node.scrollTop)).toBe(0);
  expect(await first.evaluate(node => node.getBoundingClientRect().top)).toBeCloseTo(y, 0);
  await toggle.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(await first.evaluate(node => node.getBoundingClientRect().top)).toBeCloseTo(y, 0);
});

test("a build status change alone does not announce an unread reply", async ({ page }) => {
  const snapshot: Build = { ...build, jobs: [mac, waiting], artifacts: [] };
  const { writes } = await open(page, snapshot, { long: true });
  await page.getByRole("button", { name: "展开对话" }).click();
  const history = page.getByRole("region", { name: "对话历史" });
  await history.locator(".agent-updates summary").press("Enter");
  await history.press("Home");
  const bottom = page.getByRole("button", { name: "回到底部" });
  await expect(bottom).toBeVisible();
  snapshot.status = "succeeded";
  snapshot.jobs = finishedTargets();
  snapshot.artifacts = [{ ...build.artifacts![0], delivery_filename: "DesktopClient.dmg" }];
  await page.clock.fastForward(1500);
  await expect(page.locator(".agent-next").getByTitle("DesktopClient.dmg")).toBeVisible();
  await expect(bottom).toBeVisible();
  await expect(page.getByRole("button", { name: "新消息" })).toHaveCount(0);
  expect(await history.evaluate(el => el.scrollTop)).toBe(0);
  expect(writes).toEqual([]);
});
