/**
 * [INPUT]: Playwright、授权项目和跨百条历史的分页夹具。
 * [OUTPUT]: 验证构建、制品和镜像深页、筛选与排序重置。
 * [POS]: 交付目录浏览器合同。数据库测试另验过滤与授权。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { artifact, build, fixtureAPI, project, workspaceURL } from "./fixtures";
import { chooseOption } from "./select-helpers";

for (const kind of ["builds", "artifacts", "images"] as const) {
  test(`project ${kind} reaches history beyond the newest 100`, async ({ page }) => {
    const events = await fixtureAPI(page, "viewer");
    const records = Array.from({ length: 105 }, (_, index) => ({
      label: index === 104 ? "rare-105" : `current-${index + 1}`,
      status: index === 104 ? "failed" : "succeeded",
    }));
    await page.route(`**/api/v1/${kind}?*`, route => {
      const params = new URL(route.request().url()).searchParams;
      expect(params.get("project_id")).toBe(project.id);
      expect(params.get("limit")).toBe("20");
      const offset = Number(params.get("offset"));
      const filtered = records.filter(row => row.label.includes(params.get("q") || "")
        && (!params.has("status") || row.status === params.get("status")));
      if (params.get("order") === "oldest") filtered.reverse();
      const items = filtered.slice(offset, offset + 20).map(({ label, status }) => {
        if (kind === "builds") return { ...build, id: label, requested_ref: label, status };
        if (kind === "artifacts") return { ...artifact, id: label, path: label };
        return { id: label, name: label, repository: "app", digest: "sha256:" + "a".repeat(64),
          platforms: [], project_slug: project.slug, build_number: build.number,
          release_id: build.release_id, release_version: build.release_version, created_at: build.created_at };
      });
      return route.fulfill({ json: { items, total: filtered.length, statuses: ["failed", "succeeded"] } });
    });
    await page.goto(workspaceURL(`/projects/${project.slug}/${kind}`));
    const pages = page.getByRole("navigation", { name: "交付历史分页" });
    await expect(page.locator(".directory-count")).toHaveText("105 项");
    await expect(pages.getByRole("button", { name: "上一页" })).toBeDisabled();
    for (let next = 2; next <= 6; next++) {
      await pages.getByRole("button", { name: "下一页" }).click();
      await expect(pages).toContainText(`第 ${next} / 6 页`);
    }
    await expect(pages.getByRole("button", { name: "下一页" })).toBeDisabled();
    const rare = page.getByText("rare-105", { exact: true });
    await expect(rare).toBeVisible();
    await pages.getByRole("button", { name: "上一页" }).click();
    await expect(pages).toContainText("第 5 / 6 页");
    const input = page.locator(".directory-toolbar input");
    await input.fill("rare");
    await expect(page.locator(".directory-count")).toHaveText("1 项");
    await expect(rare).toBeVisible();
    await input.clear();
    await expect(pages).toContainText("第 1 / 6 页");
    await chooseOption(page.getByRole("combobox", { name: "排序", exact: true }), "oldest");
    await expect(rare).toBeVisible();
    if (kind === "builds") {
      await chooseOption(page.getByRole("combobox", { name: "按状态筛选" }), "failed");
      await expect(page.locator(".directory-count")).toHaveText("1 项");
      await expect(rare).toBeVisible();
    }
    expect(events.writes).toEqual([]);
  });
}
