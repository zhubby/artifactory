/**
 * [INPUT]: 依赖 Playwright、模拟注册配置和共享 Select 交互助手。
 * [OUTPUT]: 验证偏好持久化、登录草稿与笔记本布局。
 * [POS]: 认证页偏好字段的浏览器回归。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { chooseOption } from "./select-helpers";
import { expect, test, type Page } from "@playwright/test";

async function openLogin(page: Page) {
  await page.route("**/api/v1/auth/config", route => route.fulfill({ json: { registration_enabled: true } }));
  await page.goto("/login");
}

async function openPreferences(page: Page) {
  const mobileTrigger = page.getByRole("button", {
    name: /^(界面偏好|Interface preferences)$/,
  });
  if (await mobileTrigger.isVisible()) await mobileTrigger.click();
}

test("login preferences keep icons clear of text on a compact laptop", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Uses desktop pointer and viewport");
  await page.setViewportSize({ width: 1280, height: 700 });
  await openLogin(page);
  await page.evaluate(() => document.fonts.ready);
  for (const name of ["界面语言", "主题"]) {
    const control = page.getByRole("combobox", { name, exact: true });
    const icon = control.locator(".select-leading-icon");
    const value = control.locator(".select-value");
    await expect(icon).toBeVisible();
    const [iconBox, valueBox] = await Promise.all([icon.boundingBox(), value.boundingBox()]);
    expect(valueBox!.x - (iconBox!.x + iconBox!.width)).toBeGreaterThanOrEqual(6);
    expect(Math.abs(iconBox!.y + iconBox!.height / 2 - valueBox!.y - valueBox!.height / 2)).toBeLessThanOrEqual(1);
    expect(await value.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  }
  await expect(page.locator('form button[type="submit"]')).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("contentinfo")).toBeInViewport({ ratio: 1 });
});

test("language preference preserves a login draft and renders the saved locale on the server", async ({
  page,
}) => {
  await openLogin(page);
  await page.locator('input[name="username"]').fill("retained-user");
  await page.locator('input[name="password"]').fill("retained-password");
  await openPreferences(page);
  await chooseOption(page.getByRole("combobox", { name: "界面语言", exact: true }), "en");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  if (await page.getByRole("dialog").isVisible())
    await page.keyboard.press("Escape");
  await expect(
    page.getByRole("heading", { name: "Sign in to the build console" }),
  ).toBeVisible();
  await expect(page.locator('input[name="username"]')).toHaveValue(
    "retained-user",
  );
  await expect(page.locator('input[name="password"]')).toHaveValue(
    "retained-password",
  );
  const response = await page.request.get("/login");
  expect(await response.text()).toContain('lang="en"');
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Sign in to the build console" }),
  ).toBeVisible();
});

test("theme selection persists and system mode reacts without losing the login draft", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await openLogin(page);
  await page.locator('input[name="username"]').fill("theme-draft");
  await openPreferences(page);
  await chooseOption(page.getByRole("combobox", { name: "主题", exact: true }), "light");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(page.locator('input[name="username"]')).toHaveValue(
    "theme-draft",
  );
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await openPreferences(page);
  await chooseOption(page.getByRole("combobox", { name: "主题", exact: true }), "system");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
});
