/**
 * [INPUT]: 依赖 shadcn/ui Neutral 主题与隔离 API 夹具。
 * [OUTPUT]: 验证明暗主题、实体弹层和跨层关闭。
 * [POS]: 共享组件的浏览器样式回归。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test, type Locator } from "@playwright/test";
import { fixtureAPI, workspaceURL } from "./fixtures";

async function expectNeutralSurface(locator: Locator, expected: string) {
  await expect.poll(() => locator.evaluate((element, expectedColor) => {
    const context = document.createElement("canvas").getContext("2d")!;
    function pixel(color: string) {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data];
    }
    return JSON.stringify(pixel(getComputedStyle(element).backgroundColor)) === JSON.stringify(pixel(expectedColor));
  }, expected)).toBe(true);
}

for (const theme of ["light", "dark"] as const) {
  test(`${theme}: neutral surfaces and portaled controls preserve keyboard navigation`, async ({ page }, info) => {
    await fixtureAPI(page);
    await page.addInitScript(value => localStorage.setItem("artifactory-theme", value), theme);
    await page.goto(workspaceURL("/projects"));
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await expect(page.locator(".workspace-topbar")).toHaveCSS("background-image", "none");

    const primary = page.getByRole("button", { name: "接入项目", exact: true });
    await expectNeutralSurface(primary, theme === "light" ? "oklch(0.205 0 0)" : "oklch(0.922 0 0)");

    const filter = page.getByRole("combobox", { name: "项目排序", exact: true });
    await filter.click();
    const options = page.getByRole("listbox");
    await expect(options).toBeVisible();
    await expectNeutralSurface(options, theme === "light" ? "oklch(1 0 0)" : "oklch(0.205 0 0)");
    await page.keyboard.press("Escape");
    await expect(options).toBeHidden();
    await expect(filter).toBeFocused();

    await primary.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expectNeutralSurface(dialog, theme === "light" ? "oklch(1 0 0)" : "oklch(0.145 0 0)");
    await page.screenshot({ path: info.outputPath(`neutral-dialog-${theme}.png`) });
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(primary).toBeFocused();
  });
}
