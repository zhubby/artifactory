/**
 * [INPUT]: 依赖镜像执行、发布和凭据 HTTP 夹具和共享 Select 交互助手。
 * [OUTPUT]: 验证双模式计划与执行、真实平台日志、镜像分发、凭据项目切换及秘密清空。
 * [POS]: 镜像控制台的浏览器流程回归。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { chooseOption } from "./select-helpers";
import { expect, test } from "@playwright/test";
import { artifact, build, fixtureAPI, project, release, workspaceURL } from "./fixtures";
import type { Build, ImageExecution, PlanRevision, RecipeTarget } from "../../src/lib/types";
const digest = "sha256:" + "a".repeat(64);
const execution: ImageExecution = {
  id: "image-main", job_id: "image-job", parent_id: null, operation: "build",
  status: "succeeded", spec: { name: "application", platforms: ["linux/amd64", "linux/arm64"] },
  destination_repository: "team/project/images/application", destination_credential: null,
  tags: ["v1"], root_digest: digest, error: null,
};
const credential = { id: "registry-credential", name: "External", kind: "registry", enabled: true };

test("workspace image credentials select a project and honor project lifecycle", async ({ page }, info) => {
  await fixtureAPI(page);
  const archived = { ...project, id: "archived-project", name: "Archived Client", status: "archived" };
  const origin = "https://registry.example.com:5443";
  let name = credential.name;
  const changes: unknown[] = [];
  await page.route("**/api/v1/projects", route => route.fulfill({ json: [project, archived] }));
  await page.route(`**/api/v1/projects/${project.id}/image-credentials`, route => route.fulfill({
    json: [{ ...credential, name, registry_origin: origin }],
  }));
  await page.route(`**/api/v1/projects/${project.id}/image-credentials/${credential.id}`, route => {
    expect(route.request().method()).toBe("PUT");
    const change = route.request().postDataJSON();
    changes.push(change);
    name = change.name;
    return route.fulfill({ json: { ok: true } });
  });
  await page.route(`**/api/v1/projects/${archived.id}/image-credentials`, route => route.fulfill({
    json: [{ ...credential, id: "archive-only", name: "Archived registry" }],
  }));

  await page.goto(workspaceURL("/settings/image-credentials"));
  const main = page.getByRole("main");
  const projectFilter = main.getByRole("combobox", { name: "项目", exact: true });
  await expect(projectFilter).toHaveText(project.name);
  await expect(main.getByText(origin, { exact: true })).toBeVisible();
  await expect(main.locator("form")).toHaveCount(0);

  const add = main.getByRole("button", { name: "新增凭据", exact: true });
  await add.click();
  const editor = page.getByRole("dialog", { name: "新增凭据", exact: true });
  await expect(editor.locator("input[name=name]")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(editor).toBeHidden();
  await expect(add).toBeFocused();

  const edit = main.getByRole("button", { name: "编辑镜像凭据 External", exact: true });
  await edit.click();
  const editDialog = page.getByRole("dialog", { name: "编辑镜像凭据", exact: true });
  const nameField = editDialog.getByRole("textbox", { name: "名称", exact: true });
  await expect(nameField).toHaveValue("External");
  await expect(editDialog.getByText(origin, { exact: true })).toBeVisible();
  await expect(editDialog.locator("input[name=password]")).toBeEmpty();
  await nameField.fill("Renamed registry");
  await editDialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(editDialog).toBeHidden();
  await expect(main.getByRole("heading", { name: "Renamed registry", exact: true })).toBeVisible();
  expect(changes).toEqual([{ name: "Renamed registry" }]);

  await chooseOption(projectFilter, archived.id);
  await expect(main.getByText("Archived registry", { exact: true })).toBeVisible();
  await expect(main.getByText(origin, { exact: true })).toHaveCount(0);
  await expect(add).toHaveCount(0);
  await expect(main.getByRole("button", { name: "停用", exact: true })).toHaveCount(0);
  await chooseOption(projectFilter, project.id);
  await expect(main.getByText(origin, { exact: true })).toBeVisible();
  await expect(add).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBeTruthy();
  await page.screenshot({ path: info.outputPath("workspace-image-credentials.png"), fullPage: true });
});

test("published Release images distribute a fixed version and show independent publication state", async ({ page }, info) => {
  await fixtureAPI(page);
  const external = { ...execution, id: "publication-failed", parent_id: execution.id, operation: "publish", status: "publish_failed", destination_repository: "release/application", destination_credential: credential.id, destination_registry: "https://external.example.com:5443", tags:[release.version] };
  const result = { ...build, status: "succeeded", finished_at: build.created_at, artifacts: [], image_executions: [execution, external], image_registry: "https://images.example.com" };
  const image = {id:"official-image",execution_id:execution.id,name:"application",target:"container",repository:execution.destination_repository,digest,version:release.version,platforms:[{platform:"linux/amd64",digest},{platform:"linux/arm64",digest}]};
  await page.route(`**/api/v1/releases/${release.id}`,route=>route.fulfill({json:{...release,status:"published",selected_build_id:build.id,images:[image],image_registry:result.image_registry}}));
  for (const path of ["projects/by-slug/desktop-client/builds/128", "builds/build-main"])
    await page.route(`**/api/v1/${path}`, route => route.fulfill({ json: result }));
  await page.route("**/api/v1/projects/project-main/image-credentials", route => route.fulfill({ json: [credential] }));
  await page.route("**/api/v1/image-executions/*/logs?*", route => route.fulfill({ json: [{ id: 1, platform: "linux/arm64", text: "verified platform result\n" }] }));
  const publications: unknown[] = [];
  await page.route("**/api/v1/image-executions/image-main/publish", async route => {
    publications.push(route.request().postDataJSON()); await route.fulfill({ json: { id: "new-publication" } });
  });
  await page.goto(workspaceURL(`/projects/desktop-client/releases/${release.id}`));
  await page.getByRole("tab",{name:"交付物",exact:true}).click();
  await expect(page.getByText(`images.example.com/${execution.destination_repository}:${release.version}`,{exact:false})).toBeVisible();
  await expect(page.getByText(`external.example.com:5443/release/application@${digest}`, { exact: false })).toBeVisible();
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable:true,value:{writeText:async(value:string)=>{document.documentElement.dataset.copiedImage=value;}} }));
  await page.locator("article").filter({ hasText: "external.example.com:5443/release/application" }).getByRole("button", { name: "复制", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-copied-image", `external.example.com:5443/release/application@${digest}`);
  await page.getByText("平台构建日志", { exact: true }).first().click();
  await expect(page.getByText("[linux/arm64] verified platform result", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "推送到外部仓库", exact: true }).click();
  const dialog=page.getByRole("dialog");
  await expect(dialog.getByLabel("版本标签（固定）")).toHaveValue(release.version);
  await expect(dialog.getByLabel("版本标签（固定）")).toHaveAttribute("readonly","");
  await chooseOption(dialog.getByRole("combobox",{name:"仓库凭据",exact:true}), credential.id);
  await dialog.getByLabel("目标仓库路径").fill("release/application");
  await dialog.getByRole("button",{name:"推送到外部仓库",exact:true}).click();
  await expect(dialog).not.toBeVisible();
  expect(publications).toEqual([{credential_id:credential.id,repository:"release/application"}]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBeTruthy();
  await page.screenshot({path:info.outputPath("release-image-delivery.png"),fullPage:true});
});

test("registry credential modal preserves failed submissions, clears private inputs and supports revocation", async ({ page }) => {
  await fixtureAPI(page);
  let saved = false, enabled = true;
  let attempts = 0;
  let finishFirstAttempt!: () => void;
  const firstAttempt = new Promise<void>(resolve => { finishFirstAttempt = resolve; });
  await page.route("**/api/v1/projects/project-main/image-credentials", async route => {
    if (route.request().method() === "POST") {
      expect(route.request().postDataJSON()).toEqual({ kind: "registry", name: "External", login: { endpoint: "https://external.example.com", username: "builder", password: "fixture-private-password" } });
      if (++attempts === 1) {
        await firstAttempt;
        return route.fulfill({ status: 503, json: { error: "Credential temporarily unavailable" } });
      }
      saved = true;
      return route.fulfill({ json: { id: credential.id } });
    }
    return route.fulfill({ json: saved ? [{ ...credential, enabled }] : [] });
  });
  await page.route("**/api/v1/projects/project-main/image-credentials/registry-credential", async route => {
    expect(route.request().method()).toBe("DELETE"); enabled = false;
    await route.fulfill({ json: { ok: true } });
  });
  await page.goto(workspaceURL(`/projects/${project.slug}/settings/credentials`));
  await page.getByRole("tab", { name: "镜像凭据", exact: true }).click();
  const section = page.locator(".settings-image-credentials");
  await expect(section.getByRole("heading", { name: "暂无镜像与构建凭据", exact: true })).toBeVisible();
  const trigger = section.getByRole("button", { name: "新增凭据", exact: true });
  const dialog = page.getByRole("dialog", { name: "新增凭据", exact: true });
  await expect(section.locator("form")).toHaveCount(0);
  await trigger.click();
  await expect(dialog.getByLabel("名称", { exact: true })).toBeFocused();
  await dialog.getByLabel("名称", { exact: true }).fill("External");
  await dialog.getByLabel("仓库地址", { exact: true }).fill("https://external.example.com");
  await dialog.getByLabel("用户名", { exact: true }).fill("builder");
  const password = dialog.getByLabel("密码或访问令牌", { exact: true });
  await password.fill("fixture-private-password");
  const submit = dialog.getByRole("button", { name: "新增凭据", exact: true });
  try {
    await submit.click();
    await expect(dialog.getByRole("button", { name: "取消", exact: true })).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
  } finally {
    finishFirstAttempt();
  }
  await expect(page.locator('[data-notify][data-kind="error"]')).toContainText("Credential temporarily unavailable");
  await expect(password).toHaveValue("fixture-private-password");
  await submit.click();
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(section.getByText("registry-credential", { exact: true })).toBeVisible();
  await trigger.click();
  await expect(password).toHaveValue("");
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(section.getByRole("img", { name: "已启用", exact: true })).toBeVisible();
  const disable = section.getByRole("button", { name: "停用", exact: true });
  const confirmation = page.getByRole("dialog", { name: "停用凭据", exact: true });
  await disable.click();
  await expect(confirmation).toContainText(credential.name);
  await expect(confirmation).toContainText(credential.id);
  expect(enabled).toBe(true);
  await confirmation.getByRole("button", { name: "取消", exact: true }).click();
  await expect(confirmation).toBeHidden();
  await expect(disable).toBeFocused();
  expect(enabled).toBe(true);
  await disable.click();
  await confirmation.getByRole("button", { name: "停用凭据", exact: true }).click();
  await expect(confirmation).toBeHidden();
  await expect(section.getByRole("img", { name: "已停用", exact: true })).toBeVisible();
});

for (const theme of ["light", "dark"] as const) test(`${theme}: credential records preserve full references and form drafts on refresh`, async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 375, height: 812 });
  await fixtureAPI(page);
  await page.addInitScript(value => localStorage.setItem("artifactory-theme", value), theme);
  const rows = [
    { ...credential, id: "registry-12345678-1234-1234-1234-123456789012", name: "Production registry with a long credential name" },
    { id: "secret-12345678-1234-1234-1234-123456789012", name: "Dependency token", kind: "secret", enabled: false },
  ];
  let reads = 0;
  await page.route("**/api/v1/projects/project-main/image-credentials", route => { reads++; return route.fulfill({ json: rows }); });
  await page.goto(workspaceURL(`/projects/${project.slug}/settings/credentials`));
  await page.getByRole("tab", { name: "镜像凭据", exact: true }).click();
  const section = page.locator(".settings-image-credentials");
  await expect(section.locator(".settings-image-credential")).toHaveCount(2);
  await expect(section.locator(".settings-image-reference code")).toHaveText(rows.map(row => row.id));
  await expect(section.getByText("BuildKit Secret", { exact: true }).first()).toBeVisible();
  const trigger = section.getByRole("button", { name: "新增凭据", exact: true });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "新增凭据", exact: true });
  const password = dialog.getByLabel("密码或访问令牌", { exact: true });
  await password.fill("fixture-unsaved-secret");
  await expect.poll(() => reads, { timeout: 15000 }).toBeGreaterThan(1);
  await expect(password).toHaveValue("fixture-unsaved-secret");
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  const discard = page.getByRole("alertdialog", { name: "未保存的修改", exact: true });
  await discard.getByRole("button", { name: "继续编辑", exact: true }).click();
  await expect(password).toHaveValue("fixture-unsaved-secret");
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await discard.getByRole("button", { name: "放弃修改", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  for (const button of await section.locator(".settings-image-actions button").all()) {
    const rect = (await button.boundingBox())!;
    expect(rect.width).toBeGreaterThanOrEqual(44);
    expect(rect.height).toBeGreaterThanOrEqual(44);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  expect(await section.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await page.evaluate(() => scrollTo(0, 0));
  await expect(page.locator("main form")).toHaveCount(0);
  await expect(page.getByRole("tabpanel", { name: "镜像凭据", exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath(`image-credentials-${theme}.png`), fullPage: true });
});

test("formal delivery uses server filenames, version links and downloadable manifests", async ({page})=>{
 await fixtureAPI(page);
 const image={id:"verified-image",execution_id:execution.id,release_id:release.id,release_version:release.version,project_id:project.id,name:"application",target:"container",repository:execution.destination_repository,digest,platforms:[{platform:"linux/amd64",digest},{platform:"linux/arm64",digest}],project_slug:project.slug,build_number:build.number,registry:"https://images.example.com",created_at:build.created_at};
 await page.route("**/api/v1/images?*",route=>route.fulfill({json:{items:[image],total:1,statuses:[]}}));
 const filename=`desktop-client-app-${release.version}-macos-arm64.zip`;
 await page.route(`**/api/v1/releases/${release.id}`,route=>route.fulfill({json:{...release,status:"published",selected_build_id:build.id,artifacts:[{...artifact,delivery_filename:filename,release_id:release.id,release_version:release.version}],images:[image],image_registry:image.registry,delivery_manifest:{version:release.version}}}));
 await page.route(`**/api/v1/releases/${release.id}/manifest`,route=>route.fulfill({headers:{"Content-Disposition":`attachment; filename="desktop-client-${release.version}-release.json"`},json:{version:release.version}}));
 await page.route(`**/api/v1/releases/${release.id}/checksums`,route=>route.fulfill({headers:{"Content-Disposition":`attachment; filename="desktop-client-${release.version}-SHA256SUMS"`},contentType:"text/plain",body:`${artifact.sha256}  ${filename}\n`}));
 await page.goto(workspaceURL(`/projects/${project.slug}/images`));
 await expect(page.getByRole("link",{name:release.version,exact:true})).toHaveAttribute("href",workspaceURL(`/projects/${project.slug}/releases/${release.id}`));
 await expect(page.getByRole("link",{name:"#128",exact:true})).toHaveAttribute("href",workspaceURL(`/projects/${project.slug}/releases/${release.id}/builds/128`));
 await page.goto(workspaceURL(`/projects/${project.slug}/releases/${release.id}`));
 await page.getByRole("tab",{name:"交付物",exact:true}).click();
 await expect(page.getByText(filename,{exact:true})).toBeVisible();
 await expect(page.getByText(`images.example.com/${image.repository}@${digest}`,{exact:false})).toBeVisible();
 for(const name of ["版本 Manifest","SHA256SUMS"]){const download=page.waitForEvent("download");await page.getByRole("button",{name,exact:true}).click();const file=await download;expect(file.suggestedFilename()).toBe(name==="SHA256SUMS"?`desktop-client-${release.version}-SHA256SUMS`:`desktop-client-${release.version}-release.json`);}
});

test("candidate build images provide logs without external distribution actions",async({page})=>{
 await fixtureAPI(page);
 await page.route("**/api/v1/projects/by-slug/desktop-client/builds/128",route=>route.fulfill({json:{...build,status:"succeeded",image_executions:[execution],image_registry:"https://images.example.com"}}));
 await page.route("**/api/v1/builds/build-main/logs?*",route=>route.fulfill({json:{logs:[],next_before:null}}));
 await page.goto(workspaceURL(`/projects/${project.slug}/releases/${release.id}/builds/128`));
 await page.getByRole("tab",{name:"制品",exact:true}).click();
 await expect(page.getByRole("button",{name:"推送到外部仓库",exact:true})).toHaveCount(0);
 await expect(page.getByRole("button",{name:"发布版本",exact:true})).toHaveCount(0);
});

for (const buildMode of [undefined, "single_node"] as const) test(`${buildMode ?? "legacy distributed"}: image plans and executions show the build mode and actual log streams`, async ({ page }) => {
  await fixtureAPI(page);
  const image = { ...execution.spec, platforms: ["linux/amd64" as const, "linux/arm64" as const], build_mode: buildMode };
  const target: RecipeTarget = {
    os: "linux", arch: "amd64", application_platform: null, executor: "buildkit", image, steps: [],
  };
  const plan: PlanRevision = {
    id: "image-plan", revision: 1, sha256: "b".repeat(64), created_at: build.created_at,
    contents: { summary: "Build and push the service image", evidence: [], scripts: [], recipe: { version: 1, targets: { container: target } } },
  };
  const result: Build = {
    ...build, status: "succeeded", current_plan_id: plan.id, revision_count: 1, artifacts: [],
    target_requirements: [{ kind: "image", key: "container", platforms: image.platforms }], selected_targets: ["container"],
    jobs: [{ id: execution.job_id, target: "container", status: "succeeded", plan_revision_id: plan.id, target_config: target, attempts: [] }],
    image_executions: [{ ...execution, spec: image }], image_registry: "https://images.example.com",
  };
  await page.route("**/api/v1/projects/by-slug/desktop-client/builds/128", route => route.fulfill({ json: result }));
  await page.route(`**/api/v1/builds/${build.id}/plans`, route => route.fulfill({ json: { plans: [plan], runs: [], events: [] } }));
  await page.route(`**/api/v1/image-executions/${execution.id}/logs?*`, route => route.fulfill({ json: [
    { id: 1, platform: buildMode ? "multi" : "linux/amd64", text: "linux/amd64 build output\n" },
    { id: 2, platform: buildMode ? "multi" : "linux/arm64", text: "linux/arm64 build output\n" },
  ] }));
  await page.goto(workspaceURL(`/projects/${project.slug}/releases/${release.id}/builds/128`));
  const mode = buildMode ? "单节点多平台构建" : "分平台构建";
  await page.getByRole("tab", { name: "计划", exact: true }).click();
  const scheme = page.getByRole("region", { name: "构建方案", exact: true });
  await expect(scheme.getByText(mode, { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "执行", exact: true }).click();
  const executionPanel = page.getByRole("tabpanel", { name: "执行", exact: true }).locator(".build-execution-main");
  await expect(executionPanel.getByText(`构建模式 · ${mode}`, { exact: true })).toBeVisible();
  await executionPanel.getByText("平台构建日志", { exact: true }).click();
  const log = executionPanel.getByRole("log");
  await expect(log).toContainText("linux/amd64 build output");
  await expect(log).toContainText("linux/arm64 build output");
  if (buildMode) {
    await expect(log).toHaveText("[多平台] linux/amd64 build output\n[多平台] linux/arm64 build output\n");
    await expect(executionPanel.getByRole("combobox", { name: "平台", exact: true })).toHaveCount(0);
  } else {
    await chooseOption(executionPanel.getByRole("combobox", { name: "平台", exact: true }), "linux/arm64");
    await expect(log).toContainText("linux/arm64 build output");
    await expect(log).not.toContainText("linux/amd64 build output");
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
});

for (const finishes of [false, true]) test(`slow image log ${finishes ? "completion reads" : "polling"} preserve output without foreground progress`, async ({ page }) => {
  await fixtureAPI(page);
  const publication = { ...execution, id: "publication-running", parent_id: execution.id, operation: "publish", status: "running" };
  await page.route(`**/api/v1/releases/${release.id}`, route => route.fulfill({ json: {
    ...release, status: "published", selected_build_id: build.id,
    images: [{
      id: "official-image", execution_id: execution.id, name: "application", repository: execution.destination_repository,
      digest, version: release.version, platforms: [{ platform: "linux/amd64", digest }],
    }],
  } }));
  await page.route(`**/api/v1/releases/${release.id}/builds`, route => route.fulfill({ json: [{ ...build, status: "succeeded" }] }));
  let details = 0;
  await page.route("**/api/v1/projects/by-slug/desktop-client/builds/128", route => {
    const running = !finishes || ++details === 1;
    return route.fulfill({ json: {
      ...build, status: "succeeded", publish_status: finishes && running ? "pending" : "succeeded",
      image_executions: [{ ...publication, status: running ? "running" : "succeeded" }],
    } });
  });
  let finishInitial!: () => void;
  let finishPoll!: () => void;
  let pollStarted!: () => void;
  const initial = new Promise<void>(resolve => { finishInitial = resolve; });
  const pending = new Promise<void>(resolve => { finishPoll = resolve; });
  const started = new Promise<void>(resolve => { pollStarted = resolve; });
  let reads = 0;
  await page.route("**/api/v1/image-executions/publication-running/logs?*", async route => {
    const first = ++reads === 1;
    if (!first) pollStarted();
    await (first ? initial : pending);
    await route.fulfill({ json: [{ id: first ? 1 : 2, platform: "linux/amd64", text: first ? "existing image output\n" : "next image output\n" }] });
  });
  try {
    await page.goto(workspaceURL(`/projects/desktop-client/releases/${release.id}`));
    await page.getByRole("tab", { name: "交付物", exact: true }).click();
    await page.getByText("平台构建日志", { exact: true }).click();
    const progress = page.getByRole("progressbar");
    await expect(progress).toBeVisible();
    finishInitial();
    await expect(page.getByText("[linux/amd64] existing image output", { exact: false })).toBeVisible();
    await expect(progress).toBeHidden();
    await started;
    if (finishes) await expect(page.locator("article .status-succeeded")).toBeVisible();
    await page.waitForTimeout(350);
    await expect(progress).toBeHidden();
    await expect(page.getByText("[linux/amd64] existing image output", { exact: false })).toBeVisible();
    finishPoll();
    await expect(page.getByText("next image output", { exact: false })).toBeVisible();
  } finally {
    finishInitial();
    finishPoll();
  }
});
