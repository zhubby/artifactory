/**
 * [INPUT]: 依赖有界节点分页和结构化启动元数据夹具。
 * [OUTPUT]: 验证列表默认值、平台与吊销筛选分页、按需读取的元数据分组。
 * [POS]: 节点列表和详情元数据标签的浏览器回归。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import {fixtureAPI, nodes, workspaceURL } from "./fixtures";
import { chooseOption } from "./select-helpers";

test("fleet pagination and search request bounded server pages", async ({
  page,
}) => {
  await fixtureAPI(page);
  await page
    .context()
    .addCookies([
      { name: "artifactory-locale", value: "en", url: "http://127.0.0.1:3100" },
    ]);
  const requests: string[] = [];
  await page.route("**/api/v1/nodes?*", async (route) => {
    const url = new URL(route.request().url());
    requests.push(url.search);
    expect(url.searchParams.get("limit")).toBe("100");
    expect(url.searchParams.get("include_revoked")).toBe("false");
    const offset = Number(url.searchParams.get("offset"));
    const query = url.searchParams.get("q");
    const data = url.searchParams.get("arch") === "arm64"
      ? []
      : query
      ? [{ ...nodes[0], id: "search-result", name: "Search device" }]
      : Array.from({ length: offset === 0 ? 100 : 5 }, (_, index) => ({
          ...nodes[0],
          id: `node-${offset + index}`,
          name: `Device ${offset + index}`,
        }));
    await route.fulfill({ json: data });
  });
  await page.goto(workspaceURL("/nodes"));
  const previous = page.getByRole("button", { name: "Previous", exact: true });
  const next = page.getByRole("button", { name: "Next", exact: true });
  await expect(page.getByText("Device 0", { exact: true })).toBeVisible();
  const grid = page.locator(".node-grid");
  await expect(grid).toHaveClass(/\bis-list\b/);
  await page.getByRole("button", { name: "Card view", exact: true }).click();
  await expect(grid).not.toHaveClass(/\bis-list\b/);
  await page.getByRole("button", { name: "List view", exact: true }).click();
  await expect(previous).toBeDisabled();
  await next.click();
  await expect(page.getByText("Device 100", { exact: true })).toBeVisible();
  await expect(page.getByText("Device 0", { exact: true })).toHaveCount(0);
  await expect(next).toBeDisabled();
  await chooseOption(page.getByRole("combobox", { name: "Filter by operating system", exact: true }), "linux");
  await expect(page).toHaveURL(workspaceURL("/nodes?os=linux"));
  await expect(page.getByText("Device 0", { exact: true })).toBeVisible();
  await expect(previous).toBeDisabled();
  await page
    .getByRole("textbox", { name: "Filter current list" })
    .fill("Search device");
  await expect(page.getByText("Search device", { exact: true })).toBeVisible();
  expect(requests.some((query) => query.includes("offset=100"))).toBe(true);
  expect(requests.at(-1)).toContain("offset=0");
  expect(requests.at(-1)).toContain("q=Search%20device");
  expect(requests.at(-1)).toContain("os=linux");
  await chooseOption(page.getByRole("combobox", { name: "Filter by architecture", exact: true }), "arm64");
  await expect(page).toHaveURL(workspaceURL("/nodes?os=linux&arch=arm64"));
  await expect(grid).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Clear filters", exact: true })).toBeVisible();
  expect(requests.at(-1)).toContain("arch=arm64");
  await page.getByRole("button", { name: "Clear filters", exact: true }).click();
  await expect(page).toHaveURL(workspaceURL("/nodes"));
  await expect(page.getByText("Device 0", { exact: true })).toBeVisible();
  await page.screenshot({
    path: "test-results/ui/node-pagination.png",
    fullPage: true,
  });
});

test("node metadata loads in its detail tab and preserves structured values", async ({
  page,
}) => {
  await fixtureAPI(page);
  await page
    .context()
    .addCookies([
      { name: "artifactory-locale", value: "en", url: "http://127.0.0.1:3100" },
    ]);
  let queries = 0;
  await page.route("**/api/v1/nodes/*/metadata", async (route) => {
    queries++;
    await route.fulfill({
      json: {
        startup_id: "startup-one",
        received_at: "2026-11-14T00:00:00Z",
        metadata: {
          "custom.site": "lab",
          "tools.cargo": { available: true, version: "1.91" },
        },
      },
    });
  });
  await page.goto(workspaceURL("/nodes"));
  await expect(page.getByText("Mac Studio", { exact: true })).toBeVisible();
  expect(queries).toBe(0);
  await page
    .getByRole("button", { name: "View details for Mac Studio", exact: true })
    .click();
  expect(queries).toBe(0);
  await page.getByRole("tab", { name: "Metadata", exact: true }).click();
  await expect(page.getByText("custom.site", { exact: true })).toBeVisible();
  await expect(page.getByText("lab", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "tools.cargo", exact: true })).toBeVisible();
  expect(queries).toBe(1);
  await page.screenshot({
    path: `test-results/ui/node-metadata-${test.info().project.name}.png`,
    fullPage: true,
  });
});
