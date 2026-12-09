/**
 * [INPUT]: 依赖 Playwright、页面路由及测试夹具和共享 Select 交互助手。
 * [OUTPUT]: 验证交付页面与导航、目录行高、节点标题入口、设置弹窗和草稿保护。
 * [POS]: 使用模拟 API 的界面浏览器回归入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { chooseOption } from "./select-helpers";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { ImageArtifact } from "../../src/lib/types";
import {
  artifact,
  build,
  fixtureAPI,
  nodes,
  project,
  release,
  repositoryRefs,
  tenantURL,
  tenantId,
  tenantSlug,
  openPreferences,
  closePreferences,
  openNavigation,
} from "./fixtures";

const other = {
  ...project,
  id: "project-other",
  slug: "server-api",
  name: "Server API",
};

const betaTenant = {
  id: "22222222-2222-4222-8222-222222222222",
  slug: "beta-team",
  name: "Beta Team",
  role: "owner",
  owner_id: "user-main",
  status: "active",
  archived_at: null,
  created_at: "2026-11-15T00:00:00Z",
};

test("directories keep row heights stable and truncate long titles and subtitles", async ({ page }) => {
  await fixtureAPI(page);
  const repository = `https://git.example.com/${"production-workspace/".repeat(10)}desktop.git`;
  const hostname = `${"production-runner-".repeat(10)}mac`;
  const projectName = "Production Delivery".repeat(5);
  const nodeName = "Production Runner".repeat(6);
  const pool = { id: "pool-main", name: "Default pool", is_default: true, node_count: 2, online_count: 1 };
  const longPool = { ...pool, id: "production-native-node-pool-".repeat(6), name: "Production build pool".repeat(6), is_default: false };
  await page.route("**/api/v1/projects", route => route.fulfill({
    json: [{ ...project, name: projectName, repository_url: repository }, other],
  }));
  await page.route("**/api/v1/nodes?*", route => route.fulfill({
    json: [{ ...nodes[0], name: nodeName, acp_enabled: true, diagnostics: { ...nodes[0].diagnostics, hostname } }, nodes[1]],
  }));
  await page.route("**/api/v1/pools", route => route.fulfill({
    json: [pool, longPool],
  }));

  async function expectTruncated(selector: string, value: string) {
    const text = page.locator(selector).filter({ hasText: value });
    await expect(text).toHaveCSS("white-space", "nowrap");
    await expect(text).toHaveCSS("text-overflow", "ellipsis");
    expect(await text.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
  }

  async function expectEqualRowHeights(rows: Locator) {
    await expect(rows).toHaveCount(2);
    const heights = await rows.evaluateAll(items => items.map(item => item.getBoundingClientRect().height));
    expect(Math.abs(heights[0] - heights[1])).toBeLessThanOrEqual(1);
  }

  await page.goto(tenantURL("/projects"));
  const projectGrid = page.locator(".project-grid");
  await expect(projectGrid).toHaveClass(/is-list/);
  await expectEqualRowHeights(projectGrid.getByRole("article"));
  await expectTruncated(".project-card-title > span", projectName);
  await expectTruncated(".project-card-repository > span", repository);
  await expectTruncated(".project-feature-repo > span", repository);
  await expect(projectGrid.locator(".project-card-repository").filter({ hasText: repository })).toHaveAttribute("title", repository);
  await page.getByRole("button", { name: "卡片视图", exact: true }).click();
  await expect(projectGrid).not.toHaveClass(/is-list/);
  await expectTruncated(".project-card-title > span", projectName);
  await expectTruncated(".project-card-repository > span", repository);

  await page.goto(tenantURL("/nodes"));
  const nodeGrid = page.locator(".node-grid");
  const online = nodeGrid.getByRole("article", { name: nodeName });
  const offline = nodeGrid.getByRole("article", { name: nodes[1].name });
  const details = online.getByRole("button", { name: `查看 ${nodeName} 的详情`, exact: true });
  await expect(nodeGrid).toHaveClass(/is-list/);
  await expectEqualRowHeights(nodeGrid.getByRole("article"));
  await expectTruncated(".node-title > span", nodeName);
  await expectTruncated(".node-identity-line", hostname);
  await expect(online.locator(".node-status [data-appearance=dot]")).toHaveText("在线");
  await expect(offline.locator(".node-status [data-appearance=dot]")).toHaveText("离线");
  await expect(details).toHaveText(nodeName);
  await expect(online.locator(".node-agent-badge")).toHaveText("智能体");
  await expect(offline.locator(".node-agent-badge")).toHaveCount(0);
  await expect(online.locator(".lucide-eye")).toHaveCount(0);
  await details.focus();
  await expect(details.locator(".node-title-arrow")).toHaveCSS("opacity", "1");
  const status = (await online.locator(".node-status").boundingBox())!;
  const capacity = (await online.locator(".node-capacity").boundingBox())!;
  expect(status.y < capacity.y || status.x < capacity.x).toBe(true);
  expect((await online.getByRole("meter").boundingBox())?.width).toBeLessThanOrEqual(132);
  await details.click();
  const nodeDialog = page.getByRole("dialog", { name: new RegExp(nodeName) });
  await expect(nodeDialog).toBeVisible();
  await expect(nodeDialog.locator(".node-agent-badge")).toHaveText("智能体");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "卡片视图", exact: true }).click();
  await expect(nodeGrid).not.toHaveClass(/is-list/);
  await expect(online.locator(".node-agent-badge")).toHaveText("智能体");
  await expectTruncated(".node-identity-line", hostname);

  await page.goto(tenantURL("/pools"));
  const poolGrid = page.locator(".node-pool-grid");
  await expect(poolGrid).toHaveClass(/is-list/);
  await expectEqualRowHeights(poolGrid.getByRole("article"));
  await expectTruncated(".node-pool-card h2", longPool.name);
  await expectTruncated(".node-pool-card p", longPool.id);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});

async function otherTenantAPI(page: Page) {
  const currentTenant = { ...betaTenant, id: tenantId, slug: tenantSlug, name: "Build Team" };
  await page.route("**/api/v1/tenants", route => route.fulfill({ json: [currentTenant, betaTenant] }));
  await page.route("**/api/v1/tenants/beta-team", route => route.fulfill({ json: betaTenant }));
  await page.route("**/api/v1/tenant", route => route.fulfill({ json: {
    tenant: route.request().headers()["x-artifactory-tenant"] === betaTenant.id ? betaTenant : currentTenant,
    project_roles: { [project.id]: "admin" },
  } }));
}

test("tenant and project sidebars group business and settings links within their own scope", async ({ page }, info) => {
  const events = await fixtureAPI(page);
  const sidebar = page.locator(".sidebar");
  const tenantLabels = ["概览", "项目", "原生节点", "节点池", "镜像构建器", "智能体供应商", "Emissary", "基本信息", "成员与邀请", "签名管理", "通知集成", "Git 凭据", "镜像凭据", "对象存储凭据", "访问令牌", "审计记录", "归档与删除"];
  const projectLabels = ["项目概览", "版本", "构建", "原生制品", "镜像", "基本信息", "成员与邀请", "资源", "凭据", "签名", "通知集成", "归档与删除"];
  for (const [path, labels, active] of [
    ["/", tenantLabels, "概览"],
    ["/projects", tenantLabels, "项目"],
    ["/nodes", tenantLabels, "原生节点"],
    ["/pools", tenantLabels, "节点池"],
    ["/image-builders", tenantLabels, "镜像构建器"],
    ["/projects/desktop-client", projectLabels, "项目概览"],
    [`/projects/desktop-client/releases/${release.id}/builds/128`, projectLabels, "版本"],
  ] as const) {
    await page.goto(tenantURL(path));
    await expect(page.locator(".workspace-breadcrumb > .space-selector.tenant")).toBeVisible();
    await openNavigation(page);
    await expect(sidebar.locator(".space-selector.tenant")).toHaveCount(0);
    await expect(sidebar.locator(".nav-item")).toHaveText([...labels]);
    await expect(sidebar.locator('[aria-current="page"]')).toHaveText(active);
    await expect(sidebar.locator(".space-selector.project")).toHaveCount(path.startsWith("/projects/") ? 1 : 0);
    if (path === "/") {
      await expect(sidebar.getByRole("group", { name: "构建基础设施" }).getByRole("link"))
        .toHaveText(["原生节点", "节点池", "镜像构建器", "智能体供应商", "Emissary"]);
      await sidebar.screenshot({ path: info.outputPath("workspace-sidebar.png"), style: "nextjs-portal { visibility: hidden }" });
    }
    if (path === "/projects/desktop-client") {
      await expect(sidebar.getByRole("group", { name: "配置与集成" }).getByRole("link"))
        .toHaveText(["资源", "凭据", "签名", "通知集成"]);
      await expect(sidebar.getByRole("group", { name: "构建与交付" }).getByRole("link"))
        .toHaveText(["构建", "原生制品", "镜像"]);
      await sidebar.screenshot({ path: info.outputPath("project-sidebar.png"), style: "nextjs-portal { visibility: hidden }" });
    }
    if (path.startsWith("/projects/")) {
      await expect(sidebar.locator(".sidebar-back")).toHaveText("返回工作空间工作台");
      await expect(sidebar.locator(".sidebar-back")).toHaveAttribute("href", tenantURL("/projects"));
      const selector = sidebar.locator(".space-selector.project");
      await selector.locator("summary").click();
      await expect(selector.locator("a:not(.space-option)")).toHaveCount(0);
      await page.keyboard.press("Escape");
    }
  }
  expect(events.writes).toEqual([]);
});

test("project sidebar opens scoped builds, native artifacts and images for readers", async ({ page }) => {
  const events = await fixtureAPI(page, "viewer");
  const image: ImageArtifact = {
    id: "image-main",
    name: "Desktop Client Runtime",
    target: "container",
    repository: "desktop-client/runtime",
    digest: `sha256:${"a".repeat(64)}`,
    platforms: [{ platform: "linux/amd64", digest: `sha256:${"b".repeat(64)}` }],
    release_id: release.id,
    release_version: release.version,
    project_id: project.id,
    project_slug: project.slug,
    build_number: 127,
    created_at: artifact.created_at,
  };
  await page.route(`**/api/v1/images?project_id=${project.id}`, route => route.fulfill({ json: [image] }));
  const requests = new Set<string>();
  page.on("request", request => {
    const url = new URL(request.url());
    if (["/api/v1/builds", "/api/v1/artifacts", "/api/v1/images"].includes(url.pathname)) {
      requests.add(url.pathname + url.search);
    }
  });
  const home = tenantURL(`/projects/${project.slug}`);
  await page.goto(home);
  const sidebar = page.locator(".sidebar");
  await openNavigation(page);
  await sidebar.getByRole("link", { name: "构建", exact: true }).click();
  await expect(page).toHaveURL(`${home}/builds`);
  await expect(page.getByRole("heading", { name: "构建", level: 1, exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: `查看构建 ${build.number}` })).toHaveAttribute(
    "href", `${home}/releases/${build.release_id}/builds/${build.number}`,
  );
  await openNavigation(page);
  await expect(sidebar.getByRole("link", { name: "构建", exact: true })).toHaveAttribute("aria-current", "page");
  await sidebar.getByRole("link", { name: "原生制品", exact: true }).click();
  await expect(page).toHaveURL(`${home}/artifacts`);
  await expect(page.getByRole("heading", { name: "原生制品", level: 1, exact: true })).toBeVisible();
  await expect(page.getByText(artifact.path.split("/").at(-1)!, { exact: true })).toBeVisible();
  expect(requests.has(`/api/v1/images?project_id=${project.id}`)).toBe(false);
  await expect(page.locator(".delivery-image-table")).toHaveCount(0);
  await openNavigation(page);
  await expect(sidebar.getByRole("link", { name: "原生制品", exact: true })).toHaveAttribute("aria-current", "page");
  await sidebar.getByRole("link", { name: "镜像", exact: true }).click();
  await expect(page).toHaveURL(`${home}/images`);
  await expect(page.getByRole("heading", { name: "镜像", level: 1, exact: true })).toBeVisible();
  await expect(page.locator(".delivery-artifact-table")).toHaveCount(0);
  const images = page.locator(".delivery-image-table");
  const imageRow = images.getByRole("row", { name: new RegExp(image.name) });
  await expect(imageRow).toBeVisible();
  await expect(imageRow.getByRole("link", { name: `#${image.build_number}`, exact: true })).toHaveAttribute(
    "href", `${home}/releases/${image.release_id}/builds/${image.build_number}`,
  );
  await openNavigation(page);
  await expect(sidebar.getByRole("link", { name: "镜像", exact: true })).toHaveAttribute("aria-current", "page");
  expect(requests).toEqual(new Set(["builds", "artifacts", "images"].map(kind => `/api/v1/${kind}?project_id=${project.id}`)));
  expect(events.writes).toEqual([]);
});

test("build history pairs readable labels with distinct status icons", async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 740 });
  await fixtureAPI(page);
  const statuses = [
    ["running", "执行中"],
    ["canceled", "已取消"],
    ["failed", "失败"],
    ["queued", "排队中"],
    ["succeeded", "成功"],
  ] as const;
  await page.route(`**/api/v1/builds?project_id=${project.id}`, route => route.fulfill({
    json: statuses.map(([status], index) => ({
      ...build,
      id: `build-${status}`,
      number: build.number - index,
      status,
    })),
  }));
  await page.goto(tenantURL(`/projects/${project.slug}/builds`));
  const table = page.locator(".delivery-build-table");
  const shapes = new Set<string>();
  for (const [, name] of statuses) {
    const indicator = table.getByRole("img", { name, exact: true });
    await expect(indicator).toBeVisible();
    await expect(indicator).toHaveAttribute("title", name);
    await expect(indicator.locator(".status-label")).toHaveText(name);
    expect(await indicator.locator(".status-label").evaluate(label => label.scrollWidth <= label.clientWidth + 1)).toBe(true);
    shapes.add(await indicator.locator("svg").innerHTML());
  }
  expect(shapes.size).toBe(statuses.length);
  const running = table.getByRole("img", { name: "执行中", exact: true }).locator("svg");
  await expect(running).toHaveCSS("animation-name", "none");
  await running.scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  await table.screenshot({ path: info.outputPath("build-status-labels.png") });
});

test("settings keep the full sidebar and select the canonical link for aliases", async ({ page }) => {
  test.setTimeout(120000);
  const events = await fixtureAPI(page);
  const tenantSections = ["ai", "emissary", "general", "members", "signing", "integrations", "credentials", "image-credentials", "storage-credentials", "tokens", "audit", "lifecycle"];
  const projectSections = ["general", "members", "resources", "credentials", "signing", "integrations", "lifecycle"];
  for (const [scope, sections] of [["", tenantSections], ["/projects/desktop-client", projectSections]] as const) {
    const aliases = scope ? [["acp", "resources"]] : [["security", "tokens"], ["resources", "ai"], ["acp", "ai"]];
    for (const [section, canonical] of [["", "general"], ...sections.map(value => [value, value]), ...aliases]) {
      const path = `${scope}/settings${section ? `/${section}` : ""}`;
      await page.goto(tenantURL(path));
      const content = page.locator(`.management-content[data-settings-section="${canonical}"]`);
      await expect(content).toBeVisible();
      const { leftGap, rightGap, overflow } = await content.evaluate(element => {
        const body = element.getBoundingClientRect();
        const title = element.previousElementSibling!.getBoundingClientRect();
        return {
          leftGap: Math.abs(body.left - title.left),
          rightGap: Math.abs(body.right - title.right),
          overflow: document.documentElement.scrollWidth - innerWidth,
        };
      });
      expect(leftGap, path).toBeLessThanOrEqual(1);
      expect(rightGap, path).toBeLessThanOrEqual(1);
      expect(overflow, path).toBeLessThanOrEqual(1);
      await openNavigation(page);
      const sidebar = page.locator(".sidebar");
      const navigation = sidebar.getByRole("navigation", { name: scope ? "项目" : "工作空间", exact: true });
      await expect(navigation).toBeVisible();
      const hrefs = await navigation.locator('a[href*="/settings/"]').evaluateAll(links => links.map(link => link.getAttribute("href")));
      expect(hrefs).toEqual(sections.map(value => tenantURL(`${scope}/settings/${value}`)));
      await expect(sidebar.locator('[aria-current="page"]')).toHaveCount(1);
      const current = navigation.locator('[aria-current="page"]');
      await expect(current).toHaveAttribute("href", tenantURL(`${scope}/settings/${canonical}`));
      await expect(current).toBeInViewport();
      await expect(navigation.getByRole("link", { name: scope ? "项目概览" : "概览", exact: true })).toBeVisible();
      await expect(page.locator(".management-tabs")).toHaveCount(0);
      await expect(content.locator("nav")).toHaveCount(0);
      await expect(page).toHaveURL(tenantURL(path));
      if (scope) {
        await expect(navigation.getByRole("link", { name: "资源", exact: true })).toBeVisible();
        await expect(navigation.getByRole("link", { name: "凭据", exact: true })).toBeVisible();
        await expect(navigation.getByRole("link", { name: "签名", exact: true })).toBeVisible();
      } else {
        await expect(navigation.getByRole("link", { name: "签名管理", exact: true })).toBeVisible();
      }
    }
    await page.locator(".sidebar").getByRole("link", { name: scope ? "项目概览" : "概览", exact: true }).click();
    await expect(page).toHaveURL(tenantURL(scope || "/"));
    await expect(page.locator(".workspace")).not.toHaveAttribute("inert", "");
  }
  expect(events.writes).toEqual([]);
});

test("workspace and project settings display saved values and fit inside the edit dialog", async ({ page }, info) => {
  const events = await fixtureAPI(page);
  const width = info.project.name === "desktop" ? 1280 : info.project.name === "tablet" ? 820 : 320;
  for (const projectScope of [false, true]) {
    const path = projectScope ? `/projects/${project.slug}/settings/general` : "/settings/general";
    const original = projectScope ? project.name : "Build Team";
    await page.goto(tenantURL(path));
    const content = page.locator(".management-content");
    const editName = projectScope ? "修改基本信息" : "修改工作空间资料";
    const edit = content.getByRole("button", { name: editName, exact: true });
    await expect(content.locator("form")).toHaveCount(0);
    await expect(content.getByText(original, { exact: true })).toBeVisible();
    await edit.click();
    const editor = page.getByRole("dialog", { name: editName, exact: true });
    const name = editor.locator('input[name="name"]');
    const save = editor.getByRole("button", { name: "保存", exact: true });
    const cancel = editor.getByRole("button", { name: "取消", exact: true });
    await expect(name).toHaveValue(original);
    await name.fill("Unsaved layout verification");
    for (const height of [1000, 600]) {
      await page.setViewportSize({ width, height });
      await save.scrollIntoViewIfNeeded();
      await expect(save).toBeInViewport({ ratio: 1 });
      await expect(cancel).toBeInViewport({ ratio: 1 });
      const geometry = await save.evaluate(element => {
        const content = element.closest('[role="dialog"], .management-content')!.getBoundingClientRect();
        const action = element.getBoundingClientRect();
        return {
          rightGap: content.right - action.right,
          bottomGap: innerHeight - action.bottom,
          overflow: document.documentElement.scrollWidth - innerWidth,
        };
      });
      expect(geometry.rightGap, path).toBeGreaterThanOrEqual(-1);
      expect(geometry.rightGap, path).toBeLessThanOrEqual(32);
      expect(geometry.bottomGap, path).toBeGreaterThanOrEqual(-1);
      expect(geometry.overflow, path).toBeLessThanOrEqual(1);
    }
    const saveBounds = (await save.boundingBox())!;
    const cancelBounds = (await cancel.boundingBox())!;
    expect(cancelBounds.y, path).toBeCloseTo(saveBounds.y, 0);
    expect(cancelBounds.x + cancelBounds.width, path).toBeLessThanOrEqual(saveBounds.x);
    await cancel.click();
    await page.getByRole("alertdialog", { name: "未保存的修改" })
      .getByRole("button", { name: "放弃修改", exact: true }).click();
    await expect(editor).toHaveCount(0);
    await expect(edit).toBeFocused();
    await expect(content.getByText(original, { exact: true })).toBeVisible();
    await expect(page).toHaveURL(tenantURL(path));
  }
  expect(events.writes).toEqual([]);
});

test("a long credential dialog keeps its last choice and actions reachable", async ({ page }, info) => {
  const events = await fixtureAPI(page);
  const width = info.project.name === "desktop" ? 1280 : info.project.name === "tablet" ? 820 : 375;
  await page.setViewportSize({ width, height: 665 });
  const credentials = Array.from({ length: 8 }, (_, index) => ({
    id: `credential-${index}`,
    name: `Build server ${index}`,
    kind: "https",
    source_origin: `https://git-${index}.example.com`,
  }));
  await page.route("**/api/v1/credentials", route => route.fulfill({ json: credentials }));
  const lastCredential = credentials.at(-1)!;
  await page.route(`**/api/v1/projects/by-slug/${project.slug}`, route => route.fulfill({
    json: { ...project, credential_id: null, source_credentials: [{ credential_id: lastCredential.id }] },
  }));
  await page.goto(tenantURL(`/projects/${project.slug}/settings/credentials`));
  const edit = page.getByRole("button", { name: "修改 Git 凭据授权", exact: true });
  const editor = page.getByRole("dialog", { name: "修改 Git 凭据授权", exact: true });
  await edit.click();
  const lastChoice = editor.getByRole("checkbox", { name: new RegExp(lastCredential.name) });
  const save = editor.getByRole("button", { name: "保存", exact: true });
  const cancel = editor.getByRole("button", { name: "取消", exact: true });
  await expect(lastChoice).toBeChecked();
  await lastChoice.uncheck();
  await lastChoice.focus();
  await expect(lastChoice).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(cancel).toBeFocused();
  await expect(cancel).toBeInViewport({ ratio: 1 });
  await expect(save).toBeInViewport({ ratio: 1 });
  const choice = (await lastChoice.boundingBox())!;
  const footer = (await editor.locator(".form-footer").boundingBox())!;
  expect(choice.y + choice.height).toBeLessThanOrEqual(footer.y + 1);
  await cancel.click();
  await page.getByRole("alertdialog", { name: "未保存的修改", exact: true }).getByRole("button", { name: "放弃修改", exact: true }).click();
  await expect(editor).toBeHidden();
  await expect(edit).toBeFocused();
  await edit.click();
  await expect(lastChoice).toBeChecked();
  expect(events.writes).toEqual([]);
});

test("ordinary members retain tokens while project settings require effective administrator access", async ({ page }) => {
  await fixtureAPI(page, "viewer");
  await page.goto(tenantURL("/"));
  await openNavigation(page);
  const sidebar = page.locator(".sidebar");
  await expect(sidebar.getByRole("link", { name: "访问令牌", exact: true })).toHaveAttribute("href", tenantURL("/settings/tokens"));
  await expect(sidebar.getByRole("link", { name: "基本信息", exact: true })).toHaveCount(0);
  await sidebar.getByRole("link", { name: "访问令牌", exact: true }).click();
  await expect(page).toHaveURL(tenantURL("/settings/tokens"));
  await expect(page.getByRole("button", { name: "打开个人安全设置", exact: true })).toBeEnabled();
  await openNavigation(page);
  const navigation = sidebar.getByRole("navigation", { name: "工作空间", exact: true });
  await expect(navigation.locator('a[href*="/settings/"]')).toHaveText(["访问令牌"]);
  await page.goto(tenantURL("/settings"));
  await openNavigation(page);
  await expect(navigation.locator('[aria-current="page"]')).toHaveAttribute("href", tenantURL("/settings/tokens"));
  await page.goto(tenantURL("/projects/desktop-client"));
  await openNavigation(page);
  await expect(sidebar.locator('a[href*="/settings/"]')).toHaveCount(0);
  await expect(sidebar.getByRole("link", { name: "访问令牌", exact: true })).toHaveCount(0);
  await expect(sidebar.getByRole("link", { name: "原生节点", exact: true })).toHaveCount(0);
  await page.route("**/api/v1/tenant", route => route.fulfill({ json: {
    tenant: { ...betaTenant, id: tenantId, slug: tenantSlug, name: "Build Team", role: "member" },
    project_roles: { [project.id]: "admin" },
  } }));
  await page.route("**/api/v1/projects", route => route.fulfill({ json: [{ ...project, effective_role: "admin" }] }));
  await page.route("**/api/v1/projects/by-slug/desktop-client", route => route.fulfill({ json: { ...project, effective_role: "admin" } }));
  await page.reload();
  await openNavigation(page);
  await expect(sidebar.getByRole("link", { name: "基本信息", exact: true })).toHaveAttribute("href", tenantURL("/projects/desktop-client/settings/general"));
  await expect(sidebar.getByRole("link", { name: "访问令牌", exact: true })).toHaveCount(0);
});

test("the topbar tenant selector resets every workspace scope and is keyboard accessible", async ({ page }) => {
  const events = await fixtureAPI(page);
  await otherTenantAPI(page);
  for (const path of ["/", "/nodes", "/settings/signing", "/projects/desktop-client/builds", "/projects/desktop-client/settings/resources"]) {
    await page.goto(tenantURL(path));
    const selector = page.locator(".workspace-breadcrumb > .space-selector.tenant");
    await expect(selector).toBeVisible();
    await expect(page.locator(".sidebar .space-selector.tenant")).toHaveCount(0);
    await selector.locator("summary").focus();
    await page.keyboard.press("Enter");
    const search = selector.getByRole("textbox", { name: "搜索工作空间", exact: true });
    await expect(search).toBeFocused();
    const options = selector.locator(".space-option");
    await expect(options).toHaveCount(2);
    await expect(options.locator(".status")).toHaveCount(0);
    await expect(options.filter({ hasText: "Build Team" })).toHaveAttribute("aria-current", "true");
    await expect(options.getByRole("img")).toHaveCount(0);
    await search.fill("Beta");
    await expect(selector.locator(".space-option")).toHaveCount(1);
    await expect(selector.getByRole("link", { name: "查看全部工作空间", exact: true })).toHaveAttribute("href", "/tenants");
    await expect(selector.locator('a[href*="/settings"]')).toHaveCount(0);
    await search.press("ArrowDown");
    await expect(selector.locator(".space-option")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(tenantURL("/projects", betaTenant.slug));
    await expect(page.getByRole("heading", { name: "项目", exact: true, level: 1 })).toBeVisible();
    await expect(page.locator(".space-selector.project")).toHaveCount(0);
  }
  expect(events.writes).toEqual([]);
});

test("workspace editing prevents accidental discard before switching tenants", async ({ page }) => {
  const events = await fixtureAPI(page);
  await otherTenantAPI(page);
  const settings = tenantURL("/settings/general");
  await page.goto(settings);
  const edit = page.getByRole("button", { name: "修改工作空间资料", exact: true });
  await edit.click();
  const editor = page.getByRole("dialog", { name: "修改工作空间资料" });
  const draft = editor.locator('input[name="name"]');
  await draft.fill("Keep this workspace draft");
  for (const accept of [false, true]) {
    await editor.getByRole("button", { name: "取消", exact: true }).click();
    await page.getByRole("alertdialog", { name: "未保存的修改" })
      .getByRole("button", { name: accept ? "放弃修改" : "继续编辑", exact: true }).click();
    if (!accept) {
      await expect(page).toHaveURL(settings);
      await expect(draft).toHaveValue("Keep this workspace draft");
    }
  }
  await expect(edit).toBeFocused();
  const selector = page.locator(".space-selector.tenant");
  const search = selector.getByRole("textbox");
  await selector.locator("summary").click();
  await search.fill("Beta");
  await selector.locator(".space-option").filter({ hasText: "Beta Team" }).click();
  await expect(page).toHaveURL(tenantURL("/projects", betaTenant.slug));
  await expect(page.locator(".workspace")).not.toHaveAttribute("inert", "");
  expect(events.writes).toEqual([]);
});

test("searchable project switch preserves lists and handles legacy creation links", async ({
  page,
}) => {
  await fixtureAPI(page);
  await page.route("**/api/v1/projects", (route) =>
    route.fulfill({ json: [project, other] }),
  );
  await page.route("**/api/v1/projects/by-slug/server-api", (route) =>
    route.fulfill({ json: other }),
  );
  await page.route("**/api/v1/projects/project-other/refs", (route) =>
    route.fulfill({ json: repositoryRefs }),
  );
  for (const section of [
    "builds",
    "artifacts",
    "images",
    "releases",
    "builds/128",
    "releases/new",
    "settings",
  ]) {
    await page.goto(tenantURL(`/projects/desktop-client/${section}`));
    if (section === "releases/new") {
      await expect(page).toHaveURL(tenantURL("/projects/desktop-client/releases"));
      await expect(page.getByRole("button", { name: "新建版本", exact: true })).toBeVisible();
      await expect(page.getByRole("dialog", { name: "新建版本", exact: true })).toHaveCount(0);
    }
    if (page.viewportSize()!.width < 1024) {
      await page.getByRole("button", { name: "打开导航", exact: true }).click();
    }
    await page.locator(".space-selector.project summary").click();
    const options = page.locator(".space-selector.project .space-option");
    await expect(options).toHaveCount(2);
    await expect(options.getByRole("img")).toHaveCount(0);
    await expect(options.filter({ hasText: project.name })).toHaveAttribute("aria-current", "true");
    const search = page.getByRole("textbox", { name: "搜索项目", exact: true });
    await expect(search).toBeFocused();
    await search.fill("Server");
    await expect(options).toHaveCount(1);
    await page.keyboard.press("ArrowDown");
    await expect(options).toBeFocused();
    await page.keyboard.press("Enter");
    const target = section === "releases/new" ? "/releases" : ["builds", "artifacts", "images", "releases"].includes(section)
      ? `/${section}`
      : "";
    await expect(page).toHaveURL(tenantURL(`/projects/server-api${target}`));
    await expect(page.locator(".space-selector.project summary")).toContainText(
      "Server API",
    );
  }
});

test("personal overlay preserves the current settings page while profile writes are account scoped", async ({
  page,
}) => {
  await fixtureAPI(page);
  let account = { id: "user-main", username: "alex", display_name: "Alex" };
  const headers: Record<string, string>[] = [];
  await page.route("**/api/v1/auth/me", (route) => {
    headers.push(route.request().headers());
    if (route.request().method() === "PATCH")
      account = { ...account, ...route.request().postDataJSON() };
    return route.fulfill({ json: account });
  });
  await page.goto(tenantURL("/settings/general"));
  const workspaceDetails = page.locator(".management-content").getByText("Build Team", { exact: true });
  await expect(workspaceDetails).toBeVisible();
  await page.locator(".account-trigger").click();
  const menu = page.getByRole("menu", { name: "个人菜单", exact: true });
  await expect(menu.getByRole("menuitem")).toHaveText(["个人设置", "退出登录"]);
  await expect(
    menu.getByRole("menuitem", { name: "个人设置", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  const sections = page.getByRole("navigation", {
    name: "个人设置分区",
    exact: true,
  });
  await expect(sections.getByRole("button")).toHaveText([
    "个人信息",
    "安全",
    "偏好",
    "通知",
  ]);
  await expect(
    sections.getByRole("button", { name: "个人信息", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("textbox", { name: /^用户名/ })).toHaveAttribute(
    "readonly",
    "",
  );
  await page
    .getByRole("textbox", { name: "显示名称", exact: true })
    .fill("Alex Chen");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.locator('[data-notify][data-kind="success"]')).toContainText("修改已保存");
  await page.keyboard.press("Escape");
  await expect(workspaceDetails).toBeVisible();
  await expect(page.locator(".account-trigger")).toContainText("Alex Chen");
  await openPreferences(page);
  await chooseOption(page.getByRole("combobox", { name: "界面语言", exact: true }), "en");
  await chooseOption(page.getByRole("combobox", { name: "Theme", exact: true }), "light");
  await closePreferences(page);
  await expect(workspaceDetails).toBeVisible();
  expect(headers.every((value) => !value["x-artifactory-tenant"])).toBe(true);
});

test("personal settings keep a fixed height while long content scrolls", async ({ page }) => {
  await fixtureAPI(page);
  await page.setViewportSize({ width: page.viewportSize()!.width, height: 560 });
  await page.goto(tenantURL("/"));
  await openPreferences(page);
  const dialog = page.getByRole("dialog", { name: "个人设置", exact: true });
  const sections = dialog.getByRole("navigation", { name: "个人设置分区", exact: true });
  const height = await dialog.evaluate(element => element.getBoundingClientRect().height);

  for (const section of ["个人信息", "安全", "通知", "偏好"]) {
    const tab = sections.getByRole("button", { name: section, exact: true });
    await tab.click();
    await expect(tab).toHaveAttribute("aria-current", "page");
    if (section === "通知") {
      const save = dialog.getByRole("button", { name: "保存", exact: true });
      await save.scrollIntoViewIfNeeded();
      await expect(save).toBeInViewport();
      expect(await dialog.locator(".account-panel-content").evaluate(element => element.scrollTop)).toBeGreaterThan(0);
    }
    expect(await dialog.evaluate(element => element.getBoundingClientRect().height), section).toBe(height);
    await expect(dialog.getByRole("button", { name: "关闭对话框", exact: true })).toBeInViewport();
  }
});

test("wrong current password preserves the security form and business position", async ({
  page,
}) => {
  await fixtureAPI(page);
  await page.route("**/api/v1/auth/password", (route) =>
    route.fulfill({
      status: 400,
      json: { error: "Current password is incorrect" },
    }),
  );
  await page.goto(tenantURL("/projects/desktop-client/builds"));
  await openPreferences(page);
  await page.getByRole("button", { name: "安全", exact: true }).click();
  await page
    .locator('input[name="current_password"]')
    .fill("incorrect-password");
  await page.locator('input[name="new_password"]').fill("new-account-password");
  await page
    .locator('input[name="confirm_password"]')
    .fill("new-account-password");
  await page
    .getByRole("button", { name: "修改密码并退出全部会话", exact: true })
    .click();
  await expect(page.locator('[data-notify][data-kind="error"]')).toContainText(
    "Current password is incorrect",
  );
  await expect(page.locator('input[name="current_password"]')).toHaveValue(
    "incorrect-password",
  );
  await expect(page).toHaveURL(tenantURL("/projects/desktop-client/builds"));
});

for (const fallback of [false, true]) {
  test(`an unsaved release dialog protects browser traversal (${fallback ? "history fallback" : "Navigation API"})`, async ({
    page,
  }) => {
    if (fallback)
      await page.addInitScript(() =>
        Object.defineProperty(window, "navigation", {
          value: undefined,
          configurable: true,
        }),
      );
    await fixtureAPI(page);
    const overview = tenantURL("/projects/desktop-client");
    const list = tenantURL("/projects/desktop-client/releases");
    await page.goto(overview);
    await openNavigation(page);
    await page.locator(".sidebar").getByRole("link", { name: "版本", exact: true }).click();
    await expect(page).toHaveURL(list);
    await page.getByRole("button", { name: "新建版本", exact: true }).click();
    const create = page.getByRole("dialog", { name: "新建版本", exact: true });
    const notes = create.locator('textarea[name="notes"]');
    await notes.fill("Unsaved release notes");
    const confirmation = page.getByRole("alertdialog", { name: "未保存的修改" });
    await page.evaluate(() => history.back());
    await confirmation.getByRole("button", { name: "继续编辑", exact: true }).click();
    await expect(page).toHaveURL(list);
    await expect(notes).toHaveValue("Unsaved release notes");
    await page.evaluate(() => history.back());
    await confirmation.getByRole("button", { name: "放弃修改", exact: true }).click();
    await expect(page).toHaveURL(overview);
    await expect(create).toHaveCount(0);
  });
}

test("navigation drawer traps focus, closes on Escape and returns focus", async ({
  page,
}, info) => {
  test.skip(
    info.project.name === "desktop",
    "desktop has a persistent sidebar",
  );
  await fixtureAPI(page);
  await page.goto(tenantURL("/projects/desktop-client"));
  const trigger = page.getByRole("button", { name: "打开导航", exact: true });
  await trigger.click();
  const drawer = page.getByRole("dialog", { name: "主导航", exact: true });
  await expect(drawer).toBeVisible();
  const first = drawer.getByRole("button", { name: "关闭导航", exact: true });
  await first.focus();
  await page.keyboard.press("Shift+Tab");
  await expect(drawer.getByRole("link", { name: "归档与删除", exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(first).toBeFocused();
  const switcher = drawer.locator(".space-selector.project summary");
  await switcher.click();
  await expect(drawer.getByRole("textbox", { name: "搜索项目", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(switcher).toBeFocused();
  await expect(drawer).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await expect(page.locator(".workspace")).not.toHaveAttribute("inert", "");
  await trigger.click();
  await drawer.getByRole("link", { name: "版本", exact: true }).click();
  await expect(page).toHaveURL(tenantURL("/projects/desktop-client/releases"));
  await expect(drawer).toHaveCount(0);
  await expect(page.locator(".workspace")).not.toHaveAttribute("inert", "");
});

test("lifecycle deletion displays impact and keeps a retryable confirmation form", async ({
  page,
}) => {
  await fixtureAPI(page);
  const requests: unknown[] = [];
  await page.route("**/api/v1/projects/project-main/lifecycle", (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({
        json: { projects: 1, builds: 12, artifacts: 4, devices: 0 },
      });
    requests.push(route.request().postDataJSON());
    return route.fulfill({
      status: 400,
      json: { error: "Current password is incorrect" },
    });
  });
  await page.goto(tenantURL("/projects/desktop-client/settings/lifecycle"));
  await page.getByRole("button", { name: "永久删除", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("构建: 12");
  await dialog.locator('input[name="slug"]').fill("desktop-client");
  await dialog
    .locator('input[name="current_password"]')
    .fill("incorrect-password");
  await dialog.getByRole("button", { name: "永久删除", exact: true }).click();
  await expect(page.locator('[data-notify][data-kind="error"]')).toContainText(
    "Current password is incorrect",
  );
  await expect(dialog.locator('input[name="slug"]')).toHaveValue(
    "desktop-client",
  );
  expect(requests).toEqual([
    {
      action: "delete",
      slug: "desktop-client",
      current_password: "incorrect-password",
      idempotency_key: expect.any(String),
    },
  ]);
});
