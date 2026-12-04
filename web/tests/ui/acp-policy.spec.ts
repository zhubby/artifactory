/**
 * [INPUT]: 依赖工作空间、项目和策略 HTTP 夹具。
 * [OUTPUT]: 验证 ACP 设置提交、冲突恢复和作用域切换。
 * [POS]: 管理员设置页的浏览器回归。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { fixtureAPI, project, tenantId, tenantURL } from "./fixtures";

test("ACP settings preserve drafts on conflict and reload before another edit", async ({ page }) => {
  await fixtureAPI(page);
  const requests: unknown[] = [];
  const previous = { enabled: false, model_origins: [] };
  const concurrent = { enabled: true, model_origins: ["https://prior.example"] };
  let workspacePolicy: { enabled: boolean; model_origins: string[] } = previous;
  await page.route("**/api/v1/tenant/acp-policy", route => {
    const request = route.request();
    expect(request.headers()["x-artifactory-tenant"]).toBe(tenantId);
    if (request.method() === "GET") return route.fulfill({ json: workspacePolicy });
    const update = request.postDataJSON();
    requests.push(update);
    if (requests.length === 1) {
      workspacePolicy = concurrent;
      return route.fulfill({ status: 409, json: { error: "ACP policy changed; reload before saving" } });
    }
    workspacePolicy = update.policy;
    return route.fulfill({ json: workspacePolicy });
  });

  await page.goto(tenantURL("/settings/acp"));
  await expect(page.getByRole("heading", { name: "工作空间诊断策略" })).toBeVisible();
  const enabled = page.getByRole("checkbox", { name: "启用 ACP 诊断" });
  const origins = page.getByRole("textbox", { name: /允许的模型来源/ });
  await expect(enabled).not.toBeChecked();
  await enabled.check();
  await origins.fill("https://updated.example");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText("诊断策略已变更。点击取消可读取最新策略，再重新编辑。")).toBeVisible();
  await expect(origins).toHaveValue("https://updated.example");
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await expect(origins).toHaveValue("https://prior.example");
  await enabled.uncheck();
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => requests.length).toBe(2);
  expect(requests).toEqual([
    { expected: previous, policy: { enabled: true, model_origins: ["https://updated.example"] } },
    { expected: concurrent, policy: { enabled: false, model_origins: ["https://prior.example"] } },
  ]);
  await expect(enabled).not.toBeChecked();
});

test("project ACP settings save adapter IDs in display order", async ({ page }) => {
  await fixtureAPI(page);
  const previous = { enabled: false, adapter_priority: [] };
  const updates: unknown[] = [];
  await page.route(`**/api/v1/projects/${project.id}/acp-policy`, route => {
    const request = route.request();
    if (request.method() === "GET") return route.fulfill({ json: previous });
    const update = request.postDataJSON();
    updates.push(update);
    return route.fulfill({ json: update.policy });
  });
  await page.goto(tenantURL(`/projects/${project.slug}/settings/acp`));
  await expect(page.getByRole("heading", { name: "项目诊断策略" })).toBeVisible();
  const priority = page.getByRole("textbox", { name: /适配器优先级/ });
  await page.getByRole("checkbox", { name: "启用 ACP 诊断" }).check();
  await priority.fill(" pi\n\ncodex  \nclaude-code");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(priority).toHaveValue("pi\ncodex\nclaude-code");
  expect(updates).toEqual([
    { expected: previous, policy: { enabled: true, adapter_priority: ["pi", "codex", "claude-code"] } },
  ]);
});
