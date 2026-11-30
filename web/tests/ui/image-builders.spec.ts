/**
 * [INPUT]: 依赖租户 HTTP 夹具和镜像构建器 API 契约。
 * [OUTPUT]: 验证实例状态、构建链接、分页、恢复和页面宽度。
 * [POS]: 使用模拟 API 验证租户镜像构建器交互。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import type { ImageBuilder, ImageBuilderPage } from "../../src/lib/types";
import { fixtureAPI, openNavigation, project, release, tenantId, tenantURL } from "./fixtures";

const instance: ImageBuilder = {
  id: "8bb011ba-bac9-47a5-9515-95c6243e6343",
  image_name: "desktop-client",
  project_slug: project.slug,
  project_name: project.name,
  release_id: release.id,
  build_number: 128,
  operation: "build",
  pool: "default",
  platforms: ["linux/amd64", "linux/arm64"],
  status: "running",
  created_at: "2026-11-30T12:00:00Z",
  instance: {
    state: "present",
    name: "image-8bb011babac947a5951595c6243e6343",
    namespace: "artifactory-image-builds",
    phase: "building",
  },
};

test("tenant member can open and page through Kubernetes image executions", async ({ page }, testInfo) => {
  const events = await fixtureAPI(page, "viewer");
  await page.route("**/api/v1/image-builders*", async route => {
    expect(route.request().method()).toBe("GET");
    expect(route.request().headers()["x-artifactory-tenant"]).toBe(tenantId);
    const before = new URL(route.request().url()).searchParams.get("before");
    const data: ImageBuilderPage = before ? {
      enabled: true,
      items: [{ ...instance, id: "older", operation: "publish", status: "succeeded", instance: { state: "missing" } }],
      next_before: null,
    } : { enabled: true, items: [instance], next_before: "older-page" };
    if (before) expect(before).toBe("older-page");
    await route.fulfill({ json: data });
  });
  await page.goto(tenantURL("/"));
  await openNavigation(page);
  await page.locator(".sidebar").getByRole("link", { name: "镜像构建器", exact: true }).click();
  await expect(page).toHaveURL(tenantURL("/image-builders"));
  const list = page.getByRole("list", { name: "镜像构建器" });
  const details = list.getByRole("link", { name: `${project.name} · #128` });
  await expect(details).toHaveAttribute("href", tenantURL(`/projects/${project.slug}/releases/${release.id}/builds/128`));
  await expect(list).toContainText("构建中");
  await expect(list).toContainText("desktop-client");
  await expect(list).toContainText("linux/arm64");
  await expect(list).toContainText("artifactory-image-builds/image-8bb011babac947a5951595c6243e6343");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  await page.screenshot({ path: testInfo.outputPath("image-builders.png") });
  await page.getByRole("button", { name: "下一页" }).click();
  await expect(list).toContainText("镜像发布");
  await expect(list).toContainText("实例已不存在");
  await page.getByRole("button", { name: "上一页" }).click();
  await expect(list).toContainText("构建中");
  await details.click();
  await expect(page).toHaveURL(tenantURL(`/projects/${project.slug}/releases/${release.id}/builds/128`));
  expect(events.writes).toEqual([]);
});

test("image builders preserve history during Kubernetes failure and retry", async ({ page }) => {
  await fixtureAPI(page);
  let response: ImageBuilderPage = { enabled: true, items: [{ ...instance, instance: { state: "unavailable" } }], next_before: null };
  await page.route("**/api/v1/image-builders", route => route.fulfill({ json: response }));
  await page.goto(tenantURL("/image-builders"));
  await expect(page.getByText("暂时无法读取部分 Kubernetes 实例状态。")).toBeVisible();
  await expect(page.getByRole("link", { name: `${project.name} · #128` })).toBeVisible();
  response = { ...response, items: [instance] };
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await expect(page.getByRole("list", { name: "镜像构建器" })).toContainText("构建中");
  await expect(page.getByRole("button", { name: "重试", exact: true })).toHaveCount(0);
  response = { enabled: false, items: [], next_before: null };
  await page.reload();
  await expect(page.getByRole("heading", { name: "镜像构建未启用" })).toBeVisible();
});
