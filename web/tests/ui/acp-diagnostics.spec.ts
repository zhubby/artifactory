/**
 * [INPUT]: 依赖构建活动接口夹具和规划时间线。
 * [OUTPUT]: 验证诊断结果、状态图标和窄屏键盘交互。
 * [POS]: 构建详情中 ACP 诊断记录的浏览器回归。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { build, fixtureAPI, project, release, tenantURL } from "./fixtures";

test("build timeline shows ACP results and distinguishes unavailable diagnostics", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await fixtureAPI(page);
  const finished = { ...build, status: "failed", finished_at: "2026-11-10T08:32:00Z" };
  await page.route(`**/api/v1/projects/by-slug/${project.slug}/builds/${build.number}`, route => route.fulfill({ json: finished }));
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
      ],
    },
  }));
  await page.goto(tenantURL(`/projects/${project.slug}/releases/${release.id}/builds/${build.number}`));
  await page.getByRole("tab", { name: "时间线", exact: true }).click();
  const timeline = page.getByRole("region", { name: "时间线", exact: true });
  await expect(timeline.getByRole("button", { name: /^ACP 诊断排队/ })).toBeVisible();
  const completed = timeline.getByRole("button", { name: /^ACP 诊断 · .*25 s$/ });
  await completed.press("Enter");
  await expect(completed).toHaveAttribute("aria-pressed", "true");
  await expect(timeline.getByRole("img", { name: "成功", exact: true })).toBeVisible();
  await expect(timeline.getByText("codex", { exact: true })).toBeVisible();
  await expect(timeline.getByText("SDK version mismatch", { exact: true })).toBeVisible();
  await expect(timeline.getByText("log-1", { exact: true })).toBeVisible();

  await timeline.getByRole("button", { name: /^ACP 诊断结束/ }).click();
  await expect(timeline.getByRole("img", { name: "不可用", exact: true })).toBeVisible();
  await expect(timeline.getByText("claude-code", { exact: true })).toBeVisible();
  await expect(timeline.getByText("SDK version mismatch", { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});
