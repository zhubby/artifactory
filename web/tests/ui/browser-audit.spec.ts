/**
 * [INPUT]: 依赖 Playwright、页面路由及测试夹具。
 * [OUTPUT]: 验证项目设置弹窗草稿、历史遍历、通知确认、Webhook 删除及退出重试。
 * [POS]: 使用模拟 API 的界面浏览器回归入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { fixtureAPI, project, tenantURL, openNavigation } from "./fixtures";

test("cancelling project configuration restores the saved fields and clears the leave warning", async ({ page }) => {
  const events = await fixtureAPI(page);
  await page.goto(tenantURL(`/projects/${project.slug}/settings/general`));
  const edit = page.getByRole("button", { name: "修改基本信息", exact: true });
  const editor = page.getByRole("dialog", { name: "修改基本信息", exact: true });
  const name = editor.getByRole("textbox", { name: "项目名称", exact: true });
  const repository = editor.locator('input[name="repository_url"]');
  const context = editor.locator('textarea[name="build_context"]');
  const content = page.locator(".management-content");
  await expect(content.getByText(project.repository_url, { exact: true })).toBeVisible();
  await expect(content.locator("form")).toHaveCount(0);
  await edit.click();
  await expect(name).toHaveValue(project.name);
  await name.fill("Unsaved project name");
  await repository.fill("https://git.example.com/unsaved.git");
  await context.fill("Unsaved build instructions");
  await editor.getByRole("button", { name: "取消", exact: true }).click();
  const discard = page.getByRole("alertdialog", { name: "未保存的修改", exact: true });
  await discard.getByRole("button", { name: "继续编辑", exact: true }).click();
  await expect(context).toHaveValue("Unsaved build instructions");
  await editor.getByRole("button", { name: "取消", exact: true }).click();
  await discard.getByRole("button", { name: "放弃修改", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(edit).toBeFocused();
  await edit.click();
  await expect(name).toHaveValue(project.name);
  await expect(repository).toHaveValue(project.repository_url);
  await expect(context).toHaveValue("");
  await editor.getByRole("button", { name: "取消", exact: true }).click();
  let warnings = 0;
  page.on("dialog", async dialog => {
    warnings += 1;
    await dialog.dismiss();
  });
  await openNavigation(page);
  await page.getByRole("link", { name: "成员与邀请", exact: true }).click();
  await expect(page).toHaveURL(tenantURL(`/projects/${project.slug}/settings/members`));
  expect(warnings).toBe(0);
  expect(events.writes).toEqual([]);
});

test("Git credential selections protect unsaved edits during navigation", async ({ page }) => {
  await fixtureAPI(page);
  await page.route("**/api/v1/credentials", route => route.fulfill({ json: [
    { id: "credential-main", name: "Read-only deploy", kind: "https", source_origin: "https://git.example.com" },
    { id: "credential-new", name: "Shared read-only", kind: "https" },
  ] }));
  const repository = "https://git.example.com/team/private.git";
  await page.route(`**/api/v1/projects/by-slug/${project.slug}`, route => route.fulfill({
    json: { ...project, source_credentials: [{ repository_url: repository, credential_id: "credential-main" }] },
  }));
  const credentials = tenantURL(`/projects/${project.slug}/settings/credentials`);
  const edit = page.getByRole("button", { name: "修改 Git 凭据授权", exact: true });
  const editor = page.getByRole("dialog", { name: "修改 Git 凭据授权", exact: true });
  const selected = editor.getByRole("checkbox", { name: /Read-only deploy/ });
  const unselected = editor.getByRole("checkbox", { name: /Shared read-only/ });
  const discard = page.getByRole("alertdialog", { name: "未保存的修改", exact: true });
  const manage = editor.getByRole("link", { name: "管理工作空间 Git 凭据", exact: true });
  const nativeDialogs: string[] = [];
  page.on("dialog", async dialog => {
    nativeDialogs.push(dialog.type());
    await dialog.dismiss();
  });
  await page.goto(credentials);
  await edit.click();
  await expect(selected).toBeChecked();
  await selected.uncheck();
  await manage.click();
  await discard.getByRole("button", { name: "继续编辑", exact: true }).click();
  await expect(page).toHaveURL(credentials);
  await expect(selected).not.toBeChecked();
  await manage.click();
  await discard.getByRole("button", { name: "放弃修改", exact: true }).click();
  await expect(page).toHaveURL(tenantURL("/settings/credentials"));
  await page.goto(credentials);
  await edit.click();
  await expect(selected).toBeChecked();
  await unselected.check();
  await page.keyboard.press("Escape");
  await discard.getByRole("button", { name: "继续编辑", exact: true }).click();
  await expect(page).toHaveURL(credentials);
  await expect(selected).toBeChecked();
  await expect(unselected).toBeChecked();
  expect(nativeDialogs).toEqual([]);
});

for (const useNavigationAPI of [true, false]) {
  test(`ACP drafts use an app dialog for browser history (Navigation API: ${useNavigationAPI})`, async ({ page }) => {
    if (!useNavigationAPI) {
      await page.addInitScript(() => Object.defineProperty(window, "navigation", { value: undefined }));
    }
    const events = await fixtureAPI(page);
    const settings = "/settings/ai";
    await page.route("**/api/v1/tenant/acp-policy", route =>
      route.fulfill({ json: { model_origins: [] } }));
    const nativeDialogs: string[] = [];
    page.on("dialog", async dialog => {
      nativeDialogs.push(dialog.type());
      await dialog.accept();
    });

    await page.goto(tenantURL("/settings/general"));
    await openNavigation(page);
    await page.locator(".sidebar").getByRole("link", { name: "智能体供应商", exact: true }).click();
    const edit = page.getByRole("button", { name: "修改模型来源" });
    await edit.click();
    const draft = page.getByRole("textbox", { name: /^允许的模型来源/ });
    const discard = page.getByRole("alertdialog", { name: "未保存的修改" });
    const cdp = await page.context().newCDPSession(page);
    async function goBack() {
      const { entries, currentIndex } = await cdp.send("Page.getNavigationHistory");
      await cdp.send("Page.navigateToHistoryEntry", { entryId: entries[currentIndex - 1].id });
    }
    await draft.fill("https://models.example.test");
    await goBack();
    await expect(discard.getByRole("button", { name: "继续编辑" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(discard).toHaveCount(0);
    await expect(page).toHaveURL(tenantURL(settings));
    await expect(draft).toHaveValue("https://models.example.test");

    await goBack();
    await discard.getByRole("button", { name: "放弃修改" }).click();
    await expect(page).toHaveURL(tenantURL("/settings/general"));
    await page.evaluate(() => history.forward());
    await expect(page).toHaveURL(tenantURL(settings));
    await edit.click();
    await expect(draft).toHaveValue("");

    await draft.fill("https://models.example.test");
    await page.reload();
    await edit.click();
    await expect(draft).toHaveValue("");
    expect(nativeDialogs).toEqual([]);
    expect(events.writes).toEqual([]);
  });
}

test("notification settings and Webhook deletion use app confirmations", async ({ page }) => {
  await fixtureAPI(page);
  const nativeDialogs: string[] = [];
  page.on("dialog", async dialog => {
    nativeDialogs.push(dialog.type());
    await dialog.dismiss();
  });
  await page.goto("/notifications");
  await page.getByRole("button", { name: "通知设置" }).click();
  const email = page.getByRole("textbox", { name: "邮箱地址" });
  await email.fill("alex@example.test");
  const back = page.getByRole("button", { name: "返回收件箱" });
  const discard = page.getByRole("alertdialog", { name: "未保存的修改" });
  await back.click();
  await discard.getByRole("button", { name: "继续编辑" }).click();
  await expect(email).toHaveValue("alex@example.test");
  await back.click();
  await discard.getByRole("button", { name: "放弃修改" }).click();
  await expect(email).toHaveCount(0);

  const endpoint = {
    id: "endpoint-one", name: "Release feed", url_display: "https://hooks.example.test",
    enabled: true, event_types: ["build.status.changed"], generation: 1,
  };
  let deletes = 0;
  let deleted = false;
  await page.route("**/api/v1/tenant/notification-webhooks", route =>
    route.fulfill({ json: deleted ? [] : [endpoint] }));
  await page.route("**/api/v1/tenant/notification-webhooks/endpoint-one", route => {
    expect(route.request().method()).toBe("DELETE");
    deletes++;
    if (deletes === 1) return route.fulfill({ status: 503, json: { error: "暂时无法删除端点" } });
    deleted = true;
    return route.fulfill({ json: {} });
  });
  await page.goto(tenantURL("/settings/integrations"));
  const remove = page.locator(".notification-webhook-row").getByRole("button", { name: "删除", exact: true });
  const confirmation = page.getByRole("dialog", { name: "删除此 Webhook？" });
  await remove.click();
  await confirmation.getByRole("button", { name: "取消", exact: true }).click();
  expect(deletes).toBe(0);
  await remove.click();
  const confirmDelete = confirmation.getByRole("button", { name: "删除", exact: true });
  await confirmDelete.click();
  const error = page.locator('[data-notify][data-kind="error"]').filter({ hasText: "暂时无法删除端点" });
  await expect(error).toHaveCount(1);
  await expect(confirmation).toBeVisible();
  await confirmDelete.click();
  await expect(remove).toHaveCount(0);
  expect(deletes).toBe(2);
  expect(nativeDialogs).toEqual([]);
});

test("failed logout stays in the menu with a visible error and can be retried", async ({ page }) => {
  await fixtureAPI(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  let attempts = 0;
  await page.route("**/api/v1/auth/logout", async route => {
    attempts += 1;
    if (attempts === 1) return route.abort("failed");
    return route.fulfill({ json: {} });
  });
  await page.goto(tenantURL("/"));
  await page.getByRole("button", { name: "个人菜单", exact: true }).click();
  const logout = page.getByRole("menuitem", { name: "退出登录", exact: true });
  await logout.click();
  await expect(page.locator('[data-notify][data-kind="error"]')).toContainText("网络");
  await expect(logout).toBeEnabled();
  await expect(page).toHaveURL(tenantURL("/"));
  expect(errors).toEqual([]);
  await logout.click();
  await expect(page).toHaveURL("/login");
  expect(attempts).toBe(2);
  expect(errors).toEqual([]);
});
