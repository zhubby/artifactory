/**
 * [INPUT]: 依赖 Playwright、slug 路由和工作空间 HTTP 夹具。
 * [OUTPUT]: 验证项目目录与概览深链接、浏览历史及工作空间请求隔离。
 * [POS]: 约束作用域导航与异步工作空间解析的回归入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { build, fixtureAPI, project, release, workspaceId } from "./fixtures";

const workspaceSlug = "build-team";
const projectSlug = "desktop-client";
const buildNumber = 128;
const home = `/workspaces/${workspaceSlug}`;
const projectURL = `${home}/projects/${projectSlug}`;
const buildURL = `${projectURL}/releases/${release.id}/builds/${buildNumber}`;
const workspace = {
  id: workspaceId,
  slug: workspaceSlug,
  name: "Build Team",
  role: "owner",
  owner_id: "user-main",
  status: "active",
  archived_at: null,
  created_at: "2026-11-15T00:00:00Z",
};

async function readableAPI(page: Parameters<typeof fixtureAPI>[0]) {
  await fixtureAPI(page);
  await page.route(`**/api/v1/workspaces/${workspaceSlug}`, (route) =>
    route.fulfill({ json: workspace }),
  );
  await page.route("**/api/v1/projects", (route) =>
    route.fulfill({ json: [{ ...project, slug: projectSlug }] }),
  );
  await page.route(`**/api/v1/projects/by-slug/${projectSlug}`, (route) =>
    route.fulfill({ json: { ...project, slug: projectSlug } }),
  );
  await page.route(
    `**/api/v1/projects/by-slug/${projectSlug}/builds/${buildNumber}`,
    (route) =>
      route.fulfill({
        json: { ...build, number: buildNumber, project_slug: projectSlug },
      }),
  );
  await page.route("**/api/v1/builds", (route) =>
    route.fulfill({
      json: [{ ...build, number: buildNumber, project_slug: projectSlug }],
    }),
  );
}

test("readable deep links retain UUID API authority and browser navigation", async ({
  page,
}, info) => {
  await readableAPI(page);
  const headers: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/api/v1/projects"))
      headers.push(request.headers()["x-artifactory-workspace"]);
  });
  await page.goto(`${home}/projects`);
  await page
    .locator(".project-card-title")
    .filter({ hasText: project.name })
    .click();
  await expect(page).toHaveURL(projectURL);
  await expect(
    page.getByRole("heading", { name: project.name, exact: true }),
  ).toBeVisible();
  await page.locator(`.dashboard-activity a[href="${buildURL}"]`).first().click();
  await expect(page).toHaveURL(buildURL);
  await expect(
    page.getByText(`构建 #${buildNumber}`, { exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("heading", { name: `构建 #${buildNumber}`, exact: true }),
  ).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(projectURL);
  await page.goForward();
  await expect(page).toHaveURL(buildURL);
  expect(headers.length).toBeGreaterThan(0);
  expect(headers.every((value) => value === workspaceId)).toBe(true);
  await page.screenshot({
    path: info.outputPath("readable-build-route.png"),
    fullPage: true,
  });
});

test("obsolete and malformed page routes return 404 without redirects", async ({
  request,
}) => {
  for (const path of [
    `/t/${workspaceId}`,
    "/tenants",
    `/tenants/${workspaceSlug}/projects`,
    "/builds/build-main",
    `${home}/builds/build-main`,
    `${projectURL}/builds/new`,
    `${projectURL}/builds/0`,
    `${projectURL}/builds/01`,
    `${projectURL}/builds/-1`,
    `${projectURL}/builds/9007199254740992`,
    `${home}/unknown`,
    `${home}/settings/tokens`,
    `${home}/settings/security`,
    `${projectURL}/settings/tokens`,
    `${projectURL}/settings/security`,
    "/workspaces/UPPERCASE",
  ]) {
    const response = await request.get(path, { maxRedirects: 0 });
    expect(response.status(), path).toBe(404);
  }
});

test("a delayed workspace lookup cannot send requests after switching workspaces", async ({
  page,
}) => {
  await readableAPI(page);
  const otherId = "22222222-2222-4222-8222-222222222222";
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started!: () => void;
  const lookup = new Promise<void>((resolve) => {
    started = resolve;
  });
  await page.route(`**/api/v1/workspaces/${workspaceSlug}`, async (route) => {
    started();
    await delayed;
    await route.fulfill({ json: workspace }).catch(() => undefined);
  });
  await page.route("**/api/v1/workspaces/beta-team", (route) =>
    route.fulfill({
      json: { ...workspace, id: otherId, slug: "beta-team", name: "Beta Team" },
    }),
  );
  await page.route("**/api/v1/workspace", (route) =>
    route.fulfill({
      json: {
        workspace: {
          ...workspace,
          id: otherId,
          slug: "beta-team",
          name: "Beta Team",
        },
        project_roles: { [project.id]: "admin" },
      },
    }),
  );
  const sent: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (
      path.startsWith("/api/v1/") &&
      !/^\/api\/v1\/(?:auth|workspaces|invitations|operations|notifications)(?:\/|$)/.test(path)
    )
      sent.push(request.headers()["x-artifactory-workspace"]);
  });
  await page.goto(home);
  await lookup;
  await page.evaluate(() =>
    window.history.pushState(null, "", "/workspaces/beta-team"),
  );
  await expect(page.getByRole("region", { name: "工作空间概览", exact: true })).toBeVisible();
  const finished = page.waitForResponse(`**/api/v1/workspaces/${workspaceSlug}`);
  release();
  await finished;
  // 等待旧响应读取完成并触发后续请求。
  await page.waitForTimeout(150);
  await expect(page).toHaveURL(/\/workspaces\/beta-team$/);
  expect(sent.length).toBeGreaterThan(0);
  expect(sent.every((id) => id === otherId)).toBe(true);
});
