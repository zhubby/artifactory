/**
 * [INPUT]: 依赖工作空间、项目和策略 HTTP 夹具。
 * [OUTPUT]: 验证设备继承默认模型、项目策略冲突及制品核验。
 * [POS]: 管理员设置页的浏览器回归。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { fixtureAPI, project, workspaceURL } from "./fixtures";

test("device agents inherit the platform default model without separate source settings", async ({ page }) => {
  await fixtureAPI(page);
  const requests: string[] = [];
  await page.route("**/api/v1/workspace/acp-policy", route => {
    requests.push(route.request().method());
    return route.fulfill({ json: { model_origins: [] } });
  });
  await page.goto(workspaceURL("/settings/ai"));
  await expect(page.getByRole("heading", { name: "智能体供应商", exact: true, level: 1 })).toBeVisible();
  await expect(page.getByText("设备智能体自动使用已启用的平台默认模型。", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "修改模型来源" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "添加模型" })).toBeVisible();
  expect(requests).toEqual([]);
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
  await page.goto(workspaceURL(`/projects/${project.slug}/settings/resources`));
  const summary = page.locator(".management-section").filter({ has: page.getByRole("heading", { name: "智能体优先级与制品核验", exact: true }) });
  await expect(summary.getByText("自动选择", { exact: true })).toBeVisible();
  await expect(summary.locator("form")).toHaveCount(0);
  const edit = summary.getByRole("button", { name: "修改智能体与制品核验", exact: true });
  await edit.click();
  const form = page.getByRole("dialog", { name: "修改智能体与制品核验", exact: true });
  await expect(page.locator('.sidebar a[href$="/settings/acp"]')).toHaveCount(0);
  await expect(form.getByRole("checkbox")).toHaveCount(2);
  const priority = form.getByRole("textbox", { name: /智能体优先级/ });
  const verify = form.getByRole("checkbox", { name: "原生制品通过核验后才能发布" });
  const verifyNative = form.getByRole("checkbox", { name: "要求原生设备执行制品检查" });
  await expect(verifyNative).toBeDisabled();
  await verify.check();
  await priority.fill(" pi\n\ncodex  \nclaude-code");
  await form.getByRole("button", { name: "保存", exact: true }).click();
  await expect(form).toBeHidden();
  await expect(summary.getByRole("list", { name: "智能体优先级", exact: true }).getByRole("listitem")).toHaveText(["pi", "codex", "claude-code"]);
  await expect(summary.getByText("校验 SHA-256 和文件大小", { exact: true })).toBeVisible();
  await edit.click();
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

test("project policy rejects a stale draft and waits for a fresh read before editing", async ({ page }) => {
  await fixtureAPI(page);
  const concurrent = { adapter_priority: ["pi"] };
  let current = { adapter_priority: [] as string[] };
  let failedRead = false;
  await page.route(`**/api/v1/projects/${project.id}/acp-policy`, route => {
    if (route.request().method() === "PATCH") {
      current = concurrent;
      failedRead = true;
      return route.fulfill({ status: 409, json: { error: "ACP policy changed; reload before saving" } });
    }
    if (failedRead) {
      failedRead = false;
      return route.fulfill({ status: 503, json: { error: "Policy temporarily unavailable" } });
    }
    return route.fulfill({ json: current });
  });
  await page.goto(workspaceURL(`/projects/${project.slug}/settings/resources`));
  const edit = page.getByRole("button", { name: "修改智能体与制品核验", exact: true });
  await edit.click();
  const dialog = page.getByRole("dialog", { name: "修改智能体与制品核验", exact: true });
  const priority = dialog.getByRole("textbox", { name: /智能体优先级/ });
  await priority.fill("codex");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("alert").getByText(/智能委派设置已变更/)).toBeVisible();
  await expect(priority).toHaveValue("codex");
  await page.keyboard.press("Escape");
  await page.getByRole("alertdialog").getByRole("button", { name: "放弃修改" }).click();
  await expect(page.getByText("Policy temporarily unavailable")).toBeVisible();
  await expect(edit).toHaveCount(0);
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await edit.click();
  await expect(priority).toHaveValue("pi");
});
