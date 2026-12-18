/**
 * [INPUT]: 依赖对话夹具、构建、版本计划、SSE 与澄清接口夹具。
 * [OUTPUT]: 验证手机构建路径、Agent 首屏与吸顶位置、版本与源码同行、返回问题的键盘入口和跟随末尾时的顶栏避让、Agent 摘要默认显示与独立收放、长引用、计划身份与当前标记、对话与计划往返、执行归属、草稿和标签生命周期。
 * [POS]: 构建详情工作台的响应式、双语和主题回归。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import type { Build } from "../../src/lib/types";
import { themeStorage } from "../../src/lib/preferences";
import { build, fixtureAPI, project, release, workspaceURL } from "./fixtures";
import { openChat } from "./agent-chat-fixture";
import { chooseOption } from "./select-helpers";

const native = {
  os: "darwin" as const, arch: "arm64" as const, application_platform: "macos" as const,
  artifacts: ["dist/DesktopClient.zip"], capabilities: ["xcode", "codesign"],
  signing_profiles: ["apple-internal"], timeout_seconds: 1800,
  steps: [
    { name: "Compile application", phase: "build", shell: "bash", timeout_seconds: 600, run: "if [ -d src ]; then\n  make build\nfi\n" },
    { name: "Verify package", phase: "verify", shell: "bash", timeout_seconds: 120, run: "test -s dist/DesktopClient.zip" },
  ],
};
const container = {
  os: "linux" as const, arch: "amd64" as const, application_platform: null, executor: "buildkit" as const,
  steps: [], artifacts: [], timeout_seconds: 1200,
  image: {
    name: "desktop-service", context: "services/api", dockerfile: "docker/production.Dockerfile",
    platforms: ["linux/amd64" as const, "linux/arm64" as const], pool: "release-builders", allow_emulation: false,
    build_args: { CHANNEL: "stable" }, secrets: { package_token: "secret-reference-only" },
    pull_credentials: ["registry-reference"], tags: ["candidate"],
  },
};
const summary = "Build the pinned desktop application.\nKeep the native installer signed.\nVerify the collected package.\nBuild the service image from its Dockerfile.\nThis additional explanation belongs in the expanded summary.";
function plan(revision: number, targets: Record<string, typeof native | typeof container> = { macos: native }) {
  return {
    id: `plan-v${revision}`, revision, sha256: String(revision).repeat(64), created_at: build.created_at,
    contents: {
      summary: revision === 2 ? summary : `Plan revision ${revision} implementation`,
      evidence: [{ path: "src/main.c", reason: "Native application entry point" }],
      scripts: [{ name: "verify.sh", content: "test -s dist/DesktopClient.zip" }],
      recipe: { version: 1, targets },
    },
  };
}
const revision = (page: Page) => page.getByRole("combobox", { name: /^(计划版本|Plan revision)$/, exact: true });
const planPanel = (page: Page) => page.locator("section.build-plan");
const scheme = (page: Page) => page.getByRole("region", { name: /^(构建方案|Build scheme)$/, exact: true });
const targetPanel = (page: Page, key: string) => scheme(page).locator(`.build-plan-targets > section[data-target="${key}"]`);
const steps = (page: Page, key = "macos") => targetPanel(page, key).locator("ol.build-plan-steps > li > details");
const tab = (page: Page, key: "plan" | "execution" | "output") => page.getByRole("tab", {
  name: key === "plan" ? /^(计划|Plan)$/ : key === "execution" ? /^(执行|Execution)$/ : /^(制品|Artifacts)$/,
  exact: true,
});

async function selectTarget(page: Page, key: string) {
  const trigger = page.getByRole("combobox", { name: /^(构建目标|Build target)$/, exact: true });
  if (await trigger.isVisible()) await chooseOption(trigger, key);
  else await scheme(page).getByRole("navigation", { name: /^(构建目标|Build target)$/ }).getByRole("button").filter({ has: page.locator(".build-plan-nav-name").getByText(key, { exact: true }) }).click();
  await expect(targetPanel(page, key)).toBeVisible();
}

async function audit(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(result.violations.map(violation => ({ id: violation.id, nodes: violation.nodes.map(node => node.target) }))).toEqual([]);
}

async function setup(page: Page, options: { status?: string; current?: number; plans?: ReturnType<typeof plan>[]; locale?: string; theme?: string; jobs?: Build["jobs"] } = {}) {
  const events = await fixtureAPI(page);
  await page.context().addCookies([{ name: "artifactory-locale", value: options.locale || "zh-CN", url: "http://127.0.0.1" }]);
  await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), { key: themeStorage, value: options.theme || "light" });
  let plans = options.plans || [plan(1), plan(2)];
  const initialPlan = plans.find(entry => entry.revision === (options.current || 2)) || plans[0];
  const requirements: Build["target_requirements"] = Object.entries(initialPlan.contents.recipe.targets).map(([key, target]) => "image" in target
    ? { kind: "image", key, platforms: target.image.platforms }
    : { kind: "native", key, os: target.os, arch: target.arch, application_platform: target.application_platform, artifact_key: "app", format_suffix: ".zip" });
  let snapshot: Build = {
    ...build, status: options.status || "planning", current_plan_id: `plan-v${options.current || 2}`,
    revision_count: options.current || 2, source_manifest_id: "manifest-fixed",
    jobs: options.jobs || [], artifacts: [], target_requirements: requirements, selected_targets: requirements.map(target => target.key),
  };
  let planReads = 0;
  let streamReads = 0;
  await page.route(`**/api/v1/projects/by-slug/${project.slug}/builds/${build.number}`, route => route.fulfill({ json: snapshot }));
  await page.route(`**/api/v1/builds/${build.id}/events`, route => {
    streamReads++;
    return route.fulfill({ contentType: "text/event-stream", body: `retry: 1000\nevent: snapshot\ndata: ${JSON.stringify(snapshot)}\n\nevent: log\ndata: ${JSON.stringify({ id: 1, attempt_id: "attempt-main", step: "compile", text: "retained native output\n" })}\n\n` });
  });
  await page.route(`**/api/v1/builds/${build.id}/plans`, route => {
    planReads++;
    return route.fulfill({ json: { plans, runs: [], events: [] } });
  });
  return {
    events,
    get planReads() { return planReads; },
    get streamReads() { return streamReads; },
    updateBuild(value: Partial<Build>) { snapshot = { ...snapshot, ...value }; },
    updatePlans(value: typeof plans) { plans = value; },
    async open() {
      await page.goto(workspaceURL(`/projects/${project.slug}/releases/${release.id}/builds/${build.number}`));
      await expect(page.getByRole("heading", { level: 1, name: /^(构建|Build) #128$/, exact: true })).toBeVisible();
      await expect(page.getByRole("tab", {name:/^(过程|Process)$/,exact:true})).toHaveAttribute("aria-selected","true");
      await tab(page,["resolving","planning","replanning","needs_input"].includes(snapshot.status)
        || (["failed","canceled"].includes(snapshot.status) && !snapshot.jobs?.length) ? "plan" : "execution").click();
    },
    async poll() {
      const before = planReads;
      await page.clock.fastForward(3100);
      await expect.poll(() => planReads).toBeGreaterThan(before);
    },
  };
}

test("requested native and OCI targets open in their own build detail tab", async ({ page }) => {
  await setup(page, { plans: [plan(2, { macos: native, container })] });
  await page.goto(workspaceURL(`/projects/${project.slug}/releases/${release.id}/builds/${build.number}`));

  const process = page.getByRole("tab", { name: "过程", exact: true });
  const targets = page.getByRole("tab", { name: "目标", exact: true });
  await expect(process).toHaveAttribute("aria-selected", "true");
  await expect(page.getByText("目标合同", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("cell", { name: "OCI 镜像", exact: true })).toHaveCount(0);

  await targets.click();
  const list = page.getByRole("tabpanel", { name: "目标", exact: true }).getByRole("list", { name: "构建目标" });
  const nativeTarget = list.getByRole("listitem").filter({ has: page.getByRole("heading", { name: "macos", exact: true }) });
  await expect(nativeTarget).toContainText("原生制品");
  await expect(nativeTarget).toContainText("darwin/arm64");
  await expect(nativeTarget).toContainText("app · .zip");
  const imageTarget = list.getByRole("listitem").filter({ has: page.getByRole("heading", { name: "container", exact: true }) });
  await expect(imageTarget).toContainText("OCI 镜像");
  await expect(imageTarget).toContainText("linux/amd64 · linux/arm64");
  await expect(imageTarget).toContainText(build.release_version);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);

  await process.click();
  await expect(list).toHaveCount(0);
});

test("build metadata keeps icons and values aligned at every viewport", async ({ page }, info) => {
  const state = await setup(page, { plans: [plan(2, { macos: native, container })] });
  const projectName = "Desktop Client Build and Delivery ".repeat(8).trim();
  const sourceRef = `refs/heads/${"long-release-branch-".repeat(10)}candidate`;
  state.updateBuild({ project_name: projectName, requested_ref: sourceRef });
  await page.goto(workspaceURL(`/projects/${project.slug}/releases/${release.id}/builds/${build.number}`));

  const metadata = page.locator("dl.build-detail-meta");
  if (info.project.name === "mobile") {
    const details = page.getByRole("button", { name: /构建信息/ });
    await expect(details).toContainText(sourceRef);
    await expect(metadata).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await details.click();
  }
  await expect(metadata).toBeVisible();
  const fields = metadata.locator(":scope > div");
  await expect(fields.locator("dt")).toHaveText(["项目", "源码引用", "提交", "耗时", "目标", "创建时间"]);
  const icons = fields.locator('dt > svg[aria-hidden="true"]');
  await expect(icons).toHaveCount(6);
  expect(new Set(await icons.evaluateAll(elements =>
    elements.map(element => element.getAttribute("class")),
  )).size).toBe(6);

  const values = fields.locator("dd > .record-line");
  await expect(values).toHaveCount(6);
  await expect(values.nth(0)).toHaveText(projectName);
  await expect(values.nth(1)).toHaveText(sourceRef);
  for (const index of [0, 1]) {
    const line = await values.nth(index).evaluate(element => ({
      whiteSpace: getComputedStyle(element).whiteSpace,
      textOverflow: getComputedStyle(element).textOverflow,
      clipped: element.scrollWidth > element.clientWidth,
    }));
    expect(line).toEqual({ whiteSpace: "nowrap", textOverflow: "ellipsis", clipped: true });
  }

  const columns = info.project.name === "desktop" ? 6 : info.project.name === "tablet" ? 3 : 2;
  const positions = await fields.evaluateAll(elements => elements.map(element => {
    const label = element.querySelector("dt")!.getBoundingClientRect();
    const value = element.querySelector("dd")!.getBoundingClientRect();
    const icon = element.querySelector("svg")!.getBoundingClientRect();
    return { x: label.x, labelY: label.y, valueY: value.y, iconHeight: icon.height, iconWidth: icon.width };
  }));
  const first = positions[0];
  for (const [index, position] of positions.entries()) {
    const firstInRow = positions[index - index % columns];
    expect(position.labelY).toBeCloseTo(firstInRow.labelY, 0);
    expect(position.valueY).toBeCloseTo(firstInRow.valueY, 0);
    expect(position.x).toBeCloseTo(positions[index % columns].x, 0);
    expect(position.iconHeight).toBeCloseTo(first.iconHeight, 0);
    expect(position.iconWidth).toBeCloseTo(first.iconWidth, 0);
    if (index >= columns && index % columns === 0) {
      expect(position.labelY).toBeGreaterThan(positions[index - columns].labelY);
    }
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);

  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
    writeText: async (value: string) => { document.documentElement.dataset.copiedCommit = value; },
  } }));
  await fields.nth(2).getByRole("button", { name: "复制", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-copied-commit", build.commit_sha!);
});

test("current_plan_id selects the accepted plan regardless of response order and expands only its first command", async ({ page }) => {
  const state = await setup(page, { plans: [plan(2), plan(1)] });
  await state.open();
  await expect(tab(page, "plan")).toHaveAttribute("aria-selected", "true");
  await expect(revision(page)).toHaveAttribute("data-value", "plan-v2");
  await expect(planPanel(page)).toContainText("Build the pinned desktop application.");
  await expect(planPanel(page)).not.toContainText("Plan revision 1 implementation");
  await expect(steps(page).first()).toHaveAttribute("open", "");
  await expect(steps(page).nth(1)).not.toHaveAttribute("open", "");
  await expect(steps(page).first().locator("pre")).toHaveText(native.steps[0].run);
  await expect(steps(page).nth(1).locator("pre")).toBeHidden();
  expect(await steps(page).first().locator("pre").evaluate(element => getComputedStyle(element).whiteSpace)).toMatch(/^pre/);
  const summaryText = planPanel(page).locator(".build-plan-summary-text");
  await expect(summaryText).toHaveAttribute("data-expanded", "false");
  await expect(summaryText).toHaveAttribute("data-overflow", "true");
  expect(await summaryText.locator("p").evaluate(element => getComputedStyle(element).whiteSpace)).toBe("pre-line");
  await page.getByRole("button", { name: "展开完整摘要", exact: true }).click();
  await expect(summaryText).toHaveAttribute("data-expanded", "true");
  await page.getByRole("button", { name: "收起摘要", exact: true }).click();
  await expect(summaryText).toHaveAttribute("data-expanded", "false");
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
    writeText: async (value: string) => { document.documentElement.dataset.copiedCommand = value; },
  } }));
  await steps(page).first().getByRole("button", { name: "复制", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-copied-command", native.steps[0].run);
  expect(state.events.writes).toEqual([]);
});

test("plan summary renders Markdown and expands to reveal code and links", async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 760 });
  const current = plan(2);
  current.contents.summary = [
    "### 构建策略",
    "",
    "使用 **固定源码**，在 `CARGO_TARGET_DIR` 中构建。",
    "",
    "1. 编译命令行程序。",
    "2. 检查并归档制品。",
    "",
    "```sh",
    "cargo build --locked --release",
    "  cargo test --locked",
    "```",
    "",
    "[构建指南](https://example.com/build)",
    "",
    "![示例制品](https://example.com/artifact.png)",
    "",
    "<img src='https://example.com/raw.png' alt='raw image'>",
  ].join("\n");
  const state = await setup(page, { plans: [current, plan(1)], theme: info.project.name === "tablet" ? "dark" : "light" });
  await state.open();
  const summaryPanel = page.getByRole("region", { name: "计划摘要", exact: true });
  const expand = summaryPanel.getByRole("button", { name: "展开完整摘要", exact: true });
  await expect(expand).toHaveAttribute("aria-expanded", "false");
  await expect(summaryPanel.getByRole("heading", { name: "构建策略", exact: true })).toBeVisible();
  await expect(summaryPanel.locator("strong")).toHaveText("固定源码");
  const code = summaryPanel.locator("p code").filter({ hasText: "CARGO_TARGET_DIR" });
  await expect(code).toBeVisible();
  expect(await code.evaluate(element => getComputedStyle(element).fontFamily)).toContain("PT Mono");
  await summaryPanel.screenshot({ path: info.outputPath("summary-collapsed.png") });
  await expand.focus();
  await expand.press("Enter");
  const collapse = summaryPanel.getByRole("button", { name: "收起摘要", exact: true });
  await expect(collapse).toHaveAttribute("aria-expanded", "true");
  await expect(collapse).toBeFocused();
  await expect(summaryPanel.getByRole("listitem")).toHaveCount(2);
  const codeBlock = summaryPanel.locator("pre");
  await expect(codeBlock).toHaveCSS("white-space", "pre-wrap");
  expect(await codeBlock.textContent()).toBe("cargo build --locked --release\n  cargo test --locked\n");
  expect(await codeBlock.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  const link = summaryPanel.getByRole("link", { name: "构建指南" });
  await expect(link).toHaveAttribute("href", "https://example.com/build");
  await expect(summaryPanel.getByText("示例制品", { exact: true })).toBeVisible();
  await expect(summaryPanel.locator("img")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await summaryPanel.screenshot({ path: info.outputPath("summary-expanded.png") });
  await collapse.press("Enter");
  await expect(expand).toHaveAttribute("aria-expanded", "false");
  await link.focus();
  await expect(collapse).toHaveAttribute("aria-expanded", "true");
  await chooseOption(revision(page), "plan-v1");
  await expect(summaryPanel.getByText("Plan revision 1 implementation", { exact: true })).toBeVisible();
  await expect(summaryPanel.getByRole("button")).toHaveCount(0);
});

test("an explicit historical revision and expanded command survive polling and a newer current plan", async ({ page }) => {
  await page.clock.install();
  const state = await setup(page);
  await state.open();
  await chooseOption(revision(page), "plan-v1");
  await steps(page).nth(1).locator("summary").click();
  state.updateBuild({ current_plan_id: "plan-v3", revision_count: 3 });
  state.updatePlans([plan(3), plan(2), plan(1)]);
  await state.poll();
  await expect(revision(page)).toHaveAttribute("data-value", "plan-v1");
  await expect(planPanel(page)).toContainText("Plan revision 1 implementation");
  await expect(planPanel(page)).toContainText("历史版本，仅展示此版本的方案。");
  await expect(steps(page).nth(1)).toHaveAttribute("open", "");
  await chooseOption(revision(page), "plan-v3");
  await expect(planPanel(page)).toContainText("Plan revision 3 implementation");
});

test("agent progress opens the current plan while ordinary tab changes preserve the viewed revision", async ({ page }, info) => {
  const state = await setup(page, { status: "queued" });
  await page.route("**/planning/conversations", route => route.fulfill({ json: { conversations: [] } }));
  await state.open();
  await tab(page, "plan").click();
  await chooseOption(revision(page), "plan-v1");
  const agent = page.getByRole("tab", { name: "Agent", exact: true });
  await agent.click();
  await tab(page, "plan").click();
  await expect(revision(page)).toHaveAttribute("data-value", "plan-v1");
  await agent.click();
  await page.getByRole("button", { name: "查看当前计划" }).click();
  await expect(tab(page, "plan")).toBeFocused();
  await expect(revision(page)).toHaveAttribute("data-value", "plan-v2");
  await expect(revision(page)).toHaveText(/^计划 v2 · 当前 · /);
  await expect(planPanel(page)).toContainText("Build the pinned desktop application.");
  const back = page.getByRole("button", { name: "返回对话" });
  await expect(back).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath("agent-visit-revision.png"), scale: "css" });
  await chooseOption(revision(page), "plan-v1");
  await expect(revision(page)).not.toContainText("当前");
  await back.press("Enter");
  await expect(page.getByRole("button", { name: "查看当前计划" })).toBeFocused();
  await tab(page, "plan").click();
  await expect(back).toHaveCount(0);
  await expect(revision(page)).toHaveAttribute("data-value", "plan-v1");
  expect(state.events.writes).toEqual([]);
});

test("a temporarily missing current revision retains the accepted scheme until its payload arrives", async ({ page }) => {
  await page.clock.install();
  const state = await setup(page);
  await state.open();
  state.updateBuild({ current_plan_id: "plan-v3", revision_count: 3 });
  await state.poll();
  await expect(page.getByText("正在同步当前计划…", { exact: true })).toBeVisible();
  await expect(planPanel(page)).toContainText("Build the pinned desktop application.");
  state.updatePlans([plan(1), plan(2), plan(3)]);
  await state.poll();
  await expect(revision(page)).toHaveAttribute("data-value", "plan-v3");
  await expect(planPanel(page)).toContainText("Plan revision 3 implementation");
  await expect(page.getByText("正在同步当前计划…", { exact: true })).toHaveCount(0);
});

test("revision identity prevents stale attempt progress and identifies retained successful targets", async ({ page }) => {
  const base = build.jobs![0];
  const previousAttempt = { ...base.attempts[0], plan_revision_id: "plan-v1", status: "succeeded", steps: base.attempts[0].steps.map((step, index) => ({ ...step, name: native.steps[index].name, phase: native.steps[index].phase, status: "succeeded" })) };
  const stale = { ...base, plan_revision_id: "plan-v2", attempts: [previousAttempt] };
  const retained = { ...base, id: "job-retained", target: "retained", status: "succeeded", plan_revision_id: "plan-v1", attempts: [{ ...previousAttempt, id: "attempt-retained" }] };
  const verified = { ...base, id: "job-verified", target: "verified", status: "succeeded", plan_revision_id: "plan-v2", attempts: [{ ...previousAttempt, id: "attempt-verified", plan_revision_id: "plan-v2", steps: base.attempts[0].steps.map(step => ({ ...step, status: "succeeded" })) }] };
  const targets = { macos: native, retained: native, verified: native };
  const state = await setup(page, { status: "running", jobs: [stale, retained, verified], plans: [plan(1, targets), plan(2, targets)] });
  await state.open();
  await tab(page, "plan").click();
  await expect(steps(page).first().locator(".status-succeeded")).toHaveCount(0);
  await selectTarget(page, "retained");
  await expect(targetPanel(page, "retained")).toContainText("保留成功结果 · 来自修订 1");
  await expect(steps(page, "retained").first().locator(".status-succeeded")).toHaveCount(0);
  await selectTarget(page, "verified");
  await expect(steps(page, "verified").first().locator(".status-succeeded")).toHaveCount(0);
  await tab(page, "execution").click();
  const executionSteps = page.locator(".build-execution-steps");
  await expect(executionSteps.getByRole("button", { name: /compile/ }).locator(".status-not_started")).toBeVisible();
  await page.locator(".target-button").filter({ hasText: "verified" }).click();
  await expect(executionSteps.getByRole("button", { name: /compile/ }).locator(".status-succeeded")).toBeVisible();
  await tab(page, "plan").click();
  await chooseOption(revision(page), "plan-v1");
  await selectTarget(page, "macos");
  await expect(steps(page).first().locator(".status-running")).toHaveCount(0);
  await expect(steps(page).first().locator(".status-succeeded")).toHaveCount(0);
  await expect(targetPanel(page, "macos")).not.toContainText("保留成功结果");
});

test("clarification drafts survive polling, tab switches and a failed submit before continuing", async ({ page }) => {
  await page.clock.install();
  const state = await setup(page, { status: "needs_input" });
  state.updateBuild({ clarification: { question: "Which application should be built?" } });
  let submissions = 0;
  let answer = "";
  await page.route(`**/api/v1/builds/${build.id}/clarifications`, async route => {
    answer = route.request().postDataJSON().answer;
    submissions++;
    if (submissions === 1) return route.fulfill({ status: 503, json: { error: "Clarification service unavailable" } });
    state.updateBuild({ status: "replanning", clarification: null });
    return route.fulfill({ json: { ok: true } });
  });
  await state.open();
  const draft = page.locator('textarea[name="answer"]');
  await draft.fill("The desktop application, with its signed installer.");
  await state.poll();
  await tab(page, "execution").click();
  await tab(page, "plan").click();
  await expect(draft).toHaveValue("The desktop application, with its signed installer.");
  const submit = page.getByRole("button", { name: "发送并继续", exact: true });
  await submit.click();
  await expect(page.getByText("Clarification service unavailable", { exact: true })).toBeVisible();
  await expect(draft).toHaveValue("The desktop application, with its signed installer.");
  await submit.click();
  await expect.poll(() => submissions).toBe(2);
  expect(answer).toBe("The desktop application, with its signed installer.");
  await expect(draft).toHaveCount(0);
  await expect(tab(page, "plan")).toHaveAttribute("aria-selected", "true");
});

test("the user's tab and mounted native log survive a planning-to-running transition", async ({ page }) => {
  await page.clock.install();
  const state = await setup(page, { jobs: build.jobs });
  await state.open();
  await tab(page, "execution").click();
  const log = page.getByRole("log");
  await expect(log).toContainText("retained native output");
  await log.evaluate(element => { element.setAttribute("data-lifecycle-probe", "original"); });
  await page.getByRole("button", { name: "暂停跟随日志", exact: true }).click();
  await tab(page, "plan").click();
  state.updateBuild({ status: "running" });
  await state.poll();
  await expect(tab(page, "plan")).toHaveAttribute("aria-selected", "true");
  await tab(page, "execution").click();
  await expect(log).toHaveAttribute("data-lifecycle-probe", "original");
  await expect(log).toContainText("retained native output");
  await expect(page.getByRole("button", { name: "跟随日志", exact: true })).toBeVisible();
});

test("execution steps keep their names and metadata readable and filter logs", async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 760 });
  const target = build.jobs![0];
  const attempt = target.attempts[0];
  const longName = "compile".repeat(12);
  const state = await setup(page, {
    locale: "en", status: "running",
    jobs: [{
      ...target,
      target_config: {
        ...target.target_config,
        steps: [
          { name: "test-and-build", phase: "build" },
          { name: "verify-and-package", phase: "verify" },
          { name: longName, phase: "sign" },
        ],
      },
      attempts: [{
        ...attempt,
        steps: [{ ...attempt.steps[0], name: "test-and-build", finished_at: "2026-11-10T08:30:24Z" }],
      }],
    }],
  });
  await state.open();
  const panel = page.locator(".build-execution-steps").filter({
    has: page.getByRole("heading", { name: "Execution steps", exact: true }),
  });
  const row = panel.getByRole("button", { name: /test-and-build/ });
  const status = row.getByRole("img", { name: "Succeeded", exact: true });
  const name = row.getByText("test-and-build", { exact: true });
  const elapsed = row.getByText("24s", { exact: true });
  await expect(elapsed).toBeVisible();
  expect(await status.locator(".status-label").evaluate(label => label.scrollWidth <= label.clientWidth + 1)).toBe(true);
  const nameBounds = (await name.boundingBox())!;
  expect(nameBounds.y + nameBounds.height).toBeLessThan((await status.boundingBox())!.y);
  await expect(row.getByText("Build", { exact: true })).toBeVisible();
  await expect(panel.getByRole("button", { name: /verify-and-package/ }).getByText("Verify", { exact: true })).toBeVisible();
  expect(await panel.getByText(longName, { exact: true }).evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);

  await row.focus();
  await row.press("Enter");
  await expect(row).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("heading", { name: "Logs · test-and-build", exact: true })).toBeVisible();
  const screenshot = info.outputPath("execution-steps.png");
  await panel.screenshot({ path: screenshot });
  await row.press("Enter");
  await expect(row).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByRole("heading", { name: "Execution logs", exact: true })).toBeVisible();
});

for (const [locale, theme] of [["zh-CN", "light"], ["en", "dark"]]) {
  test(`${locale}/${theme}: native and OCI schemes expose keyboard controls within the viewport`, async ({ page }, info) => {
    const state = await setup(page, { locale, theme, plans: [plan(1), plan(2, { macos: native, container })] });
    await state.open();
    await expect(scheme(page)).toBeVisible();
    const version = revision(page);
    await expect(version).toHaveText(locale === "en" ? /^Plan v2 · Current · / : /^计划 v2 · 当前 · /);
    if (info.project.name !== "mobile") {
      expect(await version.locator(".select-value").evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    }
    await version.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("listbox")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(version).toBeFocused();
    await steps(page).nth(1).locator("summary").focus();
    await page.keyboard.press("Enter");
    await expect(steps(page).nth(1).locator("pre")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await audit(page);
    await page.evaluate(() => { (document.activeElement as HTMLElement)?.blur(); document.scrollingElement!.scrollTop = 0; });
    await page.screenshot({ path: info.outputPath(`build-plan-native-${locale}-${theme}.png`), fullPage: true });
    await page.screenshot({ path: info.outputPath(`build-plan-native-${locale}-${theme}-viewport.png`) });
    await selectTarget(page, "container");
    const image = targetPanel(page, "container");
    for (const value of ["docker/production.Dockerfile", "services/api", "linux/amd64", "linux/arm64", "release-builders"]) await expect(image.getByText(value, { exact: true })).toBeVisible();
    await image.locator("details.build-plan-fold > summary").click();
    await expect(image.getByText("CHANNEL=stable", { exact: true })).toBeVisible();
    await expect(image.getByText("package_token: secret-reference-only", { exact: true })).toBeVisible();
    await expect(image.locator("ol.build-plan-steps")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await audit(page);
    await selectTarget(page, "macos");
    await expect(steps(page).nth(1)).toHaveAttribute("open", "");
    await selectTarget(page, "container");
    await expect(image.locator("details.build-plan-fold")).toHaveAttribute("open", "");
    await page.evaluate(() => { (document.activeElement as HTMLElement)?.blur(); document.scrollingElement!.scrollTop = 0; });
    await page.screenshot({ path: info.outputPath(`build-plan-image-${locale}-${theme}.png`), fullPage: true });
    await page.screenshot({ path: info.outputPath(`build-plan-image-${locale}-${theme}-viewport.png`) });
  });
}

test("320px and a single OCI target keep target switching and metadata readable", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  const state = await setup(page, { plans: [plan(2, { container })] });
  await state.open();
  await expect(targetPanel(page, "container")).toBeVisible();
  await expect(page.getByRole("combobox", { name: "构建目标", exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
});

for (const en of [false, true]) test(`Agent header keeps build context beside the question (${en ? "en" : "zh"})`, async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 850 });
  const sent = await openChat(page, { dark: en, prompt: {
    question: en ? "Which installer should we publish?" : "这次需要发布哪种安装包？",
    choices: ["DMG", "ZIP"],
  }, reply: en ? "ZIP is ready to distribute." : "ZIP 可以直接分发。" });
  const details = page.getByRole("button", { name: en ? /Build info/ : /构建信息/ });
  const title = page.locator(".build-detail-heading h1");
  const meta = page.locator(".build-detail-meta");
  const field = page.locator("textarea[name=answer]");
  await expect(meta).toBeVisible();
  await expect(details).toHaveAttribute("aria-expanded", "true");
  await expect(details).toContainText(build.requested_ref);
  await expect(details).toContainText(build.commit_sha!.slice(0, 8));
  await expect(field).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".agent-question")).toBeInViewport({ ratio: 1 });
  const top = await page.locator(".workspace-topbar").evaluate(el => el.getBoundingClientRect().bottom);
  const heading = (await title.boundingBox())!;
  expect(heading.y).toBeGreaterThanOrEqual(top);
  const control = (await details.boundingBox())!;
  expect(control.y).toBeLessThan(heading.y + heading.height);
  expect(control.x).toBeGreaterThanOrEqual(heading.x + heading.width);
  await field.fill("arm64");
  await expect(meta.locator("dt")).toHaveCount(6);
  await expect(meta.getByRole("button", { name: en ? "Copy" : "复制" })).toBeVisible();
  await details.press("Space");
  await expect(details).toBeFocused();
  await expect(details).toHaveAttribute("aria-expanded", "false");
  await expect(meta).toBeHidden();
  await page.locator(".agent-switch button").last().click();
  await expect(meta).toBeHidden();
  await page.locator(".agent-switch button").first().click();
  await expect(field).toHaveValue("arm64");
  await page.getByRole("tab").first().click();
  await expect(meta).toBeVisible();
  await expect(details).toHaveCount(0);
  await page.getByRole("tab", { name: "Agent", exact: true }).click();
  await expect(field).toHaveValue("arm64");
  await expect(meta).toBeHidden();
  expect(sent).toEqual([]);
});

for (const en of [false, true]) test(`mobile build path and Agent toolbar stay readable across rotation (${en ? "en" : "zh"})`, async ({ page }) => {
  const sent = await openChat(page, { dark: en, reply: "ZIP" });
  const nav = page.locator(".workspace-breadcrumb");
  const projectLink = nav.getByRole("link", { name: project.name, exact: true });
  const number = nav.getByText("#" + build.number, { exact: true });
  const switcher = nav.locator("summary");
  for (const width of [320, 390, 599, 600, 767, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(async () => {
      await document.fonts.ready;
      window.scrollTo({ top: 0, behavior: "instant" });
    });
    await expect(number).toBeInViewport({ ratio: 1 });
    for (const item of [number, projectLink, switcher.locator("strong")]) {
      expect(await item.evaluate(el => el.scrollWidth - el.clientWidth), `${width}px path`).toBeLessThanOrEqual(1);
    }
    const bar = (await page.locator(".workspace-topbar").boundingBox())!;
    const first = (await page.locator(".agent-transcript").boundingBox())!;
    expect(bar.height).toBeLessThanOrEqual(width >= 600 ? 58 : 102);
    const meta = await page.locator(".build-detail-meta").evaluate(el => el.getBoundingClientRect().height + parseFloat(getComputedStyle(el).marginBottom));
    expect(meta).toBeGreaterThan(0);
    expect(first.y - meta).toBeLessThanOrEqual(width >= 600 ? 240 : 324);
    await expect(page.locator(".agent-transcript > li").first()).toBeInViewport({ ratio: 1 });
    for (const item of [switcher, projectLink, page.locator(".build-detail-cancel")]) {
      const box = (await item.boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    }
    await page.setViewportSize({ width, height: 480 });
    await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: "instant" }));
    await expect.poll(() => page.locator(".agent-reading-bar").evaluate(el => el.getBoundingClientRect().top))
      .toBeCloseTo(bar.height, 0);
  }
  await switcher.press("Enter");
  await expect(nav.getByRole("textbox")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(switcher).toBeFocused();
  await projectLink.click({ trial: true });
  expect(sent).toEqual([]);
  await page.close();
});

for (const en of [false, true]) test(`Agent release and source share one row (${en ? "en" : "zh"})`, async ({ page }, info) => {
  const sent = await openChat(page, { dark: en, reply: "ZIP" });
  const label = (en ? "Return to Release " : "返回版本 ") + release.version;
  const back = page.getByRole("link", { name: label, exact: true });
  const details = page.getByRole("button", { name: en ? /Build info/ : /构建信息/ });
  await expect(back).toHaveAttribute("href", workspaceURL(`/projects/${project.slug}/releases/${release.id}`));
  await expect(back).toContainText(release.version);
  for (const width of [320, 390, 600, 640, 760, 768, 820, 1024, 1360]) {
    await page.setViewportSize({ width, height: 900 });
    // 跨过断点后标题字体会变化。等字体就绪，在同一帧读取两个入口。
    const { link, toggle, clipped, overflow } = await page.locator(".build-detail-source").evaluate(async row => {
      await document.fonts.ready;
      const bounds = (selector: string) => {
        const { x, y, width, height } = row.querySelector(selector)!.getBoundingClientRect();
        return { x, y, width, height };
      };
      return {
        link: bounds(".build-detail-back"), toggle: bounds(".build-detail-info"),
        clipped: [...row.querySelectorAll(".record-line")].filter(item => item.scrollWidth > item.clientWidth + 1).map(item => item.textContent),
        overflow: document.documentElement.scrollWidth - innerWidth,
      };
    });
    expect(clipped, `width ${width}`).toEqual([]);
    expect(Math.abs(link.y + link.height / 2 - toggle.y - toggle.height / 2)).toBeLessThan(1);
    expect(link.x + link.width).toBeLessThan(toggle.x);
    for (const box of [link, toggle]) {
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(width < 768 || info.project.use.hasTouch ? 44 : 36);
    }
    expect(overflow).toBeLessThanOrEqual(1);
  }
  await page.setViewportSize({ width: 390, height: 795 });
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await expect(page.locator(".build-detail-meta")).toBeInViewport({ ratio: 1 });
  await back.click({ trial: true });
  await details.press("Enter");
  await expect(details).toBeFocused();
  await expect(page.locator(".build-detail-meta")).toBeHidden();
  await expect(page.locator("textarea[name=answer]")).toBeInViewport({ ratio: 1 });
  await details.press("Space");
  await expect(page.locator(".build-detail-meta")).toBeVisible();
  await page.getByRole("tab").first().click();
  await expect(back).toHaveText(label);
  expect(sent).toEqual([]);
});

test("Agent header leaves room for long source refs and build actions", async ({ page }) => {
  const state = await setup(page, { locale: "en", theme: "dark" });
  const source = "refs/heads/" + "release-preview-".repeat(25);
  const version = "1.2.0-" + "internal-preview-".repeat(8);
  state.updateBuild({ requested_ref: source, release_version: version });
  await page.route("**/planning/conversations", route => route.fulfill({ json: { conversations: [] } }));
  await page.setViewportSize({ width: 1024, height: 900 });
  await page.goto(workspaceURL(`/projects/${project.slug}/releases/${release.id}/builds/${build.number}`));
  await page.getByRole("tab", { name: "Agent", exact: true }).click();
  const details = page.getByRole("button", { name: /Build info/ });
  await expect(details).toContainText(source);
  const back = page.getByRole("link", { name: "Return to Release " + version, exact: true });
  await expect(back).toHaveAttribute("title", "Return to Release " + version);
  for (const width of [768, 1024, 1180, 1440, 600, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(details).toBeVisible();
    const branch = details.locator("span.record-line");
    expect(await branch.evaluate(el => el.clientWidth < el.scrollWidth && el.clientWidth > 0)).toBeTruthy();
    const cancel = page.locator(".build-detail-cancel");
    await expect(cancel).toBeVisible();
    await back.click({ trial: true });
    await cancel.click({ trial: true });
    await details.click({ trial: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  }
  await details.click();
  await expect(page.locator(".build-detail-meta")).toBeHidden();
  await details.click();
  await page.setViewportSize({ width: 1024, height: 900 });
  await expect(page.locator(".build-detail-meta")).toBeVisible();
  await expect(details).toHaveAttribute("aria-expanded", "true");
});

for (const en of [false, true]) test(`current question shortcut clears the toolbar at the answer (${en ? "en" : "zh"})`, async ({ page, browserName }, info) => {
  const width = info.project.use.hasTouch ? 320 : 1180;
  await page.setViewportSize({ width, height: 720 });
  const prompt = { question: en ? "Which package do you need?" : "要生成哪种安装包？", choices: ["DMG", "ZIP"] };
  const sent = await openChat(page, { dark: en, prompt, reply: en ? "Both formats are supported." : "两种格式都支持。" });
  const shortcut = page.getByRole("button", { name: en ? "Current question" : "当前问题", exact: true });
  const field = page.locator("textarea[name=answer]");
  const expand = page.getByRole("button", { name: en ? "Expand chat" : "展开对话" });
  const size = () => shortcut.evaluate(el => el.getBoundingClientRect().width);
  await expect(field).toBeInViewport({ ratio: 1 });
  await expect(shortcut).toHaveAccessibleDescription(prompt.question);
  await expect.poll(size).toBeLessThanOrEqual(1);
  const initial = await expand.boundingBox();
  await page.getByRole("button", { name: en ? "Action log" : "操作记录", exact: true }).press(browserName === "webkit" ? "Alt+Tab" : "Tab");
  await expect(shortcut).toBeFocused();
  await expect(shortcut).toBeInViewport({ ratio: 1 });
  await expect.poll(size).toBeGreaterThanOrEqual(44);
  expect(await expand.boundingBox()).toEqual(initial);
  await page.keyboard.press("Enter");
  await expect(page.locator(".agent-choices button").first()).toBeFocused();
  await expect.poll(size).toBeLessThanOrEqual(1);
  await field.fill("arm64");
  await field.blur();
  await page.setViewportSize({ width, height: 440 });
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await expect(field).not.toBeInViewport();
  await expect.poll(size).toBeGreaterThanOrEqual(44);
  await shortcut.click();
  await expect(field).toBeFocused();
  await expect(field).toBeInViewport({ ratio: 1 });
  await expect(field).toHaveValue("arm64");
  await expect.poll(size).toBeLessThanOrEqual(1);
  expect(sent).toEqual([]);
});

test("Agent header and build tabs never stop under the workspace bar on return", async ({ page, browserName }, info) => {
  const sent = await openChat(page, { prompt: { question: "这次需要发布哪种安装包？", choices: ["签名 DMG", "ZIP 压缩包", "两种都要"] },
    reply: "DMG 支持拖拽安装，ZIP 可以直接分发。" });
  const width = info.project.use.hasTouch ? 390 : 1280;
  const field = page.locator("textarea[name=answer]");
  const jump = page.getByRole("button", { name: "当前问题", exact: true });
  await page.evaluate(() => document.fonts.ready);
  for (const height of [850, 820, 800, 780, 768, 750, 720, 690]) {
    await page.setViewportSize({ width, height });
    await page.getByRole("button", { name: "操作记录", exact: true }).press(browserName === "webkit" ? "Alt+Tab" : "Tab");
    await expect(jump).toBeFocused();
    await jump.click();
    await expect(page.locator(".agent-choices button").first()).toBeFocused();
    await expect(field).toBeInViewport({ ratio: 1 });
    await expect.poll(() => page.evaluate(() => {
      const edge = document.querySelector(".workspace-topbar")!.getBoundingClientRect().bottom;
      const rows = document.querySelectorAll(".build-detail-back, .build-detail-heading h1, .build-detail-info, .build-detail-cancel, .build-detail-tabs-wrap > .ui-tabs");
      return [...rows].filter(node => {
        const rect = node.getBoundingClientRect();
        return rect.top < edge - 1 && rect.bottom > edge + 1;
      }).map(node => node.className || node.tagName);
    })).toEqual([]);
  }
  expect(sent).toEqual([]);
});
