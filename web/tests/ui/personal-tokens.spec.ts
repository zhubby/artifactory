/**
 * [INPUT]: 依赖账户会话和可控的令牌管理响应。
 * [OUTPUT]: 验证个人令牌的创建、复制、清除、吊销、迟到响应和旧入口。
 * [POS]: 账户安全设置的浏览器验收。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import type { PersonalToken } from "../../src/lib/types";
import { fixtureAPI, tenantId, tenantSlug, tenantURL } from "./fixtures";

test("the account security section creates and revokes a personal token", async ({ page }) => {
  await fixtureAPI(page);
  await page.route("**/api/v1/tenants", route => route.fulfill({ json: [] }));
  const plaintext = "artifactory_pat_ui_fixture";
  let token: PersonalToken | undefined;
  let failReads = true;
  let revocations = 0;
  await page.route("**/api/v1/auth/tokens", route => {
    const request = route.request();
    expect(request.headers()["x-artifactory-tenant"]).toBeUndefined();
    if (request.method() === "POST") {
      expect(request.postDataJSON()).toEqual({ name: "CI", days: 30 });
      token = {
        id: "token-1",
        name: "CI",
        created_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 30 * 86_400_000).toISOString(),
        revoked_at: null,
      };
      return route.fulfill({ status: 201, json: { id: token.id, token: plaintext } });
    }
    if (failReads) return route.fulfill({ status: 503, json: { error: "令牌列表暂不可用" } });
    return route.fulfill({ json: token ? [token] : [] });
  });
  await page.route("**/api/v1/auth/tokens/token-1", route => {
    expect(route.request().method()).toBe("DELETE");
    expect(route.request().headers()["x-artifactory-tenant"]).toBeUndefined();
    if (++revocations === 1) return route.fulfill({ status: 503, json: { error: "暂时无法吊销令牌" } });
    token = { ...token!, revoked_at: new Date().toISOString() };
    return route.fulfill({ json: { ok: true } });
  });
  await page.addInitScript(() => {
    // 仅拦截夹具写入，避免浏览器权限影响复制按钮测试。
    Object.defineProperty(navigator.clipboard, "writeText", {
      value: async (value: string) => {
        if (value !== "artifactory_pat_ui_fixture") throw new Error("invalid clipboard fixture");
      },
    });
  });
  await page.goto("/tenants");
  const account = page.getByRole("dialog", { name: "个人设置", exact: true });
  const openSecurity = async () => {
    await page.getByRole("button", { name: "个人菜单", exact: true }).click();
    await page.getByRole("menuitem", { name: "个人设置", exact: true }).click();
    await account.getByRole("button", { name: "安全", exact: true }).click();
  };
  await openSecurity();
  await expect(account.getByRole("button", { name: "重试", exact: true })).toBeVisible();
  failReads = false;
  await account.getByRole("button", { name: "重试", exact: true }).click();
  await expect(account.getByText("暂无个人访问令牌")).toBeVisible();
  await account.getByRole("button", { name: "创建令牌", exact: true }).click();
  const create = page.getByRole("dialog", { name: "创建个人访问令牌", exact: true });
  await expect(create.getByRole("spinbutton", { name: "有效天数", exact: true })).toHaveValue("30");
  await expect(create.getByRole("checkbox")).toHaveCount(0);
  await create.getByRole("textbox", { name: "令牌名称", exact: true }).fill("  CI  ");
  await create.getByRole("button", { name: "创建令牌", exact: true }).click();
  const secret = page.getByRole("dialog", { name: "保存访问令牌", exact: true });
  await expect(secret.getByText(plaintext, { exact: true })).toBeVisible();
  await secret.getByRole("button", { name: "复制", exact: true }).click();
  await expect(page.getByText("已复制", { exact: true })).toBeVisible();
  await secret.getByRole("button", { name: "已安全保存", exact: true }).click();
  await expect(page.getByText(plaintext, { exact: true })).toHaveCount(0);
  await expect(account.getByRole("row").filter({ hasText: "CI" })).toBeVisible();

  await account.getByRole("button", { name: "关闭对话框", exact: true }).click();
  await openSecurity();
  await expect(page.getByText(plaintext, { exact: true })).toHaveCount(0);
  const revokeButton = account.getByRole("button", { name: "吊销访问令牌 CI", exact: true });
  const revokeDialog = page.getByRole("dialog", { name: "吊销访问令牌", exact: true });
  await revokeButton.click();
  await revokeDialog.getByRole("button", { name: "吊销令牌", exact: true }).click();
  await expect(page.getByText("暂时无法吊销令牌", { exact: true })).toBeVisible();
  await expect(revokeDialog).toBeVisible();
  await revokeDialog.getByRole("button", { name: "吊销令牌", exact: true }).click();
  await expect(revokeDialog).toBeHidden();
  await expect(account.getByRole("row").filter({ hasText: "CI" })).toContainText("已吊销");
  await expect(revokeButton).toHaveCount(0);
});

test("an archived workspace still opens account security from its legacy route", async ({ page }) => {
  await fixtureAPI(page, "viewer");
  await page.route("**/api/v1/tenant", route => route.fulfill({ json: {
    tenant: { id: tenantId, slug: tenantSlug, name: "Build Team", role: "member", status: "archived" },
    project_roles: {},
  } }));
  let oldRequests = 0;
  await page.route("**/api/v1/tokens", route => {
    oldRequests++;
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto(tenantURL("/settings/security"));
  const trigger = page.getByRole("button", { name: "打开个人安全设置", exact: true });
  await expect(trigger).toBeEnabled();
  await trigger.click();
  const account = page.getByRole("dialog", { name: "个人设置", exact: true });
  await expect(account.getByRole("button", { name: "安全", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(account.getByRole("button", { name: "创建令牌", exact: true })).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(account).toBeHidden();
  await expect(trigger).toBeFocused();
  expect(oldRequests).toBe(0);
});

test("a late token list cannot restore a revoked token", async ({ page }) => {
  await fixtureAPI(page);
  await page.route("**/api/v1/tenants", route => route.fulfill({ json: [] }));
  const original: PersonalToken = {
    id: "original",
    name: "Original",
    created_at: "2026-12-01T12:00:00Z",
    expires_at: "2031-12-01T12:00:00Z",
    revoked_at: null,
  };
  const created = { ...original, id: "created", name: "Created" };
  let revoked = false;
  let reads = 0;
  const staleRequested = Promise.withResolvers<void>();
  const releaseStale = Promise.withResolvers<void>();
  await page.route("**/api/v1/auth/tokens", async route => {
    if (route.request().method() === "POST") {
      return route.fulfill({ status: 201, json: { id: created.id, token: "fixture_token" } });
    }
    if (++reads === 1) return route.fulfill({ json: [original] });
    if (reads === 2) {
      staleRequested.resolve();
      await releaseStale.promise;
      return route.fulfill({ json: [created, original] });
    }
    expect(revoked).toBe(true);
    return route.fulfill({ json: [created, { ...original, revoked_at: new Date().toISOString() }] });
  });
  await page.route("**/api/v1/auth/tokens/original", route => {
    expect(route.request().method()).toBe("DELETE");
    revoked = true;
    return route.fulfill({ json: { ok: true } });
  });
  try {
    await page.goto("/tenants");
    await page.getByRole("button", { name: "个人菜单", exact: true }).click();
    await page.getByRole("menuitem", { name: "个人设置", exact: true }).click();
    const account = page.getByRole("dialog", { name: "个人设置", exact: true });
    await account.getByRole("button", { name: "安全", exact: true }).click();
    const originalRow = account.getByRole("row").filter({ hasText: "Original" });
    const revokeButton = originalRow.getByRole("button", { name: "吊销访问令牌 Original" });
    await expect(revokeButton).toBeVisible();
    await account.getByRole("button", { name: "创建令牌", exact: true }).click();
    const create = page.getByRole("dialog", { name: "创建个人访问令牌" });
    await create.getByRole("textbox", { name: "令牌名称" }).fill("Created");
    await create.getByRole("button", { name: "创建令牌", exact: true }).click();
    await staleRequested.promise;
    await page.getByRole("button", { name: "已安全保存" }).click();
    await revokeButton.click();
    await page.getByRole("button", { name: "吊销令牌", exact: true }).click();
    await expect(account.getByRole("row").filter({ hasText: "Created" })).toBeVisible();
    const staleResponse = page.waitForResponse(response =>
      response.url().endsWith("/auth/tokens") && response.request().method() === "GET");
    releaseStale.resolve();
    await (await staleResponse).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(originalRow).toContainText("已吊销");
    await expect(revokeButton).toHaveCount(0);
  } finally {
    releaseStale.resolve();
  }
});
