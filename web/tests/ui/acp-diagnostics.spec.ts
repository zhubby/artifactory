/**
 * [INPUT]: 依赖构建活动接口夹具和时间线事件列表。
 * [OUTPUT]: 验证 ACP 各类工单的状态、实测结果和窄屏键盘交互。
 * [POS]: 构建详情中 ACP 事件的浏览器回归。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { build, fixtureAPI, project, release, tenantURL } from "./fixtures";

test("build timeline distinguishes ACP tasks and exposes their measured results", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await fixtureAPI(page);
  const finished = { ...build, status: "failed", finished_at: "2026-11-10T08:32:00Z" };
  await page.route(`**/api/v1/projects/by-slug/${project.slug}/builds/${build.number}`, route => route.fulfill({ json: finished }));
  await page.route(`**/api/v1/builds/${build.id}/logs?*`, route => route.fulfill({ json: { logs: [], next_before: null } }));
  await page.route(`**/api/v1/builds/${build.id}/activity`, route => route.fulfill({
    json: {
      build_id: build.id,
      generated_at: finished.finished_at,
      truncated: false,
      source: null,
      planning: { plans: [], runs: [], events: [] },
      events: [
        { id: "acp/task1/queued", stage: "planning", action: "acp_diagnostic_queued", status: "queued", created_at: "2026-11-10T08:30:01Z",
          details: { task_id: "task1", adapter_id: "codex", state: "queued" } },
        { id: "acp/task1/started", stage: "planning", action: "acp_diagnostic_started", status: "running", created_at: "2026-11-10T08:30:20Z",
          details: { task_id: "task1", adapter_id: "codex", state: "running" } },
        { id: "acp/task1/finished", stage: "planning", action: "acp_diagnostic_finished", status: "succeeded", created_at: "2026-11-10T08:30:45Z",
          details: { task_id: "task1", adapter_id: "codex", state: "succeeded", summary: "SDK version mismatch", evidence_ids: ["log-1"] } },
        { id: "acp/task2/finished", stage: "planning", action: "acp_diagnostic_finished", status: "unavailable", created_at: "2026-11-10T08:31:45Z",
          details: { task_id: "task2", adapter_id: "claude-code", state: "unavailable" } },
        { id: "acp/preflight/queued", stage: "planning", action: "acp_preflight_queued", status: "queued", created_at: "2026-11-10T08:30:05Z",
          details: { task_id: "preflight", adapter_id: "pi", target: "macos", node_id: "node-main" } },
        { id: "acp/preflight/started", stage: "planning", action: "acp_preflight_started", status: "running", created_at: "2026-11-10T08:30:06Z",
          details: { task_id: "preflight", adapter_id: "pi", target: "macos", node_id: "node-main" } },
        { id: "acp/preflight/finished", stage: "planning", action: "acp_preflight_finished", status: "succeeded", created_at: "2026-11-10T08:30:18Z",
          details: {
            task_id: "preflight", adapter_id: "pi", target: "macos", node_id: "node-main",
            summary: "Node.js is available. The requested SDK is missing.",
            evidence_ids: ["preflight-tools"],
            preflight_observation: {
              node: { status: "available", version: "24.1.0", observed_at: "2026-11-10T08:30:07Z", duration_ms: 40, probe_version: 1, error_code: null },
              xcrun: { status: "unsupported", version: null, observed_at: "2026-11-10T08:30:07Z", duration_ms: 41, probe_version: 1, error_code: null },
            },
          },
        },
        { id: "acp/trial/started", stage: "planning", action: "acp_source_trial_started", status: "running", created_at: "2026-11-10T08:30:50Z",
          details: { task_id: "trial", target: "macos", node_id: "node-main", source_trial_recipe: "compile-check" } },
        { id: "acp/trial/finished", stage: "planning", action: "acp_source_trial_finished", status: "failed", created_at: "2026-11-10T08:31:01Z",
          details: {
            task_id: "trial", target: "macos", node_id: "node-main", source_trial_recipe: "compile-check",
            source_trial_observation: { source_digest: "a".repeat(64), specification_digest: "b".repeat(64), exit_code: 7 },
          } },
        { id: "acp/recovery/started", stage: "dispatch", action: "acp_maintenance_started", status: "running", created_at: "2026-11-10T08:31:25Z",
          details: { task_id: "recovery", target: "macos", node_id: "node-main" } },
        { id: "acp/recovery/finished", stage: "dispatch", action: "acp_maintenance_finished", status: "succeeded", created_at: "2026-11-10T08:31:30Z",
          details: {
            task_id: "recovery", target: "macos", node_id: "node-main",
            maintenance_observation: { kind: "reclaim_cache", id: "build-cache", before_bytes: 1024, after_bytes: 4096 },
          } },
      ],
    },
  }));
  await page.goto(tenantURL(`/projects/${project.slug}/releases/${release.id}/builds/${build.number}`));
  await page.getByRole("tab", { name: "时间线", exact: true }).click();
  const timeline = page.getByRole("region", { name: "时间线", exact: true });
  await expect(timeline.getByRole("button", { name: /ACP 诊断排队/ })).toBeVisible();
  const completed = timeline.getByRole("button", { name: /ACP 诊断 成功 耗时 25 s$/ });
  await completed.press("Enter");
  await expect(completed).toHaveAttribute("aria-expanded", "true");
  await expect(completed.getByRole("img", { name: "成功", exact: true })).toBeVisible();
  await expect(timeline.getByText("codex", { exact: true })).toBeVisible();
  await expect(timeline.getByText("SDK version mismatch", { exact: true })).toBeVisible();
  await expect(timeline.getByText("log-1", { exact: true })).toBeVisible();

  await expect(timeline.getByRole("button", { name: /ACP 预检排队/ })).toBeVisible();
  const preflight = timeline.getByRole("button", { name: /ACP 预检 macos 成功 耗时 12 s$/ });
  await preflight.press("Enter");
  await expect(preflight).toHaveAttribute("aria-expanded", "true");
  await expect(timeline.getByText("node-main", { exact: true })).toBeVisible();
  await expect(timeline.locator(".build-timeline-detail").getByText("macos", { exact: true })).toBeVisible();
  await expect(timeline.getByText("preflight-tools", { exact: true })).toBeVisible();
  await expect(timeline.getByText("可用 · 24.1.0", { exact: true })).toBeVisible();
  await expect(timeline.getByText("不支持", { exact: true })).toBeVisible();

  await timeline.getByRole("button", { name: /ACP 源码试跑 macos 失败 耗时 11 s$/ }).press("Enter");
  await expect(timeline.getByRole("img", { name: "失败", exact: true })).toBeVisible();
  await expect(timeline.getByText("compile-check", { exact: true })).toBeVisible();
  await expect(timeline.getByText("7", { exact: true })).toBeVisible();
  await expect(timeline.getByText("a".repeat(64), { exact: true })).toBeVisible();

  await timeline.getByRole("button", { name: /ACP 节点恢复 macos 成功 耗时 5 s$/ }).press("Enter");
  await expect(timeline.getByText("build-cache", { exact: true })).toBeVisible();
  await expect(timeline.getByText("1.0 KiB", { exact: true })).toBeVisible();
  await expect(timeline.getByText("4.0 KiB", { exact: true })).toBeVisible();

  await timeline.getByRole("button", { name: /ACP 诊断结束/ }).click();
  await expect(timeline.getByRole("img", { name: "不可用", exact: true })).toBeVisible();
  await expect(timeline.getByText("claude-code", { exact: true })).toBeVisible();
  await expect(timeline.getByText("SDK version mismatch", { exact: true })).toHaveCount(0);
  await expect(timeline.getByText("工具探测", { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});
