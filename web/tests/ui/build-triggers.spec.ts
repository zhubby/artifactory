/**
 * [INPUT]: 依赖项目夹具、触发配置合同与真实设置组件。
 * [OUTPUT]: 验证四类事件、策略草稿、保存冲突与事件记录。
 * [POS]: 项目构建触发的浏览器回归入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test, type Page } from "@playwright/test";
import type { BuildTriggerInput, BuildTriggerSettings, TriggerRule, WebhookEvent } from "../../src/lib/build-trigger-types";
import { build, fixtureAPI, project, release, workspaceURL } from "./fixtures";
import { chooseOption } from "./select-helpers";

const rule: TriggerRule = {
  id: "22222222-2222-4222-8222-222222222222", name: "Release build", enabled: true,
  event: "release", actions: ["published"], conditions: {},
  version: { mode: "event", value: "tag", prefix: "v" },
  build: { ref: "", goal: "Build the release", target_requirements: [{ kind: "image", key: "image", platforms: ["linux/amd64", "linux/arm64"] }], targets: ["image"], parameters: {} },
};
const configured: BuildTriggerSettings = {
  revision: 7,
  endpoint: { id: "33333333-3333-4333-8333-333333333333", provider: "github", repository_url: project.repository_url, repository_id: "123", enabled: true, secret_configured: true, url: "https://build.example.com/hooks/33333333-3333-4333-8333-333333333333" },
  rules: [rule],
};
const settingsPath = `/projects/${project.id}/build-triggers`;
const eventsPath = `/projects/${project.id}/events`;
const pagePath = workspaceURL(`/projects/${project.slug}/settings/triggers`);

async function triggerAPI(page: Page, initial = configured, events: WebhookEvent[] = []) {
  await fixtureAPI(page);
  let settings = structuredClone(initial);
  const writes: BuildTriggerInput[] = [];
  await page.route(`**/api/v1${settingsPath}`, async route => {
    if (route.request().method() === "GET") return route.fulfill({ json: settings });
    const input: BuildTriggerInput = route.request().postDataJSON();
    writes.push(input);
    settings = { revision: settings.revision + 1, endpoint: { ...configured.endpoint!, ...input.endpoint, repository_id: input.endpoint.repository_id ?? null }, rules: input.rules };
    return route.fulfill({ json: settings });
  });
  await page.route(`**/api/v1${eventsPath}`, route => route.fulfill({ json: events }));
  return writes;
}

test("GitLab configuration saves complete rules and keeps secrets write-only", async ({ page }) => {
  const writes = await triggerAPI(page, { revision: 0, endpoint: null, rules: [] });
  await page.goto(pagePath);
  await page.getByRole("button", { name: "配置构建触发", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "配置构建触发", exact: true });
  await chooseOption(dialog.getByRole("combobox", { name: "提供方", exact: true }), "gitlab");
  await dialog.locator('input[name="secret"]').fill("test-webhook-secret-32-printable-bytes");
  await dialog.getByRole("checkbox", { name: "启用 Webhook 入口", exact: true }).check();
  await dialog.getByRole("button", { name: "添加规则", exact: true }).click();
  await expect(dialog.getByRole("checkbox", { name: "created", exact: true })).toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: "published", exact: true })).not.toBeChecked();
  await dialog.getByRole("textbox", { name: "规则名称", exact: true }).fill("GitLab release");
  await dialog.getByRole("textbox", { name: "构建参数 JSON", exact: true }).fill('{"profile":"production"}');
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ revision: 0, endpoint: { provider: "gitlab", enabled: true }, rules: [{ actions: ["created"], version: { mode: "event", value: "tag", prefix: "v" }, build: { ref: "", targets: ["image"], parameters: { profile: "production" } } }] });
  expect(writes[0].rules[0].build.target_requirements).toEqual(rule.build.target_requirements);
  await page.getByRole("button", { name: "配置构建触发", exact: true }).click();
  await expect(dialog.locator('input[name="secret"]')).toHaveValue("");
  await expect(dialog.getByRole("textbox", { name: "规则名称", exact: true })).toHaveValue("GitLab release");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(writes[1].endpoint).not.toHaveProperty("secret");
});

test("event and version switches retain each draft and protect unsaved edits", async ({ page }) => {
  const writes = await triggerAPI(page);
  await page.goto(pagePath);
  await page.getByRole("button", { name: "配置构建触发", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "配置构建触发", exact: true });
  const event = dialog.getByRole("combobox", { name: "事件类型", exact: true });
  await chooseOption(event, "push");
  await dialog.getByText("匹配条件", { exact: true }).click();
  await dialog.getByRole("textbox", { name: "包含分支", exact: true }).fill("release/*\nmain");
  await chooseOption(event, "pr");
  await dialog.getByRole("textbox", { name: "源分支", exact: true }).fill("feature/*");
  await chooseOption(event, "tag");
  await dialog.getByRole("textbox", { name: "包含 Tag", exact: true }).fill("v*");
  await chooseOption(event, "push");
  await expect(dialog.getByRole("textbox", { name: "包含分支", exact: true })).toHaveValue("release/*\nmain");
  const mode = dialog.getByRole("combobox", { name: "版本策略", exact: true });
  await chooseOption(mode, "fixed");
  await dialog.getByRole("textbox", { name: "版本值", exact: true }).fill("2.3.4");
  await chooseOption(mode, "event");
  await expect(dialog.getByRole("combobox", { name: "版本来源字段", exact: true })).toHaveAttribute("data-value", "tag");
  await chooseOption(mode, "template");
  await dialog.getByRole("textbox", { name: /^版本值/ }).fill("1.0.0-pr.{pr_number}");
  await chooseOption(mode, "fixed");
  await expect(dialog.getByRole("textbox", { name: "版本值", exact: true })).toHaveValue("2.3.4");
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await page.getByRole("alertdialog").getByRole("button", { name: "放弃修改", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(writes).toEqual([]);
});

test("revision conflicts retain the draft and reload after it is discarded", async ({ page }) => {
  await triggerAPI(page);
  let reads = 0;
  await page.route(`**/api/v1${settingsPath}`, route => {
    if (route.request().method() === "PUT") return route.fulfill({ status: 409, json: { error: "trigger configuration changed; reload before saving" } });
    reads++;
    return route.fulfill({ json: { ...configured, revision: reads === 1 ? 7 : 8 } });
  });
  await page.goto(pagePath);
  await page.getByRole("button", { name: "配置构建触发", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "配置构建触发", exact: true });
  await dialog.getByRole("textbox", { name: "规则名称", exact: true }).fill("Local draft");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.locator('[data-notify][data-kind="error"]')).toContainText("配置已被修改");
  await expect(dialog.getByRole("textbox", { name: "规则名称", exact: true })).toHaveValue("Local draft");
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "放弃修改", exact: true }).click();
  await expect.poll(() => reads).toBeGreaterThan(1);
  await page.getByRole("button", { name: "配置构建触发", exact: true }).click();
  await expect(dialog.getByRole("textbox", { name: "规则名称", exact: true })).toHaveValue("Release build");
});

test("event history shows rule outcomes, retries a delivery and opens its build", async ({ page }) => {
  await triggerAPI(page, configured, [{ id: "delivery-main", event: "release", action: "published", status: "completed", reason: null, received_at: build.created_at, runs: [
    { id: "run-success", rule_id: rule.id, rule_name: rule.name, status: "triggered", reason: "matched", version: release.version, release_id: release.id, build_id: build.id },
    { id: "run-skip", rule_id: "rule-skip", rule_name: "Push build", status: "skipped", reason: "event_mismatch", version: null, release_id: null, build_id: null },
  ] }]);
  let retried = false;
  await page.route(`**/api/v1${eventsPath}/delivery-main/retry`, route => { retried = true; return route.fulfill({ json: { queued: true } }); });
  await page.goto(pagePath);
  await expect(page.getByText("Release · 已发布", { exact: true })).toBeVisible();
  await page.getByText("匹配结果 (2)", { exact: true }).click();
  await expect(page.getByText("事件类型与规则不符。", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await expect.poll(() => retried).toBe(true);
  await page.getByRole("button", { name: "查看构建", exact: true }).click();
  await expect(page).toHaveURL(workspaceURL(`/projects/${project.slug}/releases/${release.id}/builds/${build.number}`));
});

test("archived projects keep configuration visible without write actions", async ({ page }) => {
  const writes = await triggerAPI(page);
  await page.route("**/api/v1/projects", route => route.fulfill({ json: [{ ...project, status: "archived", archived_at: build.created_at }] }));
  await page.route(`**/api/v1/projects/by-slug/${project.slug}`, route => route.fulfill({ json: { ...project, status: "archived", archived_at: build.created_at } }));
  await page.goto(pagePath);
  await expect(page.getByRole("heading", { name: "Webhook 入口", exact: true })).toBeVisible();
  await expect(page.getByText(configured.endpoint!.url, { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "配置构建触发", exact: true })).toHaveCount(0);
  expect(writes).toEqual([]);
});

test("saved-rule preview returns match reasons without updating project configuration", async ({ page }) => {
  const writes = await triggerAPI(page);
  let sample: unknown;
  await page.route(`**/api/v1${settingsPath}/preview`, route => {
    sample = route.request().postDataJSON();
    return route.fulfill({ json: [{ rule_id: rule.id, matched: true, reason: "matched", version: "1.2.3", reference: "refs/tags/v1.2.3", version_action: "create" }] });
  });
  await page.goto(pagePath);
  await page.getByRole("button", { name: "预览匹配", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "预览匹配", exact: true });
  await dialog.getByRole("button", { name: "运行预览", exact: true }).click();
  await expect(dialog.getByRole("list", { name: "匹配结果", exact: true })).toContainText("将创建版本 1.2.3");
  await expect(dialog).toContainText("refs/tags/v1.2.3");
  expect(sample).toMatchObject({ event: { event: "release", action: "published", tag: "v1.2.3" } });
  expect(writes).toEqual([]);
});

test("first-read failures end the skeleton and recover through retry", async ({ page }) => {
  await triggerAPI(page);
  let fail = true;
  await page.route(`**/api/v1${settingsPath}`, route => fail
    ? route.fulfill({ status: 503, json: { error: "trigger configuration unavailable" } })
    : route.fulfill({ json: configured }));
  await page.goto(pagePath);
  const endpoint = page.locator("section.panel").filter({ has: page.getByRole("heading", { name: "Webhook 入口", exact: true }) });
  await expect(page.locator('[data-notify][data-kind="error"]')).toContainText("trigger configuration unavailable");
  await expect(endpoint.locator(".loading-state")).toHaveCount(0);
  fail = false;
  await endpoint.getByRole("button", { name: "重试", exact: true }).click();
  await expect(endpoint.getByText(configured.endpoint!.url, { exact: true })).toBeVisible();
});

test("English controls fit a 320px viewport", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.context().addCookies([{ name: "artifactory-locale", value: "en", domain: "127.0.0.1", path: "/" }]);
  await triggerAPI(page);
  await page.goto(pagePath);
  await page.getByRole("button", { name: "Configure build triggers", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Configure build triggers", exact: true });
  await expect(dialog.getByRole("combobox", { name: "Event type", exact: true })).toBeVisible();
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await dialog.getByRole("button", { name: "Save", exact: true }).scrollIntoViewIfNeeded();
  await expect(dialog.getByRole("button", { name: "Save", exact: true })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
