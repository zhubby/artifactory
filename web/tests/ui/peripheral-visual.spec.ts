/**
 * [INPUT]: 依赖 Playwright、页面路由及测试夹具。
 * [OUTPUT]: 验证认证顶栏账户、入口边界、项目目录空态和全局错误通知。
 * [POS]: 使用模拟 API 的界面浏览器回归入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { fixtureAPI, project, tenantId, tenantURL } from "./fixtures";

for (const locale of ["zh-CN", "en"] as const)
  for (const theme of ["light", "dark"] as const) {
    test(`${locale} ${theme}: entry pages, boundary states and build stages`, async ({ page }, info) => {
      test.setTimeout(120000);
      await fixtureAPI(page);
      await page.context().addCookies([{
        name: "artifactory-locale", value: locale,
        url: info.project.use.baseURL || "http://127.0.0.1:3100",
      }]);
      await page.addInitScript(value => localStorage.setItem("artifactory-theme", value), theme);
      const directory = resolve(process.cwd(), "../.local/workspace-evidence", info.project.name);
      mkdirSync(directory, { recursive: true });
      const capture = async (name: string, current: Page = page) => {
        await expect(current.locator("html")).toHaveAttribute("data-theme", theme);
        await current.evaluate(() => document.fonts.ready);
        await current.evaluate(() => window.scrollTo(0, 0));
        expect(await current.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
        const authHeader = current.locator(".prism-auth-header");
        if (new URL(current.url()).pathname.startsWith("/join/")) {
          const account = authHeader.locator(".account-slot-header .account-trigger");
          await expect(account).toBeVisible();
          await expect(current.locator(".account-trigger")).toHaveCount(1);
          const note = authHeader.locator(".prism-auth-header-end > p");
          if (await note.isVisible()) {
            const noteBox = await note.boundingBox();
            const accountBox = await account.boundingBox();
            expect(noteBox).not.toBeNull();
            expect(accountBox).not.toBeNull();
            expect(noteBox!.x + noteBox!.width).toBeLessThanOrEqual(accountBox!.x);
          }
        }
        await current.screenshot({ path: resolve(directory, `${locale}-${theme}-${name}.png`), fullPage: true, animations: "disabled" });
      };
      for (const path of ["login", "register"]) {
        await page.goto(`/${path}`);
        await expect(page.locator('input[name="username"]')).toBeVisible();
        await capture(path);
      }
      await page.route("**/api/v1/invitations/preview", route => route.fulfill({ json: {
        tenant_id: tenantId, tenant_name: "Build Team", role: "member",
        expires_at: "2027-01-01T00:00:00Z", available: true,
      } }));
      await page.goto("/join/preview");
      await expect(page.getByRole("button", { name: locale === "en" ? "Confirm and join" : "确认加入", exact: true })).toBeVisible();
      await capture("invitation");
      await page.goto("/missing-preview-page");
      await expect(page.getByRole("heading", { name: locale === "en" ? "Page not found" : "页面不存在", exact: true })).toBeVisible();
      await capture("not-found");

      await page.route("**/api/v1/projects", route => route.fulfill({ json: [] }));
      await page.goto(tenantURL("/projects"));
      await expect(page.locator(".empty-state")).toBeVisible();
      await capture("empty-projects");
      await page.unroute("**/api/v1/projects");

      let resume!: () => void;
      const loading = new Promise<void>(resolve => { resume = resolve; });
      await page.route("**/api/v1/projects", async route => {
        await loading;
        await route.fulfill({ json: [project] });
      });
      await page.goto(tenantURL("/"));
      try {
        await expect(page.locator(".loading-state").first()).toBeVisible();
        await capture("loading");
      } finally {
        resume();
      }
      await page.unroute("**/api/v1/projects");
      await page.route("**/api/v1/projects", route => route.fulfill({ status: 403, json: { error: "Access to this workspace is unavailable" } }));
      await page.reload();
      await expect(page.locator('[data-notify][data-kind="error"]')).toContainText("Access to this workspace is unavailable");
      await expect(page.locator(".loading-state")).toHaveCount(0);
      await capture("request-denied");

      await page.unroute("**/api/v1/projects");
      await page.route("**/api/v1/projects/by-slug/desktop-client", route => route.fulfill({ json: {
        ...project,
        name: "DesktopClientEnterpriseEdition".repeat(6),
        repository_url: "https://git.example.com/" + "a-long-repository-path/".repeat(8) + "desktop-client.git",
      } }));
      await page.goto(tenantURL("/projects/desktop-client"));
      await expect(page.getByRole("heading", { level: 1 })).toContainText("DesktopClientEnterpriseEdition");
      await capture("long-project");
      await page.unroute("**/api/v1/projects/by-slug/desktop-client");

      await fixtureAPI(page, "viewer");
      const releases = tenantURL("/projects/desktop-client/releases");
      const createName = locale === "en" ? "Create Release" : "新建版本";
      await page.goto(releases);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.getByRole("button", { name: createName, exact: true })).toHaveCount(0);
      await capture("no-release-permission");

      await fixtureAPI(page);
      await page.goto(releases);
      await page.getByRole("button", { name: createName, exact: true }).click();
      const dialog = page.getByRole("dialog", { name: createName, exact: true });
      await expect(dialog.locator('textarea[name="notes"]')).toBeVisible();
      await capture("release-form");
      await dialog.locator('input[name="version"]').fill("1.2.0-rc.1");
      await dialog.locator('textarea[name="notes"]').fill("Build and verify native signed packages with reproducible delivery names.");
      await capture("release-notes");
    });
  }
