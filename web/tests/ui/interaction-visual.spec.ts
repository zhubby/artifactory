/**
 * [INPUT]: 依赖 Playwright、页面路由及测试夹具。
 * [OUTPUT]: 验证切换器、顶栏焦点、快捷导航滚动与接入项目向导的凭据和 Markdown 草稿。
 * [POS]: 使用模拟 API 的界面浏览器回归入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { fixtureAPI, project, workspaceId, workspaceSlug, workspaceURL, openPreferences, openNavigation } from "./fixtures";

test("keyboard focus stays inside controls in both themes", async ({ page }, info) => {
  await fixtureAPI(page);
  for (const [theme, color] of [["light", "rgb(115, 115, 115)"], ["dark", "rgb(181, 181, 181)"]]) {
    await page.emulateMedia({ colorScheme: theme === "light" ? "light" : "dark" });
    await page.goto(workspaceURL("/projects/desktop-client"));
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await openNavigation(page);
    await page.keyboard.press("Tab");

    const sidebar = page.locator(".sidebar");
    const overview = sidebar.getByRole("link", { name: "项目概览", exact: true });
    await sidebar.locator(".space-selector.project summary").focus();
    await page.keyboard.press("Tab");
    await expect(overview).toBeFocused();
    await expect(overview).toHaveCSS("outline-color", color);
    await expect(overview).toHaveCSS("outline-style", "solid");
    await expect(overview).toHaveCSS("outline-offset", "-2px");
    await page.screenshot({ path: info.outputPath(`sidebar-focus-${theme}.png`), animations: "disabled" });

    if (page.viewportSize()!.width < 1024) await page.keyboard.press("Escape");
    const breadcrumb = page.locator(".workspace-breadcrumb");
    const projectLink = breadcrumb.getByRole("link", { name: project.name, exact: true });
    const linkBounds = await projectLink.boundingBox();
    await breadcrumb.locator(".space-selector.workspace-selector summary").focus();
    await page.keyboard.press("Tab");
    await expect(projectLink).toBeFocused();
    await expect(projectLink).toHaveCSS("border-radius", "8px");
    await expect(projectLink).toHaveCSS("outline", `${color} solid 2px`);
    await expect(projectLink).toHaveCSS("outline-offset", "-2px");
    expect(await projectLink.boundingBox()).toEqual(linkBounds);
    await breadcrumb.screenshot({ path: info.outputPath(`breadcrumb-focus-${theme}.png`), animations: "disabled" });

    await openPreferences(page);
    const panel = page.getByRole("dialog", { name: "个人设置", exact: true });
    await page.keyboard.press("Tab");
    const close = panel.getByRole("button", { name: "关闭对话框", exact: true });
    await close.focus();
    await expect(close).toHaveCSS("outline-color", color);
    await expect(close).toHaveCSS("outline-offset", "-2px");
    await expect(close).toHaveCSS("box-shadow", "none");
    await close.click();
    await expect(panel).toBeHidden();
  }

  await page.emulateMedia({ forcedColors: "active" });
  const breadcrumb = page.locator(".workspace-breadcrumb");
  await breadcrumb.locator(".space-selector.workspace-selector summary").focus();
  await page.keyboard.press("Tab");
  const projectLink = breadcrumb.getByRole("link", { name: project.name, exact: true });
  await expect(projectLink).toBeFocused();
  await expect(projectLink).toHaveCSS("outline-width", "2px");
  await expect(projectLink).toHaveCSS("outline-style", "solid");
});

test("both space menus cover underlying text in light and dark themes", async ({ page }, info) => {
  await fixtureAPI(page);
  for (const theme of ["light", "dark"]) {
    await page.goto(workspaceURL("/projects/desktop-client"));
    await page.evaluate(value => localStorage.setItem("artifactory-theme", value), theme);
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    for (const kind of ["workspace", "project"]) {
      if (kind === "project") await openNavigation(page);
      const selector = page.locator(`.space-selector.${kind === "workspace" ? "workspace-selector" : "project"}`);
      await selector.locator("summary").click();
      const menu = selector.locator(".space-selector-menu");
      await expect(menu).toBeVisible();
      await expect(menu).toHaveCSS("background-color", /^(rgb|oklch|lab)\(/);
      await expect(menu).toHaveCSS("backdrop-filter", "none");
      await expect(menu.getByRole("textbox")).toBeFocused();
      await page.screenshot({ path: info.outputPath(`${kind}-${theme}.png`), animations: "disabled" });
      await page.keyboard.press("Escape");
    }
  }
});

test("space switchers enter the last result on ArrowUp from search", async ({ page }) => {
  await fixtureAPI(page);
  await page.goto(workspaceURL("/projects/desktop-client"));
  for (const kind of ["workspace", "project"]) {
    if (kind === "project") await openNavigation(page);
    const selector = page.locator(`.space-selector.${kind === "workspace" ? "workspace-selector" : "project"}`);
    const summary = selector.locator("summary");
    await summary.click();
    const search = selector.getByRole("textbox");
    const results = selector.locator(".space-selector-options a");
    await expect(search).toBeFocused();
    await search.press("ArrowUp");
    await expect(results.last()).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(results.first()).toBeFocused();
    await page.keyboard.press("End");
    await expect(results.last()).toBeFocused();
    await page.keyboard.press("Home");
    await expect(results.first()).toBeFocused();
    await search.fill("no-matching-space");
    await search.press("Home");
    await expect(search).toBeFocused();
    await search.press("ArrowUp");
    if (kind === "workspace") {
      await expect(selector.getByRole("link", { name: "查看全部工作空间", exact: true })).toBeFocused();
    } else {
      await expect(results).toHaveCount(0);
      await expect(search).toBeFocused();
    }
    await page.keyboard.press("Escape");
    await expect(summary).toBeFocused();
  }
});

test("short viewports keep the bottom of navigation reachable by scrolling", async ({ page }, info) => {
  await page.setViewportSize({ width: info.project.name === "desktop" ? 1280 : 844, height: 390 });
  await fixtureAPI(page);
  await page.goto(workspaceURL("/projects/desktop-client"));
  if (page.viewportSize()!.width < 1024)
    await page.getByRole("button", { name: "打开导航", exact: true }).click();
  const sidebar = page.locator(".sidebar");
  const settings = sidebar.getByRole("link", { name: "归档与删除", exact: true });
  await sidebar.getByRole("link", { name: "项目概览", exact: true }).hover();
  await page.mouse.wheel(0, 900);
  await expect(settings).toBeInViewport({ ratio: 1 });
  await settings.focus();
  await expect(settings).toBeFocused();
  await expect(sidebar.getByRole("link", { name: "文档", exact: true })).toHaveCount(0);
  if (page.viewportSize()!.width < 1024) {
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "打开导航", exact: true })).toBeFocused();
  }
});

test("personal settings keep their close control and form inside short viewports", async ({ page }) => {
  await fixtureAPI(page);
  await page.goto(workspaceURL("/projects/desktop-client"));
  for (const viewport of [{ width: 844, height: 390 }, { width: 390, height: 320 }]) {
    await page.setViewportSize(viewport);
    await openPreferences(page);
    const panel = page.locator(".account-panel");
    const close = panel.locator("header button");
    await expect(close).toBeInViewport({ ratio: 1 });
    const bounds = await panel.boundingBox();
    expect(bounds!.y).toBeGreaterThanOrEqual(0);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewport.height);
    await panel.getByRole("button", { name: "安全", exact: true }).click();
    const submit = panel.getByRole("button", { name: "修改密码并退出全部会话", exact: true });
    await submit.scrollIntoViewIfNeeded();
    await expect(submit).toBeInViewport({ ratio: 1 });
    await close.click();
    await expect(page.locator(".account-trigger")).toBeFocused();
  }
});

test("short settings sidebars keep lifecycle links reachable and docs in topbar", async ({ page }, info) => {
  await page.setViewportSize({ width: info.project.name === "desktop" ? 1280 : 844, height: 390 });
  await fixtureAPI(page);
  for (const scope of ["", "/projects/desktop-client"]) {
    await page.goto(workspaceURL(`${scope}/settings/general`));
    await openNavigation(page);
    const sidebar = page.locator(".sidebar");
    const navigation = sidebar.getByRole("navigation", { name: scope ? "项目" : "工作空间", exact: true });
    const lifecycle = navigation.getByRole("link", { name: "归档与删除", exact: true });
    await lifecycle.scrollIntoViewIfNeeded();
    await expect(lifecycle).toBeInViewport({ ratio: 1 });
    await expect(sidebar.getByRole("link", { name: "文档", exact: true })).toHaveCount(0);
    if (page.viewportSize()!.width < 1024) await page.keyboard.press("Escape");
    await expect(page.locator(".workspace-topbar").getByRole("link", { name: "文档", exact: true })).toBeInViewport({ ratio: 1 });
    await expect(page.locator(".management-tabs")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  }
});

test("long space menus keep their last result reachable in landscape", async ({ page }, info) => {
  await page.setViewportSize({ width: info.project.name === "desktop" ? 1280 : 844, height: 390 });
  await fixtureAPI(page);
  await page.route("**/api/v1/projects", route => route.fulfill({ json: [project,
    ...Array.from({ length: 12 }, (_, index) => ({ ...project, id: `extra-${index}`, slug: `extra-${index}`, name: `Extra project ${index}` })),
  ] }));
  await page.goto(workspaceURL("/projects/desktop-client"));
  if (page.viewportSize()!.width < 1024)
    await page.getByRole("button", { name: "打开导航", exact: true }).click();
  const selector = page.locator(".space-selector.project");
  await selector.locator("summary").click();
  await expect(selector.getByRole("textbox")).toBeFocused();
  await selector.getByRole("textbox").press("ArrowUp");
  const lastProject = selector.locator(".space-option").last();
  await expect(lastProject).toContainText("Extra project 11");
  await expect(lastProject).toBeFocused();
  await expect(lastProject).toBeInViewport({ ratio: 1 });
  await expect(selector.getByRole("link", { name: "全部项目", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(selector.locator("summary")).toBeFocused();
});

test("quick navigation keeps grouped results in one scroll area on short screens", async ({ page }, info) => {
  await fixtureAPI(page);
  const width = info.project.name === "desktop" ? 1280 : info.project.name === "tablet" ? 820 : 375;
  await page.setViewportSize({ width, height: 500 });
  await page.route("**/api/v1/projects", route => route.fulfill({ json: [
    project,
    ...Array.from({ length: 18 }, (_, index) => ({
      ...project, id: `extra-${index}`, slug: `extra-${index}`, name: `Extra project ${index}`,
    })),
  ] }));
  await page.goto(workspaceURL("/projects"));
  const trigger = page.getByRole("button", { name: "快捷导航", exact: true });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "快捷导航", exact: true });
  const title = dialog.getByRole("heading", { name: "快捷导航", exact: true });
  const search = dialog.getByRole("combobox", { name: "搜索项目或页面", exact: true });
  const results = dialog.getByRole("listbox", { name: "导航结果", exact: true });
  const footer = dialog.locator(".command-keys");
  const options = results.getByRole("option");
  const groups = results.getByRole("group");
  const overview = page.getByRole("option", { name: "概览", exact: true });
  const general = page.getByRole("option", { name: "基本信息", exact: true });
  const lastProject = page.getByRole("option", { name: "Extra project 17", exact: true });
  const coarsePointer = await page.evaluate(() => matchMedia("(pointer: coarse)").matches);
  await expect(dialog).toBeInViewport({ ratio: 1 });
  await expect(search).toBeFocused();
  if (coarsePointer) await expect(footer).toBeHidden();
  else await expect(footer).toBeInViewport({ ratio: 1 });
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  await expect(groups.first().getByRole("option", { name: "概览", exact: true })).toBeVisible();
  await expect(groups.filter({ has: general })).toHaveCount(1);
  await expect(groups.filter({ has: lastProject })).toHaveCount(1);
  await expect(groups.filter({ has: overview }).filter({ has: general })).toHaveCount(0);
  await expect(groups.filter({ has: general }).filter({ has: lastProject })).toHaveCount(0);
  await expect(options.getByText("Build Team", { exact: true })).toHaveCount(0);
  expect(await dialog.evaluate(element => ({
    horizontal: element.scrollWidth - element.clientWidth,
    vertical: element.scrollHeight - element.clientHeight,
  }))).toEqual({ horizontal: 0, vertical: 0 });
  const resultsOverflow = await results.evaluate(element => ({
    horizontal: element.scrollWidth - element.clientWidth,
    vertical: element.scrollHeight - element.clientHeight,
  }));
  expect(resultsOverflow.horizontal).toBe(0);
  expect(resultsOverflow.vertical).toBeGreaterThan(0);
  await page.screenshot({ path: info.outputPath(`quick-navigation-${width}.png`), animations: "disabled" });
  const titleBounds = await title.boundingBox();
  const searchBounds = await search.boundingBox();
  const footerBounds = await footer.boundingBox();
  const lastOption = options.last();
  await search.press("End");
  await expect(lastOption).toHaveAttribute("aria-selected", "true");
  await expect(lastOption).toBeInViewport({ ratio: 1 });
  await expect(search).toHaveAttribute("aria-activedescendant", (await lastOption.getAttribute("id"))!);
  expect(await results.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  expect(await dialog.evaluate(element => element.scrollTop)).toBe(0);
  expect(await title.boundingBox()).toEqual(titleBounds);
  expect(await search.boundingBox()).toEqual(searchBounds);
  expect(await footer.boundingBox()).toEqual(footerBounds);
  await search.press("ArrowDown");
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  await search.press("ArrowUp");
  await expect(lastOption).toHaveAttribute("aria-selected", "true");
  await search.press("Home");
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  await expect(options.first()).toBeInViewport({ ratio: 1 });
  await search.fill("extra project 17");
  await expect(options).toHaveCount(1);
  await expect(options.first()).toHaveAccessibleName("Extra project 17");
  await search.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test("long project names leave quick navigation labels readable and clickable", async ({ page }) => {
  const events = await fixtureAPI(page);
  const longProject = { ...project, name: "Artifactory跨平台客户端与交付流水线".repeat(5) };
  await page.route("**/api/v1/projects", route => route.fulfill({ json: [longProject] }));
  await page.route("**/api/v1/projects/by-slug/desktop-client", route => route.fulfill({ json: longProject }));
  await page.goto(workspaceURL("/projects/desktop-client"));
  await page.getByRole("button", { name: "快捷导航", exact: true }).click();
  await page.getByRole("combobox", { name: "搜索项目或页面", exact: true }).fill("新建版本");
  const option = page.getByRole("option");
  await expect(option).toHaveCount(1);
  await expect(option.getByText("新建版本", { exact: true })).toBeVisible();
  const size = await option.evaluate(element => ({
    width: element.clientWidth,
    content: element.scrollWidth,
  }));
  expect(size.content).toBeLessThanOrEqual(size.width + 1);
  expect((await option.getByText("新建版本", { exact: true }).boundingBox())!.width).toBeGreaterThanOrEqual(48);
  await option.click();
  const dialog = page.getByRole("dialog", { name: "新建版本", exact: true });
  await expect(dialog.locator('input[name="version"]')).toBeFocused();
  await expect(page).toHaveURL(workspaceURL("/projects/desktop-client"));
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: "快捷导航", exact: true })).toBeFocused();
  expect(events.writes).toEqual([]);
});

test("320px settings topbars keep long scope names and navigation controls usable", async ({ page }) => {
  const events = await fixtureAPI(page);
  await page.setViewportSize({ width: 320, height: 640 });
  const workspace = {
    id: workspaceId, slug: workspaceSlug, name: "跨平台构建与交付团队".repeat(8),
    role: "owner", owner_id: "user-main", status: "active", archived_at: null,
    created_at: "2026-11-15T00:00:00Z",
  };
  const longProject = { ...project, name: "客户端构建与制品交付".repeat(8) };
  await page.route("**/api/v1/workspaces", route => route.fulfill({ json: [workspace] }));
  await page.route(`**/api/v1/workspaces/${workspaceSlug}`, route => route.fulfill({ json: workspace }));
  await page.route("**/api/v1/workspace", route => route.fulfill({ json: {
    workspace, project_roles: { [project.id]: "admin" },
  } }));
  await page.route("**/api/v1/projects", route => route.fulfill({ json: [longProject] }));
  await page.route(`**/api/v1/projects/by-slug/${project.slug}`, route => route.fulfill({ json: longProject }));
  for (const path of ["/settings/credentials", `/projects/${project.slug}/settings/resources`]) {
    await page.goto(workspaceURL(path));
    const selector = page.locator(".workspace-breadcrumb > .space-selector.workspace-selector");
    const summary = selector.locator("summary");
    const toggle = page.getByRole("button", { name: "打开导航", exact: true });
    await expect(summary).toContainText(workspace.name);
    await expect(summary).toBeInViewport({ ratio: 1 });
    await expect(toggle).toBeInViewport({ ratio: 1 });
    const [workspaceBounds, toggleBounds] = await Promise.all([summary.boundingBox(), toggle.boundingBox()]);
    expect(workspaceBounds).not.toBeNull();
    expect(toggleBounds).not.toBeNull();
    const overlap = workspaceBounds!.x < toggleBounds!.x + toggleBounds!.width
      && workspaceBounds!.x + workspaceBounds!.width > toggleBounds!.x
      && workspaceBounds!.y < toggleBounds!.y + toggleBounds!.height
      && workspaceBounds!.y + workspaceBounds!.height > toggleBounds!.y;
    expect(overlap).toBe(false);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    if (path.startsWith("/projects/")) {
      const projectLink = page.locator(".workspace-breadcrumb").getByRole("link", { name: longProject.name, exact: true });
      await expect(projectLink).toHaveCSS("text-overflow", "ellipsis");
      await expect(projectLink).toBeInViewport({ ratio: 1 });
      const linkSize = await projectLink.evaluate(link => ({ height: link.getBoundingClientRect().height, truncated: link.scrollWidth > link.clientWidth }));
      expect(linkSize.height).toBeGreaterThanOrEqual(44);
      expect(linkSize.truncated).toBe(true);
    }
    await summary.click();
    await expect(selector.getByRole("textbox", { name: "搜索工作空间", exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(summary).toBeFocused();
    await toggle.click();
    const drawer = page.getByRole("dialog", { name: "主导航", exact: true });
    await expect(drawer.getByRole("link", { name: "基本信息", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(toggle).toBeFocused();
    await expect(page.locator(".workspace")).not.toHaveAttribute("inert", "");
  }
  expect(events.writes).toEqual([]);
});

for (const locale of ["zh-CN", "en"]) {
  test(`${locale}: project connection validates each step and retains an editable draft`, async ({ page }, info) => {
    const events = await fixtureAPI(page);
    const english = locale === "en";
    const sourceOrigin = english ? "ssh://git@git.example.com:22" : "https://git.example.com";
    await page.route("**/api/v1/credentials", route => route.fulfill({
      json: [
        { id: "credential-main", name: "Read-only deploy", kind: english ? "ssh" : "https", source_origin: sourceOrigin },
        { id: "credential-replaced", name: "Previous deploy", kind: english ? "ssh" : "https", source_origin: sourceOrigin },
        { id: "credential-shared", name: "Shared modules", kind: "https" },
      ],
    }));
    await page.context().addCookies([{
      name: "artifactory-locale", value: locale,
      url: String(info.project.use.baseURL),
    }]);
    await page.goto(workspaceURL("/projects"));
    const trigger = page.getByRole("button", { name: english ? "Connect project" : "接入项目", exact: true });
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: english ? "Connect a Git project" : "接入 Git 项目", exact: true });
    const next = dialog.getByRole("button", { name: english ? "Continue" : "继续", exact: true });
    const back = dialog.getByRole("button", { name: english ? "Back" : "上一步", exact: true });
    const save = dialog.getByRole("button", { name: english ? "Save" : "保存", exact: true });
    const repository = dialog.locator('input[name="repository_url"]');
    const repositoryUrl = english ? "git@git.example.com:team/app.git" : "https://git.example.com/team/app.git";
    const credential = dialog.getByRole("checkbox", { name: /Read-only deploy/ });
    const previousCredential = dialog.getByRole("checkbox", { name: /Previous deploy/ });
    const sharedCredential = dialog.getByRole("checkbox", { name: /Shared modules/ });
    const name = dialog.locator('input[name="name"]');
    const context = dialog.locator('textarea[name="build_context"]');
    await expect(repository).toBeVisible();
    await expect(name).toBeHidden();
    await expect(save).toBeHidden();
    await expect(next).toBeDisabled();
    await repository.fill("invalid-repository");
    await next.click();
    await expect(repository).toBeFocused();
    await expect(name).toBeHidden();
    const credentialOption = dialog.locator("label").filter({ has: page.getByRole("checkbox", { name: /Read-only deploy/ }) });
    await expect(credentialOption.locator("span > svg.lucide-git-branch:first-child")).toBeVisible();
    await expect(credentialOption.locator(".tag")).toHaveText(english ? "SSH" : "HTTPS");
    await previousCredential.check();
    await credential.check();
    await expect(previousCredential).toBeChecked();
    await sharedCredential.check();
    await repository.fill(repositoryUrl);
    await next.click();
    await expect(name).toBeVisible();
    await expect(repository).toBeHidden();
    await expect(next).toBeDisabled();
    await name.fill("项".repeat(34)); // 34 characters, 102 UTF-8 bytes.
    await next.click();
    await expect(page.locator('[data-notify][data-kind="error"]')).toContainText(english
      ? "Project name is too long. Shorten it and try again."
      : "项目名称过长，请缩短后重试。");
    expect(events.writes).toEqual([]);
    await expect(name).toHaveValue("项".repeat(34));
    await expect(name).toBeFocused();
    const requests: unknown[] = [];
    await page.route("**/api/v1/projects", route => {
      if (route.request().method() !== "POST") return route.fallback();
      const body = route.request().postDataJSON();
      requests.push(body);
      return route.fulfill({ json: { ...project, name: body.name } });
    });
    const projectName = "项".repeat(33) + "A"; // Exactly 100 UTF-8 bytes.
    const buildInstructions = "## Build requirements\n\n- Use **Node.js 22**\n\n```sh\nnpm ci\n```";
    await name.fill(projectName);
    await expect(context).toBeHidden();
    await dialog.getByText(english ? "Advanced settings (optional)" : "高级设置（可选）", { exact: true }).click();
    const edit = dialog.getByRole("tab", { name: english ? "Edit" : "编辑", exact: true });
    const preview = dialog.getByRole("tab", { name: english ? "Preview" : "预览", exact: true });
    await context.fill(buildInstructions);
    await edit.focus();
    await edit.press("ArrowRight");
    await expect(preview).toBeFocused();
    await expect(context).toBeHidden();
    const panel = dialog.getByRole("tabpanel", { name: english ? "Preview" : "预览" });
    await expect(panel.getByRole("heading", { name: "Build requirements" })).toBeVisible();
    await expect(panel.getByRole("listitem")).toHaveText("Use Node.js 22");
    await expect(panel.locator("pre > code")).toHaveText("npm ci");
    await next.click();
    await expect(dialog.getByText(repositoryUrl, { exact: true })).toBeVisible();
    await expect(dialog.getByText(projectName, { exact: true })).toBeVisible();
    await expect(dialog.getByText("Previous deploy, Read-only deploy, Shared modules", { exact: true })).toBeVisible();
    await expect(dialog.locator(".project-connection-review")).toContainText("## Build requirements");
    expect(requests).toEqual([]);
    await back.click();
    await expect(name).toHaveValue(projectName);
    await edit.click();
    await expect(context).toHaveValue(buildInstructions);
    await back.click();
    await expect(repository).toHaveValue(repositoryUrl);
    await expect(credential).toBeChecked();
    await expect(previousCredential).toBeChecked();
    await expect(sharedCredential).toBeChecked();
    await next.click();
    await next.click();
    await save.click();
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      name: projectName,
      repository_url: repositoryUrl,
      credential_id: null,
      source_credentials: [
        { credential_id: "credential-replaced" },
        { credential_id: "credential-main" },
        { credential_id: "credential-shared" },
      ],
      node_access: { mode: "pools", ids: ["pool-main"] },
      build_context: buildInstructions,
    });
  });
}
