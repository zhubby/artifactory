/**
 * [INPUT]: 依赖工作空间 HTTP 夹具和 Kubernetes 镜像构建器契约。
 * [OUTPUT]: 验证双模式、单 Pod 多平台合并日志、分页搜索、构建池编辑与回收后诊断。
 * [POS]: 通过模拟 API 验证镜像构建器交互。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import type { EditableImageBuilderPool, ImageBuilder, ImageBuilderDetail, ImageBuilderPage } from "../../src/lib/types";
import { fixtureAPI, openNavigation, workspaceId, workspaceURL } from "./fixtures";
import { chooseOption } from "./select-helpers";

test.use({ timezoneId: "Asia/Shanghai" });

const resource: ImageBuilder = {
  name: "image-8bb011babac947a5951595c6243e6343",
  namespace: "artifactory-image-builds",
  uid: "8bb011ba-bac9-47a5-9515-95c6243e6343",
  project_name: "Release Console",
  build_number: 128,
  target: "console-image",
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
const resourceLabel = "Release Console · 构建 #128 · console-image";
const response: ImageBuilderPage = {
  enabled: true, namespace: resource.namespace, items: [resource],
};
const detailPath = `**/api/v1/image-builders/${resource.name}?*`;
const podName = `${resource.name}-amd64`;
const detail: ImageBuilderDetail = {
  resource,
  pool: {
    status: "available",
    max_active: 12,
    max_per_project: 3,
    node_selector: { "workloads.example.test/image-builds": "enabled" },
    emulation_platforms: ["linux/arm64"],
    emulation_node_selector: { "workloads.example.test/qemu": "true" },
    resources: { buildkit: { cpu: "2", memory: "4Gi", ephemeral_storage: "20Gi" } },
  },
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
  await expect(page.getByRole("button", { name: "编辑镜像构建池" })).toHaveCount(0);
  const list = page.getByRole("list", { name: "镜像构建器" });
  const trigger = list.getByRole("button", { name: resourceLabel });
  await expect(trigger).toBeVisible();
  const poolTrigger = list.getByRole("button", { name: "查看镜像构建池 default" });
  await expect(poolTrigger).toBeVisible();
  await expect(trigger).toHaveText("Release Console");
  await expect(list.getByText("构建 #128 · console-image", { exact: true })).toBeVisible();
  const phase = list.getByRole("img", { name: "Building", exact: true });
  await expect(phase.locator(".status-label")).toHaveText("Building");
  await expect(phase.locator(".lucide-loader-circle")).toBeVisible();
  await expect(list).toContainText("linux/arm64");
  await expect(page.getByText(resource.namespace)).toHaveCount(0);
  await expect(list.getByText(resource.name)).toHaveCount(0);
  await expect(list.locator("time")).toHaveAttribute("datetime", resource.created_at!);
  await expect(list.locator("time")).toHaveText("2026年11月30日 20:00");
  await expect(list.getByRole("link")).toHaveCount(0);
  expect(detailReads).toBe(0);

  const search = page.getByPlaceholder("搜索项目、构建编号或目标");
  await search.fill("unknown");
  await expect(page.getByRole("heading", { name: "没有匹配的结果" })).toBeVisible();
  await page.getByRole("button", { name: "清除搜索" }).click();
  await expect(search).toHaveValue("");

  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  await page.screenshot({ path: testInfo.outputPath("image-builders.png") });
  // Pointer activation leaves focus on the detail trigger on supported platforms.
  await trigger.focus();
  await trigger.press("Enter");
  const dialog = page.getByRole("dialog", { name: "镜像构建详情" });
  await expect(dialog.getByText(resourceLabel, { exact: true })).toBeVisible();
  await expect(dialog.getByText(resource.namespace)).toHaveCount(0);
  await expect(dialog.getByText(resource.name, { exact: true })).toBeVisible();
  await expect(dialog.getByText(resource.uid, { exact: true })).toBeVisible();
  await expect(dialog.getByText("分平台构建", { exact: true })).toBeVisible();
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
  await poolTrigger.focus();
  await poolTrigger.press("Enter");
  const poolDialog = page.getByRole("dialog", { name: "镜像构建池配置" });
  const configuration = poolDialog.getByRole("region", { name: "镜像构建池配置" });
  await expect(configuration.getByRole("heading", { name: "镜像构建池 default" })).toBeInViewport();
  await expect(configuration.getByText("池内 Pod 并发上限")).toBeVisible();
  await expect(configuration.getByText("12", { exact: true })).toBeVisible();
  await expect(configuration.getByText("单项目 Pod 并发上限")).toBeVisible();
  await expect(configuration.getByText("3", { exact: true })).toBeVisible();
  await expect(configuration.getByText("workloads.example.test/image-builds=enabled")).toBeVisible();
  await expect(configuration.getByText("workloads.example.test/qemu=true")).toBeVisible();
  await expect(configuration.getByText("CPU 2", { exact: true })).toBeVisible();
  await expect(configuration.getByText("内存 4Gi", { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("image-builder-pool.png") });
  await page.keyboard.press("Escape");
  await expect(poolDialog).toHaveCount(0);
  await expect(poolTrigger).toBeFocused();
  expect(events.writes).toEqual([]);
});

test("saved logs and Pod diagnostics remain accessible after Pod cleanup", async ({ page }) => {
  await fixtureAPI(page, "viewer");
  const executionId = "8254be20-8454-4ec9-a44e-7060a0d1a804";
  await page.route("**/api/v1/image-builders", route => route.fulfill({ json: response }));
  await page.route(detailPath, route => route.fulfill({ json: {
    ...detail,
    pods: [],
    log_execution: { id: executionId, status: "failed" },
    pod_diagnostics: {
      complete: false,
      pods: [{
        uid: detail.pods[0].uid,
        name: podName,
        platform: "linux/amd64",
        node_name: "kube-worker-2",
        phase: "Failed",
        complete: false,
        containers: [{ name: "source", init: true, state: "terminated", reason: "Error", exit_code: 128 }],
        events: [{ reason: "FailedScheduling", count: 2, observed_at: "2026-11-30T12:00:12Z" }],
      }],
    },
  } }));
  let requests = 0;
  await page.route(`**/api/v1/image-executions/${executionId}/logs?*`, route => {
    expect(route.request().headers()["x-artifactory-workspace"]).toBe(workspaceId);
    expect(new URL(route.request().url()).searchParams.get("after")).toBe("0");
    requests++;
    return requests === 1
      ? route.fulfill({ status: 503, json: { error: "Log storage unavailable" } })
      : route.fulfill({ json: [
        { id: 1, platform: "linux/amd64", text: "AMD64 build output\n" },
        { id: 2, platform: "linux/arm64", text: "ARM64 build output\n" },
      ] });
  });
  await page.goto(workspaceURL("/image-builders"));
  await page.getByRole("button", { name: resourceLabel }).click();
  const dialog = page.getByRole("dialog", { name: "镜像构建详情" });
  await expect(dialog.getByText("当前没有关联 Pod。")).toBeVisible();
  expect(requests).toBe(0);
  await dialog.getByText("平台构建日志", { exact: true }).click();
  const logRegion = dialog.getByRole("region", { name: "镜像执行日志" });
  await expect(page.getByText("Log storage unavailable")).toBeVisible();
  await logRegion.getByRole("button", { name: "重试" }).click();
  const logs = logRegion.getByRole("log");
  await expect(logs).toContainText("AMD64 build output");
  await expect(logs).toContainText("ARM64 build output");
  await chooseOption(logRegion.getByRole("combobox", { name: "平台" }), "linux/arm64");
  await expect(logs).toContainText("ARM64 build output");
  await expect(logs).not.toContainText("AMD64 build output");

  await expect(dialog.getByText("Pod 诊断记录不完整。")).toBeVisible();
  await dialog.getByText(`linux/amd64 · ${podName}`, { exact: true }).click();
  await expect(dialog.getByText("kube-worker-2", { exact: true })).toBeVisible();
  await expect(dialog.getByText("FailedScheduling", { exact: true })).toBeVisible();
  await expect(dialog.getByText("2 次", { exact: true })).toBeVisible();
  await expect(dialog.getByText("128", { exact: true })).toBeVisible();
});

for (const locale of ["zh-CN", "en"] as const) test(`${locale}: single-node builds retain one multi-platform Pod and a combined log after cleanup`, async ({ page }) => {
  const events = await fixtureAPI(page, "viewer");
  await page.context().addCookies([{ name: "artifactory-locale", value: locale, url: "http://127.0.0.1" }]);
  const labels = locale === "zh-CN" ? {
    details: "镜像构建详情", build: "构建 #128", mode: "单节点多平台构建", multi: "多平台",
    logs: "平台构建日志", savedLogs: "镜像执行日志", platform: "平台", noPods: "当前没有关联 Pod。",
  } : {
    details: "Image build details", build: "Build #128", mode: "Single-node multi-platform build", multi: "Multi-platform",
    logs: "Platform build logs", savedLogs: "Image execution logs", platform: "Platform", noPods: "There are currently no associated Pods.",
  };
  const single: ImageBuilder = { ...resource, build_mode: "single_node", control_aggregation: true, phase: "Succeeded" };
  const multiPodName = `${resource.name}-multi`;
  const executionId = "single-node-execution";
  const archivedPod = {
    uid: detail.pods[0].uid, name: multiPodName, platform: "multi", node_name: "kube-worker-2",
    phase: "Succeeded", complete: true,
    containers: [{ name: "build", init: false, state: "terminated", reason: "Completed", exit_code: 0 }], events: [],
  };
  let cleaned = false;
  let detailReads = 0;
  await page.route("**/api/v1/image-builders", route => route.fulfill({ json: { ...response, items: [single] } }));
  await page.route(detailPath, route => {
    detailReads++;
    return route.fulfill({ json: {
      ...detail, resource: single,
      pods: cleaned ? [] : [{ ...detail.pods[0], name: multiPodName, platform: "multi", phase: "Succeeded", conditions: [], containers: [] }],
      log_execution: { id: executionId, status: "succeeded" },
      pod_diagnostics: { complete: true, pods: [archivedPod] },
    } satisfies ImageBuilderDetail });
  });
  let logReads = 0;
  await page.route(`**/api/v1/image-executions/${executionId}/logs?*`, route => {
    logReads++;
    expect(new URL(route.request().url()).searchParams.get("after")).toBe("0");
    return route.fulfill({ json: [
      { id: 1, platform: "multi", text: "linux/amd64 built and pushed\n" },
      { id: 2, platform: "multi", text: "linux/arm64 built and pushed\n" },
    ] });
  });
  await page.goto(workspaceURL("/image-builders"));
  const trigger = page.getByRole("button", { name: `Release Console · ${labels.build} · console-image` });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: labels.details });
  await expect(dialog.getByText(labels.mode, { exact: true })).toBeVisible();
  await expect(dialog.locator("article")).toHaveCount(1);
  await expect(dialog.getByRole("heading", { name: multiPodName, exact: true })).toBeVisible();
  await expect(dialog.locator("article")).toContainText(`${labels.multi} (linux/amd64 · linux/arm64)`);
  const diagnostics = dialog.locator("summary").filter({ hasText: multiPodName });
  await expect(diagnostics).toHaveText(`${labels.multi} (linux/amd64 · linux/arm64) · ${multiPodName}`);
  await diagnostics.click();
  await expect(dialog.getByText("Completed", { exact: true })).toBeVisible();
  await dialog.getByText(labels.logs, { exact: true }).click();
  const logRegion = dialog.getByRole("region", { name: labels.savedLogs });
  const expectedLog = `[${labels.multi}] linux/amd64 built and pushed\n[${labels.multi}] linux/arm64 built and pushed\n`;
  await expect(logRegion.getByRole("log")).toHaveText(expectedLog);
  await expect(logRegion.getByRole("log")).toHaveCount(1);
  await expect(logRegion.getByRole("combobox", { name: labels.platform })).toHaveCount(0);
  expect(logReads).toBe(1);
  const overflow = await dialog.locator("[data-modal-scroll]").evaluate(element => element.scrollWidth - element.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await page.keyboard.press("Escape");
  cleaned = true;
  await trigger.click();
  await expect(dialog.getByText(labels.noPods, { exact: true })).toBeVisible();
  await expect(dialog.locator("article")).toHaveCount(0);
  await expect(diagnostics).toContainText(`${labels.multi} (linux/amd64 · linux/arm64)`);
  await dialog.getByText(labels.logs, { exact: true }).click();
  await expect(logRegion.getByRole("log")).toHaveText(expectedLog);
  expect(logReads).toBe(2);
  expect(detailReads).toBe(2);
  expect(events.writes).toEqual([]);
});

test("image builds paginate after search and keep the last available page after refresh", async ({ page }) => {
  await fixtureAPI(page);
  const items = Array.from({ length: 13 }, (_, index) => ({
    ...resource,
    uid: `build-${index + 1}`,
    name: `image-${index + 1}`,
    project_name: index === 12 ? "Legacy Project" : "Release Console",
    build_number: index === 12 ? null : index + 101,
    target: index === 12 ? null : "console-image",
  }));
  let listItems = items;
  await page.route("**/api/v1/image-builders", route => route.fulfill({ json: { ...response, items: listItems } }));
  await page.goto(workspaceURL("/image-builders"));

  const list = page.getByRole("list", { name: "镜像构建器" });
  const pagination = page.getByRole("navigation", { name: "镜像构建分页" });
  const previous = pagination.getByRole("button", { name: "上一页" });
  const next = pagination.getByRole("button", { name: "下一页" });
  await expect(list.getByRole("listitem")).toHaveCount(12);
  await expect(pagination).toContainText("第 1 / 2 页");
  await expect(previous).toBeDisabled();
  await next.click();
  await expect(pagination).toContainText("第 2 / 2 页");
  await expect(next).toBeDisabled();
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect(list.getByRole("button", { name: "Legacy Project · 构建记录不可用" })).toBeVisible();

  const search = page.getByPlaceholder("搜索项目、构建编号或目标");
  await search.fill("#112");
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect(list).toContainText("构建 #112");
  await expect(pagination).toHaveCount(0);
  await search.fill("release console");
  await expect(list.getByRole("listitem")).toHaveCount(12);
  await search.fill("CONSOLE-IMAGE");
  await expect(list.getByRole("listitem")).toHaveCount(12);
  await search.clear();
  await expect(pagination).toContainText("第 1 / 2 页");

  await next.click();
  await previous.click();
  await expect(pagination).toContainText("第 1 / 2 页");
  await next.click();
  listItems = items.slice(0, 11);
  await page.getByRole("button", { name: "刷新", exact: true }).click();
  await expect(list.getByRole("listitem")).toHaveCount(11);
  await expect(pagination).toHaveCount(0);
});

test("Kubernetes read failures preserve available build, pool and Pod details", async ({ page }) => {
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
  await page.getByRole("button", { name: resourceLabel }).click();
  const dialog = page.getByRole("dialog", { name: "镜像构建详情" });
  await expect(dialog.getByText("暂时无法读取关联 Pod。")).toBeVisible();
  await expect(dialog.getByText("池内 Pod 并发上限")).toBeVisible();
  await expect(dialog.getByText(resource.uid, { exact: true })).toBeVisible();
  podResponse = { ...detail, pods: [], pool: { status: "unavailable" } };
  await dialog.getByRole("button", { name: "重试", exact: true }).click();
  await expect(dialog.getByText("当前没有关联 Pod。")).toBeVisible();
  await expect(dialog.getByText("暂时无法读取当前构建池配置。")).toBeVisible();
  podResponse = { ...detail, pods: [], pool: { status: "missing" } };
  await dialog.getByRole("button", { name: "重试", exact: true }).click();
  await expect(dialog.getByText("当前集群中找不到此构建池。")).toBeVisible();

  detailStatus = 404;
  await dialog.getByRole("button", { name: "刷新", exact: true }).click();
  await expect(page.getByText("resource not found")).toBeVisible();
  await expect(dialog.getByText(resource.uid, { exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");

  listResponse = { enabled: false, namespace: null, items: [] };
  await page.reload();
  await expect(page.getByRole("heading", { name: "镜像构建未启用" })).toBeVisible();
});

test("system administrator edits a builder pool before any build exists", async ({ page }) => {
  await fixtureAPI(page);
  const small = { cpu: "250m", memory: "512Mi", ephemeral_storage: "2Gi" };
  let pool: EditableImageBuilderPool = {
    name: "default",
    resource_version: "123",
    max_active: 2,
    max_per_project: 1,
    node_selector: {},
    emulation_platforms: [],
    emulation_node_selector: {},
    resources: { source: small, runner: small, buildkit: small, publisher: small },
  };
  await page.route("**/api/v1/image-builder-pools", route => route.fulfill({
    json: { can_edit: true, items: [pool, { ...pool, name: "large-builds" }] },
  }));
  await page.route("**/api/v1/image-builder-pools/default", async route => {
    expect(route.request().method()).toBe("PATCH");
    const resources = { ...pool.resources, source: { ...small, memory: "2Gi" } };
    expect(route.request().postDataJSON()).toEqual({
      resource_version: pool.resource_version, max_active: 3, max_per_project: 1, resources,
    });
    pool = { ...pool, resource_version: "124", max_active: 3, resources };
    await route.fulfill({ json: pool });
  });
  await page.goto(workspaceURL("/image-builders"));
  await expect(page.getByRole("heading", { name: "暂无镜像构建" })).toBeVisible();
  const openPools = page.getByRole("button", { name: "编辑镜像构建池" });
  await openPools.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "default", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "镜像构建池 default" })).toBeVisible();
  const memory = dialog.getByRole("group", { name: "源码准备", exact: true }).getByRole("textbox", { name: "内存" });
  await expect(memory).toHaveValue("512Mi");
  await memory.fill("2Gi");
  await dialog.getByRole("spinbutton", { name: "池内 Pod 并发上限" }).fill("3");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("操作成功", { exact: true })).toBeVisible();
  await openPools.click();
  await dialog.getByRole("button", { name: "default", exact: true }).click();
  await expect(memory).toHaveValue("2Gi");
  await expect(dialog.getByRole("spinbutton", { name: "池内 Pod 并发上限" })).toHaveValue("3");
});
