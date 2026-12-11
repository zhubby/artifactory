/**
 * [INPUT]: 依赖工作空间 HTTP 夹具和 Kubernetes 镜像构建器契约。
 * [OUTPUT]: 验证 ImageBuild 列表、Pod 详情、权限请求头、错误恢复与窄屏显示。
 * [POS]: 通过模拟 API 验证镜像构建器交互。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import type { ImageBuilder, ImageBuilderDetail, ImageBuilderPage } from "../../src/lib/types";
import { fixtureAPI, openNavigation, workspaceId, workspaceURL } from "./fixtures";

const resource: ImageBuilder = {
  name: "image-8bb011babac947a5951595c6243e6343",
  namespace: "artifactory-image-builds",
  uid: "8bb011ba-bac9-47a5-9515-95c6243e6343",
  created_at: "2026-11-30T12:00:00Z",
  deletion_timestamp: null,
  generation: 2,
  observed_generation: 2,
  phase: "Building",
  pool: "default",
  platforms: ["linux/amd64", "linux/arm64"],
  publish_only: false,
  allow_emulation: true,
  cancel_requested: false,
  timeout_seconds: 900,
};
const response: ImageBuilderPage = {
  enabled: true, namespace: resource.namespace, items: [resource],
};
const detailPath = `**/api/v1/image-builders/${resource.name}?*`;
const podName = `${resource.name}-amd64`;
const detail: ImageBuilderDetail = {
  resource,
  pods_available: true,
  pods: [{
    name: podName,
    uid: "7733f919-0f8a-4f11-bb1c-a646a4cd1121",
    platform: "linux/amd64",
    phase: "Pending",
    reason: null,
    node_name: "kube-worker-2",
    created_at: "2026-11-30T12:00:10Z",
    start_time: null,
    deletion_timestamp: null,
    conditions: [{
      type: "PodScheduled", status: "True", reason: null,
      last_transition_time: "2026-11-30T12:00:12Z",
    }],
    containers: [{
      name: "source",
      image: "registry.example.test/artifactory-source:0.2.3",
      init: true,
      ready: false,
      restart_count: 0,
      state: "waiting",
      reason: "ImagePullBackOff",
      exit_code: null,
      requests: { cpu: "250m" },
      limits: { memory: "512Mi" },
    }],
  }],
};

test("workspace member opens a Kubernetes ImageBuild and inspects its Pod", async ({ page }, testInfo) => {
  const events = await fixtureAPI(page, "viewer");
  await page.route("**/api/v1/image-builders", async route => {
    expect(route.request().method()).toBe("GET");
    expect(route.request().headers()["x-artifactory-workspace"]).toBe(workspaceId);
    await route.fulfill({ json: response });
  });
  let detailReads = 0;
  await page.route(detailPath, async route => {
    expect(route.request().method()).toBe("GET");
    expect(route.request().headers()["x-artifactory-workspace"]).toBe(workspaceId);
    expect(new URL(route.request().url()).searchParams.get("uid")).toBe(resource.uid);
    detailReads += 1;
    await route.fulfill({ json: detail });
  });
  await page.goto(workspaceURL("/"));
  await openNavigation(page);
  await page.locator(".sidebar").getByRole("link", { name: "镜像构建器", exact: true }).click();
  await expect(page).toHaveURL(workspaceURL("/image-builders"));
  const list = page.getByRole("list", { name: "镜像构建器" });
  const trigger = list.getByRole("button", { name: resource.name });
  await expect(trigger).toBeVisible();
  const phase = list.getByRole("img", { name: "Building", exact: true });
  await expect(phase.locator(".status-label")).toHaveText("Building");
  await expect(phase.locator(".lucide-loader-circle")).toBeVisible();
  await expect(list).toContainText("linux/arm64");
  await expect(page.getByText(resource.namespace, { exact: true })).toBeVisible();
  await expect(list.getByRole("link")).toHaveCount(0);
  expect(detailReads).toBe(0);

  const search = page.getByPlaceholder("搜索 ImageBuild 名称");
  await search.fill("unknown");
  await expect(page.getByRole("heading", { name: "没有匹配的结果" })).toBeVisible();
  await page.getByRole("button", { name: "清除搜索" }).click();
  await expect(search).toHaveValue("");

  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  await page.screenshot({ path: testInfo.outputPath("image-builders.png") });
  // Pointer activation leaves focus on the detail trigger on supported platforms.
  await trigger.focus();
  await trigger.press("Enter");
  const dialog = page.getByRole("dialog", { name: "ImageBuild 详情" });
  await expect(dialog.getByText(resource.uid, { exact: true })).toBeVisible();
  await expect(dialog.getByRole("heading", { name: podName })).toBeVisible();
  await expect(dialog.getByText("kube-worker-2", { exact: true })).toBeVisible();
  await expect(dialog.getByText("ImagePullBackOff", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("img", { name: "Pending", exact: true })).toBeVisible();
  await expect(dialog.getByRole("img", { name: "未就绪", exact: true })).toBeVisible();
  await expect(dialog.getByText("cpu 250m", { exact: true })).toBeVisible();
  await dialog.getByText("Pod 条件", { exact: true }).click();
  await expect(dialog.getByText("PodScheduled", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("img", { name: "True", exact: true })).toBeVisible();
  const body = dialog.locator("[data-modal-scroll]");
  const overflow = await body.evaluate(element => element.scrollWidth - element.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await page.screenshot({ path: testInfo.outputPath("image-builder-detail.png") });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  expect(detailReads).toBeGreaterThan(0);
  expect(events.writes).toEqual([]);
});

test("Kubernetes read failures allow separate list and Pod retries", async ({ page }) => {
  await fixtureAPI(page);
  let listStatus = 502;
  let listResponse = response;
  await page.route("**/api/v1/image-builders", route => route.fulfill({
    status: listStatus,
    json: listStatus === 200 ? listResponse : { error: "Kubernetes API unavailable" },
  }));
  let podResponse: ImageBuilderDetail = { ...detail, pods_available: false, pods: [] };
  let detailStatus = 200;
  await page.route(detailPath, route => route.fulfill({
    status: detailStatus,
    json: detailStatus === 200 ? podResponse : { error: "resource not found" },
  }));
  await page.goto(workspaceURL("/image-builders"));
  await expect(page.getByText("Kubernetes API unavailable")).toBeVisible();
  listStatus = 200;
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await page.getByRole("button", { name: resource.name }).click();
  const dialog = page.getByRole("dialog", { name: "ImageBuild 详情" });
  await expect(dialog.getByText("暂时无法读取关联 Pod。")).toBeVisible();
  await expect(dialog.getByText(resource.uid, { exact: true })).toBeVisible();
  podResponse = { ...detail, pods: [] };
  await dialog.getByRole("button", { name: "重试", exact: true }).click();
  await expect(dialog.getByText("当前没有关联 Pod。")).toBeVisible();

  detailStatus = 404;
  await dialog.getByRole("button", { name: "刷新", exact: true }).click();
  await expect(page.getByText("resource not found")).toBeVisible();
  await expect(dialog.getByText(resource.uid, { exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");

  listResponse = { enabled: false, namespace: null, items: [] };
  await page.reload();
  await expect(page.getByRole("heading", { name: "镜像构建未启用" })).toBeVisible();
});
