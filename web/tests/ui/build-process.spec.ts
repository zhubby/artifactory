/**
 * [INPUT]: 依赖真实构建页、阶段夹具和受权过程接口。
 * [OUTPUT]: 验证本代准备围栏、对话与过程同步、阶段切换、未固定提交、诊断弹窗、时间比例和响应式无障碍。
 * [POS]: 观察者过程视图的浏览器回归，不创建真实构建。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { build, fixtureAPI, project, release, workspaceURL } from "./fixtures";
import { buildStages, sourceSteps, type ActivityEvent, type BuildActivity } from "../../src/lib/build-activity";

const failure = { ...build, status: "failed", commit_sha: null, source_manifest_id: null, current_plan_id: null,
  jobs: [], artifacts: [], created_at:"2026-11-24T08:25:09Z", finished_at: "2026-11-24T08:27:10Z", error: "Git operation timed out" };
const activity = {
  build_id: build.id, generated_at: failure.finished_at, truncated: false,
  source: { status: "failed", created_at: failure.created_at, finished_at: failure.finished_at, attempt: 1, pod: "source-build-a1",
    history_available: true, diagnostic: { stage: "resolve_ref", code: "timeout" } },
  events: [{ id: "source/1/2", stage: "source", action: "source_resolve_ref", status: "running", created_at: "2026-11-24T08:25:10Z", details: { actor: "source-build-a1", attempt: 1 } },
    { id: "source/finished", stage: "source", action: "source_finished", status: "failed", created_at: failure.finished_at, details: { actor: "source", code: "timeout" } }],
  planning: { plans: [], runs: [], events: [] },
};

const preparation = { run_id: "run-1", generation: 1, pod_uid: "pod-1", pod_name: "planning-1",
  current_stage: "lfs", current_state: "started" as const, events: [
    { execution: { generation: 1, uid: "pod-1", name: "planning-1" }, progress: { sequence: 1, stage: "fetch", state: "completed" as const }, created_at: "2026-11-25T12:00:00Z" },
    { execution: { generation: 1, uid: "pod-1", name: "planning-1" }, progress: { sequence: 2, stage: "lfs", state: "started" as const }, created_at: "2026-11-25T12:00:01Z" },
  ] };
const pending = { ...build, source_preparation_version: 2, status: "planning", current_plan_id: null, jobs: [], artifacts: [], finished_at: null };
const pendingActivity: BuildActivity = { ...activity, events: [], source: { ...activity.source, status: "succeeded", diagnostic: null, protocol_version: 2, preparation },
  planning: { plans: [], events: [], runs: [{ id: "run-1", state: "leased", purpose: "initial", calls: 0, usage: {}, error: null,
    runtime: { status: "provisioning", generation: 1, calls: 0, usage: {}, preparation } }] } };

test("v2 stage evidence requires current Pod readiness and AI start records", () => {
  expect(buildStages(pending, pendingActivity).slice(0, 2)).toEqual([{ key: "source", state: "running" }, { key: "planning", state: "not_started" }]);
  const ready = structuredClone(pendingActivity);
  ready.planning.runs[0].runtime!.preparation = { ...preparation, ready_at: "2026-11-25T12:01:00Z" };
  expect(buildStages(pending, ready).slice(0, 2)).toEqual([{ key: "source", state: "succeeded" }, { key: "planning", state: "queued" }]);
  ready.planning.runs[0].runtime!.preparation!.started_at = "2026-11-25T12:01:01Z";
  expect(buildStages(pending, ready)[1].state).toBe("running");
  ready.planning.runs[0].runtime!.generation = 2;
  expect(buildStages(pending, ready).slice(0, 2)).toEqual([{ key: "source", state: "running" }, { key: "planning", state: "not_started" }]);
  expect(sourceSteps(pending, ready).every(step => step.state === "not_started")).toBe(true);
  delete ready.planning.runs[0].runtime;
  ready.planning.runs[0].runtime_unavailable = true;
  expect(buildStages(pending, ready)[0].state).toBe("running");
  const terminal = structuredClone(pendingActivity);
  terminal.planning.runs[0].state = "failed";
  terminal.source!.preparation = { run_id: "run-1" };
  expect(buildStages({ ...pending, status: "failed" }, terminal)[0].state).toBe("unknown");
  terminal.source!.preparation.diagnostic = { stage: "fetch", code: "timeout" };
  expect(buildStages({ ...pending, status: "failed" }, terminal)[0].state).toBe("failed");
});

test("agent progress waits for the current source generation and planning start", async ({ page }) => {
  await page.clock.install();
  await fixtureAPI(page);
  const state = structuredClone(pendingActivity);
  const runtime = state.planning.runs[0].runtime!;
  await page.route("**/projects/by-slug/desktop-client/builds/128", route => route.fulfill({ json: pending }));
  await page.route("**/builds/build-main/events", route => route.fulfill({
    contentType: "text/event-stream", body: `retry: 600000\nevent: snapshot\ndata: ${JSON.stringify(pending)}\n\n`,
  }));
  await page.route("**/builds/build-main/activity", route => route.fulfill({ json: state }));
  await page.route("**/planning/conversations", route => route.fulfill({ json: { conversations: [] } }));
  await page.goto(workspaceURL(`/projects/${project.slug}/builds/${build.number}`));
  await page.getByRole("tab", { name: "Agent", exact: true }).click();
  const progress = page.locator(".agent-progress");
  await expect(progress).toContainText("正在准备源码");
  await expect(progress).toContainText("下载与校验 LFS");
  runtime.preparation!.ready_at = "2026-11-25T12:01:00Z";
  await page.clock.fastForward(3100);
  await expect(progress).toContainText("等待 Agent 开始规划");
  await expect(progress).not.toContainText("正在生成构建计划");
  runtime.preparation!.started_at = "2026-11-25T12:01:01Z";
  runtime.status = "running";
  runtime.calls = 2;
  await page.clock.fastForward(3100);
  await expect(progress).toContainText("正在生成构建计划");
  await expect(progress).toContainText("2 次模型调用");
  runtime.generation = 2;
  await page.clock.fastForward(3100);
  await expect(progress).toContainText("正在准备源码");
  await expect(progress).not.toContainText("下载与校验 LFS");
  await expect(progress).not.toContainText("2 次模型调用");
});

test("v2 observer sees local preparation without treating a pinned commit as ready", async ({ page }) => {
  await fixtureAPI(page);
  await page.route(`**/api/v1/projects/by-slug/${project.slug}/builds/${build.number}`, route => route.fulfill({ json: pending }));
  await page.route(`**/api/v1/builds/${build.id}/events`, route => route.fulfill({ contentType: "text/event-stream", body: `retry: 600000\nevent: snapshot\ndata: ${JSON.stringify(pending)}\n\n` }));
  await page.route(`**/api/v1/builds/${build.id}/activity`, route => route.fulfill({ json: pendingActivity }));
  await page.goto(workspaceURL(`/projects/${project.slug}/releases/${release.id}/builds/${build.number}`));
  const process = page.getByRole("region", { name: "构建过程", exact: true });
  await expect(process.getByRole("heading", { name: "正在准备源码", exact: true })).toBeVisible();
  const source = page.getByRole("region", { name: "规划 Pod 源码准备", exact: true });
  await expect(source.getByText("planning-1", { exact: true })).toBeVisible();
  await expect(source.locator("li").filter({ hasText: "下载固定提交" }).getByRole("img", { name: "已完成", exact: true })).toBeVisible();
  await expect(source.locator("li").filter({ hasText: "下载与校验 LFS" }).getByRole("img", { name: "进行中", exact: true })).toBeVisible();
  await expect(source.locator("li").filter({ hasText: "准备嵌套子模块" }).getByRole("img", { name: "暂无记录", exact: true })).toBeVisible();
  await expect(source.getByText("提交已固定，目录就绪须单独确认。", { exact: true })).toBeVisible();
  const stages = process.getByRole("list", { name: "构建阶段", exact: true });
  await expect(stages.getByRole("listitem").filter({ hasText: "AI 规划" }).getByRole("img", { name: "尚未开始", exact: true })).toBeVisible();
  await expect(stages.getByRole("button")).toHaveCount(0);
});

test("process details follow dispatch, execution, archive and completed build snapshots", async ({ page }, info) => {
  await fixtureAPI(page);
  const job = build.jobs![0];
  const snapshots = [
    { build: { ...pending, status: "queued", current_plan_id: "plan-1", jobs: [{ ...job, status: "queued", attempts: [] }] }, stage: "任务分配", evidence: job.target },
    { build: { ...build, source_preparation_version: 2 }, stage: "构建与验证", evidence: "Mac Studio · verify" },
    { build: { ...build, source_preparation_version: 2, jobs: [{ ...job, status: "succeeded" }] }, stage: "制品归档", evidence: build.artifacts![0].path },
    { build: { ...build, status: "failed", source_preparation_version: 2, jobs: [{ ...job, status: "failed" }] }, stage: "构建与验证", evidence: job.target },
    { build: { ...build, status: "succeeded", source_preparation_version: 2, jobs: [{ ...job, status: "succeeded" }] }, stage: "制品归档", evidence: build.artifacts![0].path },
  ];
  const saved = structuredClone(pendingActivity);
  saved.source!.preparation = { ...preparation, ready_at: "2026-11-25T12:01:00Z", started_at: "2026-11-25T12:01:01Z" };
  saved.planning.runs[0].state = "succeeded";
  let snapshot = snapshots[0].build;
  await page.route(`**/api/v1/projects/by-slug/${project.slug}/builds/${build.number}`, route => route.fulfill({ json: snapshot }));
  await page.route(`**/api/v1/builds/${build.id}/events`, route => route.fulfill({ contentType: "text/event-stream", body: `retry: 600000\nevent: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n` }));
  await page.route(`**/api/v1/builds/${build.id}/activity`, route => route.fulfill({ json: saved }));
  for (const state of snapshots) {
    snapshot = state.build;
    await page.goto(workspaceURL(`/projects/${project.slug}/releases/${release.id}/builds/${build.number}`));
    const process = page.getByRole("region", { name: "构建过程", exact: true });
    const detail = process.getByRole("region", { name: state.stage, exact: true });
    await expect(detail).toBeVisible();
    await expect(detail).toContainText(state.evidence);
    await expect(process.getByRole("region", { name: "规划 Pod 源码准备", exact: true })).toHaveCount(0);
    await expect(process.getByRole("button", { name: /^(查看计划|查看执行日志|查看制品)$/ })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    if (state.build.status === "running" && state.stage === "构建与验证") {
      await process.screenshot({ path: info.outputPath("execution-stage.png") });
    }
  }
});

test("source timeout keeps the header stable and leaves later stages unstarted", async ({ page }, info) => {
  await fixtureAPI(page);
  const error = `${failure.error}\n${"long-unbroken-diagnostic-".repeat(50)}`;
  await page.route(`**/api/v1/projects/by-slug/${project.slug}/builds/${build.number}`, route => route.fulfill({ json: { ...failure, error } }));
  await page.route(`**/api/v1/builds/${build.id}/activity`, route => route.fulfill({ json: activity }));
  await page.goto(workspaceURL(`/projects/${project.slug}/releases/${release.id}/builds/${build.number}`));
  await expect(page.getByRole("tab", { name: "过程", exact: true })).toHaveAttribute("aria-selected", "true");
  const process = page.getByRole("region", { name: "构建过程", exact: true });
  await expect(process.getByRole("heading", { name: "源码准备失败", exact: true })).toBeVisible();
  const stages = process.getByRole("list", { name: "构建阶段" });
  await expect(stages.getByRole("listitem").filter({ hasText: "源码准备" })).toHaveAttribute("aria-current", "step");
  for (const stage of ["AI 规划", "构建与验证"]) {
    await expect(stages.getByRole("listitem").filter({ hasText: stage }).getByRole("img", { name: "尚未开始", exact: true })).toBeVisible();
  }
  await expect(process.getByText(/检查源码池的出口网络和代理配置/)).toBeVisible();
  if (info.project.name === "mobile") {
    const details = page.getByRole("button", { name: /构建信息/ });
    await expect(details).toContainText("未固定提交");
    await details.click();
  }
  await expect(page.locator(".build-detail-meta")).toBeVisible();
  await expect(page.locator(".build-detail-meta")).toContainText("未固定提交");
  await expect(process.getByText("后台动作记录", { exact: true })).toHaveCount(0);
  await expect(process.getByText("平台错误摘要", { exact: true })).toHaveCount(0);
  await expect(process.getByRole("button", { name: /^(查看计划|查看执行日志|查看制品)$/ })).toHaveCount(0);
  const metadata = page.locator(".build-detail-meta");
  const top = () => metadata.evaluate(element => element.getBoundingClientRect().top + window.scrollY);
  const originalTop = await top();
  const trigger = page.getByRole("button", { name: "错误详情", exact: true });
  await expect(trigger).toBeVisible();
  await page.getByRole("tab", { name: "执行", exact: true }).click();
  expect(await top()).toBeCloseTo(originalTop, 0);
  await expect(page.getByText(failure.error, { exact: false })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("build-error-header.png") });

  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (value: string) => { document.documentElement.dataset.copiedError = value; } },
  }));
  await trigger.press("Enter");
  const dialog = page.getByRole("dialog", { name: "错误详情", exact: true });
  const detail = dialog.locator("pre");
  await expect(detail).toHaveText(error);
  expect(await detail.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await dialog.getByRole("button", { name: "复制", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-copied-error", error);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  expect(await top()).toBeCloseTo(originalTop, 0);
});

test("legacy source failure does not manufacture a historical diagnostic", async ({ page }) => {
  await fixtureAPI(page);
  await page.route(`**/api/v1/projects/by-slug/${project.slug}/builds/${build.number}`, route => route.fulfill({ json: failure }));
  await page.route(`**/api/v1/builds/${build.id}/activity`, route => route.fulfill({ json: { ...activity, source: { ...activity.source, history_available: false, diagnostic: null }, events: [] } }));
  await page.goto(workspaceURL(`/projects/${project.slug}/releases/${release.id}/builds/${build.number}`));
  await expect(page.getByText("此构建没有保存详细源码记录，无法还原当时的底层错误。", { exact: true })).toBeVisible();
});

test("background process polling advances stages and preserves the observer's selected tab", async ({ page }) => {
  await page.clock.install();
  await fixtureAPI(page);
  const snapshot = pending;
  const ready = structuredClone(pendingActivity);
  ready.planning.runs[0].runtime!.preparation = {
    ...preparation,
    ready_at: "2026-11-25T12:01:00Z",
    started_at: "2026-11-25T12:01:01Z",
  };
  let reads = 0;
  await page.route(`**/api/v1/projects/by-slug/${project.slug}/builds/${build.number}`, route => route.fulfill({ json:snapshot }));
  await page.route(`**/api/v1/builds/${build.id}/events`, route => route.fulfill({ contentType:"text/event-stream",body:`retry: 600000\nevent: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n` }));
  await page.route(`**/api/v1/builds/${build.id}/activity`, route => {
    reads++;
    return route.fulfill({ json: reads === 1 ? pendingActivity : ready });
  });
  await page.goto(workspaceURL(`/projects/${project.slug}/releases/${release.id}/builds/${build.number}`));
  const process = page.getByRole("region", { name: "构建过程", exact: true });
  const stages = process.getByRole("list", { name: "构建阶段" });
  await expect(stages.getByRole("listitem").filter({ hasText: "源码准备" })).toHaveAttribute("aria-current", "step");
  await page.clock.fastForward(3100);
  await expect.poll(() => reads).toBeGreaterThan(1);
  const planning = stages.getByRole("listitem").filter({ hasText: "AI 规划" });
  await expect(planning).toHaveAttribute("aria-current", "step");
  await expect(process.getByRole("region", { name: "规划 Pod 源码准备", exact: true })).toHaveCount(0);
  await expect(process.getByRole("region", { name: "AI 规划", exact: true })).toBeVisible();
  await expect(page.getByRole("progressbar")).toBeHidden();
  await page.getByRole("tab",{name:"计划",exact:true}).click();
  await page.clock.fastForward(3100);
  await expect.poll(() => reads).toBeGreaterThan(2);
  await expect(page.getByRole("tab",{name:"计划",exact:true})).toHaveAttribute("aria-selected","true");
  await page.getByRole("tab",{name:"过程",exact:true}).click();
  await expect(planning).toBeVisible();
  await expect(planning).toHaveAttribute("aria-current", "step");
});

test("timeline orders readable events, shows evidence and compares overlapping intervals", async ({ page }, info) => {
  await fixtureAPI(page);
  await page.emulateMedia({ colorScheme: "light" });
  const started = Date.parse(failure.created_at);
  const event = (id: string, stage: ActivityEvent["stage"], action: string, status: string, seconds: number, details: ActivityEvent["details"] = {}): ActivityEvent => ({
    id, stage, action, status, details, created_at: new Date(started + seconds * 1000).toISOString(),
  });
  const events = [
    event("build/created", "source", "created", "completed", 0),
    event("source/1/1", "source", "source_resolve_ref", "running", 2, { attempt: 1, sequence: 1 }),
    event("source/1/2", "source", "source_resolve_ref", "succeeded", 12, { attempt: 1, sequence: 2 }),
    event("plan/start", "planning", "planning_started", "running", 14, { run_id: "plan" }),
    event("plan/end", "planning", "planning_finished", "succeeded", 34, { run_id: "plan" }),
    event("job/1", "dispatch", "target_queued", "queued", 35, { target: "linux-amd64" }),
    event("step/one/0/started", "execution", "step_started", "running", 42, { attempt_id: "one", step: "Compile", target: "linux-amd64" }),
    event("step/two/0/started", "execution", "step_started", "running", 52, { attempt_id: "two", step: "Compile", target: "linux-arm64" }),
    event("step/two/0/finished", "execution", "step_finished", "succeeded", 65, { attempt_id: "two", step: "Compile", target: "linux-arm64" }),
    event("step/one/0/finished", "execution", "step_finished", "succeeded", 82, { attempt_id: "one", step: "Compile", target: "linux-amd64" }),
    event("artifact/one", "artifacts", "artifact_registered", "succeeded", 84),
    event("build/finished", "build", "build_finished", "succeeded", 121),
  ];
  let reads = 0;
  await page.route(`**/api/v1/projects/by-slug/${project.slug}/builds/${build.number}`, route => route.fulfill({ json: { ...failure, status: "succeeded", error: null } }));
  await page.route(`**/api/v1/builds/${build.id}/activity`, route => {
    reads++;
    return route.fulfill({ json: { ...activity, events, truncated: true } });
  });
  await page.goto(workspaceURL(`/projects/${project.slug}/releases/${release.id}/builds/${build.number}`));
  await page.getByRole("tab", { name: "时间线", exact: true }).click();
  const timeline = page.getByRole("region", { name: "时间线", exact: true });
  const chart = timeline.getByRole("region", { name: "横向构建时间线", exact: true });
  await expect(timeline.getByText("仅显示最近 500 条活动记录。")).toBeVisible();
  await expect(chart).toBeVisible();
  await expect(timeline.getByRole("button", { name: /^(事件列表|比例图)$/ })).toHaveCount(0);
  await expect(chart.locator('.build-timeline-event')).toHaveCount(4);
  await expect(chart.locator('.build-timeline-bar')).toHaveCount(4);
  await expect(chart.locator('[data-kind="point"]')).toHaveCount(0);
  await expect(chart.getByRole("button", { name: /创建构建|构建目标进入队列|登记文件制品|构建结束/ })).toHaveCount(0);
  await expect.poll(() => chart.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  const first = chart.getByRole("button", { name: "Compile · +42 s · 40 s", exact: true });
  const second = chart.getByRole("button", { name: "Compile · +52 s · 13 s", exact: true });
  await expect(first).toHaveAttribute("aria-pressed", "false");
  const boxes = await Promise.all([first.boundingBox(), second.boundingBox()]);
  expect(boxes[0]!.y).toBeLessThan(boxes[1]!.y);
  expect(boxes[1]!.width).toBeGreaterThanOrEqual(44);
  const firstBar = await first.locator(".build-timeline-bar").boundingBox();
  const secondBar = await second.locator(".build-timeline-bar").boundingBox();
  expect(firstBar!.width / secondBar!.width).toBeCloseTo(40 / 13, 1);
  await first.press("Enter");
  await expect(timeline.locator(".build-timeline-detail")).toContainText("linux-amd64");
  await expect(timeline.locator(".build-timeline-detail")).toContainText("40 s");
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await expect(chart.locator('[data-stage="execution"]')).toHaveAttribute("data-active", "true");
  await expect(first).toBeFocused();
  await expect(first).toHaveCSS("outline-style", "none");
  expect(await first.evaluate(element => getComputedStyle(element, "::before").height)).toBe("3px");
  await first.blur();
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    const result = await new AxeBuilder({ page }).include(".build-timeline").withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
    expect(result.violations.map(item => ({ id: item.id, nodes: item.nodes.map(node => node.target) }))).toEqual([]);
    const path = info.outputPath(`build-timeline-${theme}.png`);
    if (info.project.name === "mobile") {
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path, fullPage: true });
    } else {
      await timeline.screenshot({ path });
    }
  }
  const phase = chart.getByText("构建与验证", { exact: true });
  const fittedPhase = await phase.boundingBox();
  await timeline.getByRole("button", { name: "放大时间线", exact: true }).click();
  await expect(timeline.getByText("2×", { exact: true })).toBeVisible();
  await expect.poll(() => chart.evaluate(element => element.scrollWidth - element.clientWidth)).toBeGreaterThan(0);
  await expect.poll(() => chart.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
  expect((await phase.boundingBox())!.x).toBeCloseTo(fittedPhase!.x);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await page.getByRole("tab", { name: "过程", exact: true }).click();
  await page.getByRole("tab", { name: "时间线", exact: true }).click();
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await expect(timeline.getByText("2×", { exact: true })).toBeVisible();
  await timeline.getByRole("button", { name: "还原缩放", exact: true }).click();
  await expect(timeline.getByText("1×", { exact: true })).toBeVisible();
  await expect.poll(() => chart.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  if (info.project.name === "mobile") {
    await page.setViewportSize({ width: 320, height: 740 });
    await expect.poll(() => chart.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  }
  expect(reads).toBe(1);
});

for (const locale of ["zh-CN", "en"] as const) for (const theme of ["light", "dark"] as const) {
  test(`${locale} ${theme}: process is readable, responsive and accessible`, async ({ page }, info) => {
    await fixtureAPI(page);
    await page.context().addCookies([{ name: "artifactory-locale", value: locale, url: String(info.project.use.baseURL) }]);
    await page.addInitScript(value => localStorage.setItem("artifactory-theme", value), theme);
    await page.route(`**/api/v1/projects/by-slug/${project.slug}/builds/${build.number}`, route => route.fulfill({ json: pending }));
    await page.route(`**/api/v1/builds/${build.id}/events`, route => route.fulfill({ contentType: "text/event-stream", body: `retry: 600000\nevent: snapshot\ndata: ${JSON.stringify(pending)}\n\n` }));
  await page.route(`**/api/v1/builds/${build.id}/activity`, route => route.fulfill({ json: pendingActivity }));
    await page.goto(workspaceURL(`/projects/${project.slug}/releases/${release.id}/builds/${build.number}`));
    await expect(page.locator(".build-process-summary h2")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    const overview = page.locator(".build-process-overview");
    expect(await overview.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
    expect(result.violations.map(item => ({ id: item.id, nodes: item.nodes.map(node => node.target) }))).toEqual([]);
    await page.screenshot({ path: info.outputPath(`${locale}-${theme}-build-process.png`), fullPage: true });
  });
}

test("v2 preparation stays inside a 320px viewport", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await fixtureAPI(page);
  await page.route(`**/api/v1/projects/by-slug/${project.slug}/builds/${build.number}`, route => route.fulfill({ json: pending }));
  await page.route(`**/api/v1/builds/${build.id}/events`, route => route.fulfill({ contentType: "text/event-stream", body: `retry: 600000\nevent: snapshot\ndata: ${JSON.stringify(pending)}\n\n` }));
  await page.route(`**/api/v1/builds/${build.id}/activity`, route => route.fulfill({ json: pendingActivity }));
  await page.goto(workspaceURL(`/projects/${project.slug}/releases/${release.id}/builds/${build.number}`));
  await expect(page.getByRole("region", { name: "规划 Pod 源码准备", exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
});
