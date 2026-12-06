/**
 * [INPUT]: 依赖工作空间、项目和策略 HTTP 夹具。
 * [OUTPUT]: 验证模型来源保存、冲突恢复及资源页制品核验策略。
 * [POS]: 管理员设置页的浏览器回归。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { fixtureAPI, project, tenantId, tenantURL } from "./fixtures";

test("agent provider settings preserve model origin drafts on conflict and reload before another edit", async ({ page }) => {
  await fixtureAPI(page);
  const requests: unknown[] = [];
  const previous = { model_origins: [] };
  const concurrent = { model_origins: ["https://prior.example"] };
  let workspacePolicy: { model_origins: string[] } = previous;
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

  await page.goto(tenantURL("/settings/ai"));
  await expect(page.getByRole("heading", { name: "智能体供应商", exact: true, level: 1 })).toBeVisible();
  const form = page.getByRole("heading", { name: "设备 Agent 模型访问" }).locator("..");
  await expect(form).toBeVisible();
  await expect(page.locator('.sidebar a[href$="/settings/acp"]')).toHaveCount(0);
  await expect(form.getByRole("checkbox")).toHaveCount(0);
  const origins = form.getByRole("textbox", { name: /允许的模型来源/ });
  await origins.fill("https://updated.example");
  await form.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText("ACP 策略已变更。点击取消可读取最新策略，再重新编辑。")).toBeVisible();
  await expect(origins).toHaveValue("https://updated.example");
  await form.getByRole("button", { name: "取消", exact: true }).click();
  await expect(origins).toHaveValue("https://prior.example");
  await origins.fill("");
  await form.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => requests.length).toBe(2);
  expect(requests).toEqual([
    { expected: previous, policy: { model_origins: ["https://updated.example"] } },
    { expected: concurrent, policy: { model_origins: [] } },
  ]);
  await expect(origins).toHaveValue("");
});

test("project resources save adapter order and the artifact verification rule", async ({ page }) => {
  await fixtureAPI(page);
  const previous = { adapter_priority: [] };
  let current = previous;
  const updates: unknown[] = [];
  await page.route(`**/api/v1/projects/${project.id}/acp-policy`, route => {
    const request = route.request();
    if (request.method() === "GET") return route.fulfill({ json: current });
    const update = request.postDataJSON();
    updates.push(update);
    current = update.policy;
    return route.fulfill({ json: current });
  });
  await page.goto(tenantURL(`/projects/${project.slug}/settings/resources`));
  const form = page.getByRole("heading", { name: "适配器优先级与制品核验" }).locator("..");
  await expect(form).toBeVisible();
  await expect(page.locator('.sidebar a[href$="/settings/acp"]')).toHaveCount(0);
  await expect(form.getByRole("checkbox")).toHaveCount(2);
  const priority = form.getByRole("textbox", { name: /适配器优先级/ });
  const verify = form.getByRole("checkbox", { name: "原生制品通过核验后才能发布" });
  const verifyNative = form.getByRole("checkbox", { name: "要求原生设备执行制品检查" });
  await expect(verifyNative).toBeDisabled();
  await verify.check();
  await priority.fill(" pi\n\ncodex  \nclaude-code");
  await form.getByRole("button", { name: "保存", exact: true }).click();
  await expect(priority).toHaveValue("pi\ncodex\nclaude-code");
  await expect(verify).toBeChecked();
  await verify.uncheck();
  await expect(verifyNative).toBeDisabled();
  await form.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => updates.length).toBe(2);
  expect(updates).toEqual([
    {
      expected: previous,
      policy: { adapter_priority: ["pi", "codex", "claude-code"], artifact_verification_rule: "identity-v1" },
    },
    {
      expected: { adapter_priority: ["pi", "codex", "claude-code"], artifact_verification_rule: "identity-v1" },
      policy: { adapter_priority: ["pi", "codex", "claude-code"] },
    },
  ]);
});
