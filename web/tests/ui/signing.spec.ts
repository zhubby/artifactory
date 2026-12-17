/**
 * [INPUT]: 依赖控制台浏览器夹具和签名公开接口和共享 Select 交互助手。
 * [OUTPUT]: 验证侧栏签名分区、弹窗导入凭据、默认方案和制品证据。
 * [POS]: 托管签名的用户流程验收，后端密码学另行验证。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { chooseOption } from "./select-helpers";
import { expect, test } from "@playwright/test";
import { artifact, fixtureAPI, project, workspaceURL, openNavigation } from "./fixtures";
const metadata = {
  identity: "Android Release",
  subject: "CN=Release",
  fingerprint_sha256: "a".repeat(64),
  not_before: 1,
  not_after: 1900000000,
  alias: "release",
  purpose: "application",
  notarization_available: false,
};
const binding = {
  profile: "managed:release",
  platform: "android",
  credential_id: "credential-signing",
  version_id: "version-frozen",
  metadata,
  notarize: false,
  enabled: true,
  credential_enabled: true,
  available: true,
};

test("credential import retains a failed draft and clears it after success", async ({
  page,
}, info) => {
  await fixtureAPI(page);
  await page.route("**/api/v1/signing/profiles", (route) =>
    route.fulfill({ json: [] }),
  );
  let imported = false;
  let submissions = 0;
  await page.route("**/api/v1/signing/credentials", async (route) => {
    if (route.request().method() === "POST") {
      expect(route.request().postDataJSON()).toEqual({
        name: "Release",
        material: {
          kind: "android_keystore",
          file_base64: "dGVzdA==",
          store_password: "private-store-password",
          key_password: "private-key-password",
          alias: "release",
          purpose: "application",
        },
      });
      if (++submissions === 1)
        return route.fulfill({ status: 500, json: { message: "Import unavailable" } });
      imported = true;
      return route.fulfill({ json: { id: binding.credential_id } });
    }
    return route.fulfill({
      json: {
        configured: true,
        credentials: imported
          ? [
              {
                id: binding.credential_id,
                name: "Release",
                platform: "android",
                enabled: true,
                versions: [{ id: binding.version_id, metadata, enabled: true }],
              },
            ]
          : [],
      },
    });
  });
  await page.goto(workspaceURL("/settings/general"));
  await openNavigation(page);
  await page.locator(".sidebar")
    .getByRole("link", { name: "签名管理", exact: true }).click();
  await expect(page).toHaveURL(workspaceURL("/settings/signing"));
  await expect(page.locator('.sidebar a[href$="/settings/signing"]'))
    .toHaveAttribute("aria-current", "page");
  const add = page.getByRole("button", { name: "新增签名", exact: true });
  const dialog = page.getByRole("dialog", { name: "新增签名", exact: true });
  await expect(page.getByLabel("文件密码", { exact: true })).toHaveCount(0);
  await add.click();
  const form = dialog.locator("form");
  await form.getByLabel("凭据名称").fill("Release");
  await form.locator('input[name="file"]').setInputFiles({
    name: "release.p12",
    mimeType: "application/x-pkcs12",
    buffer: Buffer.from("test"),
  });
  await form
    .getByLabel("文件密码", { exact: true })
    .fill("private-store-password");
  await form
    .getByLabel("私钥密码", { exact: true })
    .fill("private-key-password");
  await form.getByLabel("密钥别名").fill("release");
  await form.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => submissions).toBe(1);
  await expect(dialog.getByRole("button", { name: "保存", exact: true })).toBeEnabled();
  await expect(form.getByLabel("文件密码", { exact: true })).toHaveValue("private-store-password");
  await form.getByRole("button", { name: "保存", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(add).toBeFocused();
  await expect(page.getByText("最新版本", { exact: false })).toBeVisible();
  await add.click();
  await expect(dialog.getByLabel("凭据名称")).toHaveValue("");
  await expect(dialog.getByLabel("文件密码", { exact: true })).toHaveValue("");
  await expect(dialog.getByLabel("私钥密码", { exact: true })).toHaveValue("");
  await expect(dialog.locator('input[name="file"]')).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expect(imported).toBe(true);
  await page.screenshot({
    path: info.outputPath("signing-credentials.png"),
    fullPage: true,
  });
});

test("project defaults save profile names and display the fixed identity preview", async ({
  page,
}) => {
  await fixtureAPI(page);
  await page.route("**/api/v1/signing/profiles", (route) =>
    route.fulfill({ json: [binding] }),
  );
  await page.route(
    `**/api/v1/projects/${project.id}/signing-preview`,
    (route) => route.fulfill({ json: [binding] }),
  );
  let saved = false;
  await page.route(
    `**/api/v1/projects/${project.id}/signing-defaults`,
    (route) => {
      expect(route.request().postDataJSON()).toEqual({
        android: "managed:release",
      });
      saved = true;
      return route.fulfill({ json: { ok: true } });
    },
  );
  await page.goto(workspaceURL(`/projects/${project.slug}/settings/general`));
  await openNavigation(page);
  await page.locator(".sidebar")
    .getByRole("link", { name: "签名", exact: true }).click();
  await expect(page).toHaveURL(workspaceURL(`/projects/${project.slug}/settings/signing`));
  await expect(page.locator('.sidebar a[href$="/settings/signing"]'))
    .toHaveAttribute("aria-current", "page");
  await expect(
    page.getByText("Android Release", { exact: false }),
  ).toBeVisible();
  const edit = page.getByRole("button", { name: "修改默认签名方案", exact: true });
  const dialog = page.getByRole("dialog", { name: "修改默认签名方案", exact: true });
  await expect(page.locator(".management-content form")).toHaveCount(0);
  await edit.click();
  await chooseOption(dialog.locator('[role="combobox"][data-name="android"]'), "managed:release");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => saved).toBe(true);
  await expect(dialog).toHaveCount(0);
  await expect(edit).toBeFocused();
});

test("artifact evidence separates certificate verification and notarization", async ({
  page,
}) => {
  await fixtureAPI(page);
  await page.route("**/api/v1/artifacts*", (route) =>
    route.fulfill({
      json: { total: 1, statuses: [], items: [
        {
          ...artifact,
          signing: {
            path: artifact.path,
            sha256: artifact.sha256,
            profile: binding.profile,
            version_id: binding.version_id,
            fingerprint_sha256: metadata.fingerprint_sha256,
            notarized: false,
          },
        },
      ] },
    }),
  );
  await page.goto(workspaceURL(`/projects/${project.slug}/artifacts`));
  await expect(page.getByRole("img", { name: "签名已验证", exact: true })).toHaveText("签名已验证");
  await expect(page.getByRole("img", { name: "未要求公证", exact: true })).toHaveText("未要求公证");
});

test("existing defaults survive an asynchronously loaded profile list", async ({
  page,
}) => {
  await fixtureAPI(page);
  await page.route(`**/api/v1/projects/by-slug/${project.slug}`, (route) =>
    route.fulfill({
      json: { ...project, signing_defaults: { android: binding.profile } },
    }),
  );
  let releaseProfiles!: () => void;
  const pending = new Promise<void>((resolve) => {
    releaseProfiles = resolve;
  });
  await page.route("**/api/v1/signing/profiles", async (route) => {
    await pending;
    await route.fulfill({ json: [binding] });
  });
  await page.route(
    `**/api/v1/projects/${project.id}/signing-preview`,
    (route) => route.fulfill({ json: [binding] }),
  );
  let saved: unknown;
  await page.route(
    `**/api/v1/projects/${project.id}/signing-defaults`,
    (route) => {
      saved = route.request().postDataJSON();
      return route.fulfill({ json: { ok: true } });
    },
  );
  await page.goto(workspaceURL(`/projects/${project.slug}/settings/signing`));
  await expect(
    page.getByRole("heading", { name: "默认签名方案", exact: true }),
  ).toBeVisible();
  const dialog = page.getByRole("dialog", { name: "修改默认签名方案", exact: true });
  try {
    await page.getByRole("button", { name: "修改默认签名方案", exact: true }).click();
    await expect(dialog.locator(".loading-state")).toBeVisible();
    await expect(dialog.locator("form")).toHaveCount(0);
  } finally {
    releaseProfiles();
  }
  await expect(dialog.locator('[role="combobox"][data-name="android"]')).toHaveAttribute("data-value", binding.profile);
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => saved).toEqual({ android: binding.profile });
});

test("an unavailable current default stays explicit until the user clears it", async ({
  page,
}) => {
  await fixtureAPI(page);
  await page.route(`**/api/v1/projects/by-slug/${project.slug}`, (route) =>
    route.fulfill({
      json: { ...project, signing_defaults: { android: binding.profile } },
    }),
  );
  const unavailable = { ...binding, available: false };
  await page.route("**/api/v1/signing/profiles", (route) =>
    route.fulfill({ json: [unavailable] }),
  );
  await page.route(
    `**/api/v1/projects/${project.id}/signing-preview`,
    (route) => route.fulfill({ json: [unavailable] }),
  );
  let saved: unknown;
  await page.route(
    `**/api/v1/projects/${project.id}/signing-defaults`,
    (route) => {
      saved = route.request().postDataJSON();
      return route.fulfill({ json: { ok: true } });
    },
  );
  await page.goto(workspaceURL(`/projects/${project.slug}/settings/signing`));
  await expect(
    page.getByRole("img", {
      name: "当前方案不可用，请检查凭据、版本及证书有效期。",
      exact: true,
    }),
  ).toBeVisible();
  const edit = page.getByRole("button", { name: "修改默认签名方案", exact: true });
  const dialog = page.getByRole("dialog", { name: "修改默认签名方案", exact: true });
  await edit.click();
  const preset = dialog.locator('[role="combobox"][data-name="android"]');
  await expect(preset).toHaveAttribute("data-value", binding.profile);
  await chooseOption(preset, "");
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await page.getByRole("alertdialog", { name: "未保存的修改" })
    .getByRole("button", { name: "放弃修改", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(edit).toBeFocused();
  await edit.click();
  await expect(preset).toHaveAttribute("data-value", binding.profile);
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => saved).toEqual({ android: binding.profile });
});
