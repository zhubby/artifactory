/**
 * [INPUT]: 依赖已成功的构建、草稿版本与制品核验接口夹具。
 * [OUTPUT]: 验证同摘要制品的独立核验、排队轮询、失败重试和行内时间线证据。
 * [POS]: 控制台候选制品核验的窄屏浏览器回归。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import type { ArtifactVerification } from "../../src/lib/build-activity";
import { artifact, build, fixtureAPI, project, release, tenantURL } from "./fixtures";

test("terminal build tracks equal digests by artifact ID and can retry a failed candidate", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await fixtureAPI(page);
  const second = { ...artifact, id: "artifact-second", path: "dist/Secondary.zip" };
  const finished = { ...build, status: "succeeded", artifacts: [artifact, second], finished_at: "2026-11-10T08:32:00Z" };
  const failed: ArtifactVerification = {
    id: "verification-main", artifact_id: artifact.id, target: artifact.target, sha256: artifact.sha256,
    rule: "identity-v1", run_id: "run-1", state: "failed", error: "Candidate digest mismatch",
    evidence: null, created_at: "2026-11-10T08:32:01Z", finished_at: "2026-11-10T08:32:04Z",
  };
  const queued: ArtifactVerification = {
    ...failed, run_id: "run-2", state: "queued", error: null,
    created_at: "2026-11-10T08:32:08Z", finished_at: null,
  };
  const verified: ArtifactVerification = {
    ...queued, state: "succeeded", evidence: { size: artifact.size }, finished_at: "2026-11-10T08:32:12Z",
  };
  let current: ArtifactVerification[] = [];
  let retries = 0;
  await page.route(`**/api/v1/projects/by-slug/${project.slug}/builds/${build.number}`, route => route.fulfill({ json: finished }));
  await page.route(`**/api/v1/builds/${build.id}/activity`, route => route.fulfill({
    json: {
      build_id: build.id, generated_at: "2026-11-10T08:32:15Z",
      source: null, truncated: false, events: [], planning: { runs: [], plans: [], events: [] },
      artifact_verification_rule: "identity-v1", artifact_verifications: current,
    },
  }));
  await page.route(`**/api/v1/builds/${build.id}/artifact-verifications/${failed.id}/retry`, route => {
    expect(route.request().method()).toBe("POST");
    retries++;
    current = [queued];
    return route.fulfill({ json: { run_id: queued.run_id } });
  });

  await page.goto(tenantURL(`/projects/${project.slug}/releases/${release.id}/builds/${build.number}`));
  await page.getByRole("tab", { name: "制品", exact: true }).click();
  const verification = page.getByRole("region", { name: "候选制品核验", exact: true });
  await expect(verification.getByRole("status")).toHaveText("等待调度制品核验。");
  current = [failed];
  await expect(verification.getByText("Candidate digest mismatch", { exact: true })).toBeVisible();
  await expect(verification.getByRole("status")).toHaveText("等待调度制品核验。");
  await verification.getByRole("button", { name: "重试核验 DesktopClient.zip" }).click();
  await expect(verification.getByRole("img", { name: "排队中", exact: true })).toBeVisible();
  expect(retries).toBe(1);
  current = [verified, {
    ...verified, id: "verification-second", run_id: "run-3", artifact_id: second.id,
    finished_at: "2026-11-10T08:32:14Z",
  }];
  await expect(verification.getByRole("img", { name: "成功", exact: true })).toHaveCount(2);
  await expect(verification.getByText("35.0 KiB", { exact: true })).toHaveCount(2);
  await expect(verification.getByRole("status")).toHaveCount(0);
  await expect(verification.getByText("Secondary.zip", { exact: true })).toBeVisible();
  await expect(verification.getByRole("button", { name: /重试核验/ })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await verification.screenshot({ path: testInfo.outputPath("artifact-verification.png") });

  await page.getByRole("tab", { name: "时间线", exact: true }).click();
  const timeline = page.getByRole("region", { name: "时间线", exact: true });
  await timeline.getByRole("button", { name: /候选制品核验 macos 成功 耗时 4 s$/ }).press("Enter");
  await expect(timeline.getByText(artifact.sha256, { exact: true })).toBeVisible();
  await expect(timeline.getByText("identity-v1", { exact: true })).toBeVisible();
});
