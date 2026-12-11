/**
 * [INPUT]: 依赖工作空间路由、对象存储凭据 API 夹具与共享弹窗。
 * [OUTPUT]: 验证连接展示、新增、草稿保留、密钥轮换、停用和成员权限。
 * [POS]: 对象存储凭据界面的浏览器回归。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { fixtureAPI, workspaceURL } from "./fixtures";

test("object storage credentials display metadata and use dialogs for writes", async ({ page }, info) => {
  await fixtureAPI(page);
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 740 });
  const path = "/settings/storage-credentials";
  const connection = { name: "Build output", endpoint: "https://s3.example.com", region: "us-east-1", bucket: "build-output" };
  const initialKeys = { access_key_id: "test-access", secret_access_key: "test-secret" };
  const newKeys = { access_key_id: "new-test-access", secret_access_key: "new-test-secret" };
  let row: (typeof connection & { id: string; enabled: boolean }) | undefined;
  const updates: unknown[] = [];
  await page.route("**/api/v1/storage-credentials", route => {
    if (route.request().method() === "GET") return route.fulfill({ json: row ? [row] : [] });
    expect(route.request().method()).toBe("POST");
    expect(route.request().postDataJSON()).toEqual({ ...connection, ...initialKeys });
    row = { ...connection, id: "storage-main", enabled: true };
    return route.fulfill({ json: { id: row.id } });
  });
  await page.route("**/api/v1/storage-credentials/storage-main", route => {
    const update = route.request().postDataJSON();
    if (route.request().method() === "DELETE") {
      row = { ...row!, enabled: false };
      return route.fulfill({ json: { ok: true } });
    }
    expect(route.request().method()).toBe("PATCH");
    updates.push(update);
    if (updates.length === 1)
      return route.fulfill({ status: 503, json: { error: "凭据暂时无法保存" } });
    const { name, endpoint, region, bucket } = update;
    row = { ...row!, name, endpoint, region, bucket };
    return route.fulfill({ json: { ok: true } });
  });

  await page.goto(workspaceURL(path));
  const main = page.getByRole("main");
  const add = main.getByRole("button", { name: "新增对象存储凭据", exact: true });
  await expect(main.getByText("暂无对象存储凭据")).toBeVisible();
  await expect(main.locator("form")).toHaveCount(0);
  await add.click();
  const creator = page.getByRole("dialog", { name: "新增对象存储凭据", exact: true });
  await expect(creator.locator('input[name="name"]')).toBeFocused();
  for (const [field, value] of Object.entries({ ...connection, ...initialKeys }))
    await creator.locator(`input[name="${field}"]`).fill(value);
  await creator.getByRole("button", { name: "保存", exact: true }).click();
  await expect(creator).toBeHidden();
  await expect(add).toBeFocused();
  await expect(main.getByText(connection.endpoint, { exact: true })).toBeVisible();
  await expect(main.getByText(connection.bucket, { exact: true })).toBeVisible();

  await main.getByRole("button", { name: "编辑对象存储凭据 Build output", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "编辑对象存储凭据", exact: true });
  for (const [field, value] of Object.entries(connection))
    await expect(editor.locator(`input[name="${field}"]`)).toHaveValue(value);
  for (const field of Object.keys(newKeys))
    await expect(editor.locator(`input[name="${field}"]`)).toBeEmpty();
  await editor.screenshot({ path: info.outputPath("storage-credential-edit.png") });
  const changed = { ...connection, endpoint: "https://s3.example.net" };
  await editor.locator('input[name="endpoint"]').fill(changed.endpoint);
  for (const [field, value] of Object.entries(newKeys))
    await editor.locator(`input[name="${field}"]`).fill(value);
  const save = editor.getByRole("button", { name: "保存", exact: true });
  await save.click();
  await expect(page.getByRole("alert").filter({ hasText: "凭据暂时无法保存" })).toBeVisible();
  await expect(editor.locator('input[name="endpoint"]')).toHaveValue(changed.endpoint);
  await save.click();
  await expect(editor).toBeHidden();
  await expect(main.getByText(changed.endpoint, { exact: true })).toBeVisible();
  expect(updates).toEqual([{ ...changed, ...newKeys }, { ...changed, ...newKeys }]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBeTruthy();
  await page.screenshot({ fullPage: true, path: info.outputPath("storage-credentials.png") });

  await main.getByRole("button", { name: "停用对象存储凭据 Build output", exact: true }).click();
  const disable = page.getByRole("dialog", { name: "停用对象存储凭据", exact: true });
  await expect(disable.getByText(/Build output/)).toBeVisible();
  await disable.getByRole("button", { name: "停用对象存储凭据", exact: true }).click();
  await expect(main.getByText("已停用", { exact: true })).toBeVisible();
  await expect(main.getByRole("button", { name: "编辑对象存储凭据 Build output", exact: true })).toHaveCount(0);
});

test("workspace members cannot open the object storage credential directory", async ({ page }) => {
  await fixtureAPI(page, "viewer");
  let reads = 0;
  await page.route("**/api/v1/storage-credentials", route => {
    reads++;
    return route.fulfill({ status: 403, json: {} });
  });
  await page.goto(workspaceURL("/settings/storage-credentials"));
  await expect(page.locator(".management-content .notice")).toBeVisible();
  await expect(page.getByRole("link", { name: "对象存储凭据", exact: true })).toHaveCount(0);
  expect(reads).toBe(0);
});
