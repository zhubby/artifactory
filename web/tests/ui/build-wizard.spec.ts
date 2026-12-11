/**
 * [INPUT]: 依赖独立 Release 说明、Build 目标、源码夹具和共享下拉。
 * [OUTPUT]: 验证版本列表状态与构建入口、版本创建、构建合同及单构建交付。
 * [POS]: Release 与 Build 职责边界的浏览器回归。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { build, fixtureAPI, project, release, workspaceURL, openNavigation } from "./fixtures";
import { compareReleaseVersions, isReleaseVersion } from "../../src/lib/releases";
import { validBuildTargets } from "../../src/lib/build-targets";
import type { Release } from "../../src/lib/types";
const path = `/projects/${project.slug}/releases/${release.id}`;
const defaultTargets = [
  {kind:"native",key:"linux-amd64",os:"linux",arch:"amd64",application_platform:"linux",artifact_key:"app"},
  {kind:"image",key:"image",platforms:["linux/amd64","linux/arm64"]},
];

test("strict SemVer rejects normalization and orders prerelease identifiers numerically", () => {
  for (const version of ["1.2.0","1.2.0-rc.1","0.0.0","1.0.0-0","1.0.0-01a"]) expect(isReleaseVersion(version),version).toBe(true);
  for (const version of ["v1.2.0","01.2.0","1.02.0","1.2.03","1.2.0-01","1.2.0+abc","1.2","1.2.0 ","1.2.0-中文","1.2.0-"+"a".repeat(100)]) expect(isReleaseVersion(version),version).toBe(false);
  const versions = ["2.0.0","1.2.0-rc.10","1.2.0-rc.2","1.2.0","1.2.0-alpha","1.2.0-rc.1"];
  expect(versions.sort(compareReleaseVersions)).toEqual(["1.2.0-alpha","1.2.0-rc.1","1.2.0-rc.2","1.2.0-rc.10","1.2.0","2.0.0"]);
});


test("build target validation rejects duplicate keys and mismatched hosts", () => {
  expect(validBuildTargets(build.target_requirements)).toBe(true);
  expect(validBuildTargets([...build.target_requirements, ...build.target_requirements])).toBe(false);
  expect(validBuildTargets([{kind:"native",key:"ios",os:"linux",arch:"arm64",application_platform:"ios"}])).toBe(false);
  expect(validBuildTargets([{kind:"image",key:"image",platforms:[]}])).toBe(false);
});

test("project overview creates a Release in place using version and multiline notes", async ({page}) => {
  const events = await fixtureAPI(page);
  let payload: unknown;
  await page.route(`**/api/v1/projects/${project.id}/releases`, async route => {
    payload = route.request().postDataJSON(); await route.fulfill({json:release});
  });
  await page.goto(workspaceURL(`/projects/${project.slug}`));
  await openNavigation(page);
  await expect(page.locator(".sidebar").getByRole("group", { name: "构建与交付" }).getByRole("link")).toHaveText(["构建", "原生制品", "镜像"]);
  if (page.viewportSize()!.width < 1024) await page.keyboard.press("Escape");
  await page.getByRole("button",{name:"新建版本",exact:true}).click();
  const dialog = page.getByRole("dialog", { name: "新建版本", exact: true });
  await expect(dialog).toBeVisible();
  await expect(page).toHaveURL(workspaceURL(`/projects/${project.slug}`));
  await dialog.locator('input[name="version"]').fill("v1.2.0");
  await dialog.locator('textarea[name="notes"]').fill("Changes\nDelivery notes");
  await dialog.getByRole("button",{name:"新建版本",exact:true}).click();
  await expect(page.locator('[data-notify][data-kind="error"]')).toContainText("严格 SemVer");
  expect(payload).toBeUndefined();
  await dialog.locator('input[name="version"]').fill("1.2.0-rc.1");
  await dialog.getByRole("button",{name:"新建版本",exact:true}).click();
  await expect(page).toHaveURL(workspaceURL(path));
  await expect(dialog).toHaveCount(0);
  expect(payload).toEqual({version:"1.2.0-rc.1",notes:"Changes\nDelivery notes"});
  expect(events.writes).toEqual([]);
});

for (const status of ["draft", "publishing", "published", "publish_failed"] as const) test(`${status} Release edits only notes`,async({page})=>{
  await fixtureAPI(page);
  let saved: Release = {...release,status};
  const writes:unknown[]=[];
  await page.route(`**/api/v1/releases/${release.id}`,async route=>{
    if(route.request().method()==="PATCH") { const body=route.request().postDataJSON(); writes.push(body); saved={...saved,...body}; }
    await route.fulfill({json:saved});
  });
  await page.goto(workspaceURL(path));
  await page.getByRole("button",{name:"编辑说明",exact:true}).click();
  const dialog=page.getByRole("dialog");
  await expect(dialog.locator('input[name="version"]')).toHaveAttribute("readonly","");
  await expect(dialog.locator('input[name="ref"]')).toHaveCount(0);
  await dialog.locator('textarea[name="notes"]').fill("Updated notes\nAnother line");
  await dialog.getByRole("button",{name:"保存说明",exact:true}).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("Updated notes\nAnother line",{exact:true})).toBeVisible();
  expect(writes).toEqual([{notes:"Updated notes\nAnother line"}]);
});

test("polling preserves unsaved notes and a failed save retains the input",async({page})=>{
  await fixtureAPI(page);
  let saved = release;
  const writes:unknown[]=[];
  await page.route(`**/api/v1/releases/${release.id}`,async route=>{
    if(route.request().method()==="PATCH") { writes.push(route.request().postDataJSON()); return route.fulfill({status:503,json:{error:"notes temporarily unavailable"}}); }
    await route.fulfill({json:saved});
  });
  await page.goto(workspaceURL(path));
  await page.getByRole("button",{name:"编辑说明",exact:true}).click();
  const dialog=page.getByRole("dialog");
  await dialog.locator('textarea[name="notes"]').fill("Keep my unsaved notes");
  saved={...release,status:"published",notes:"Another editor saved this"};
  await expect(page.getByText("Another editor saved this",{exact:true})).toBeVisible({timeout:10000});
  await expect(dialog.locator('textarea[name="notes"]')).toHaveValue("Keep my unsaved notes");
  await dialog.getByRole("button",{name:"保存说明",exact:true}).click();
  await expect(page.locator('[data-notify][data-kind="error"]')).toContainText("notes temporarily unavailable");
  expect(writes).toEqual([{notes:"Keep my unsaved notes"}]);
  await expect(dialog.locator('textarea[name="notes"]')).toHaveValue("Keep my unsaved notes");
});

test("a build submits its own tag, targets and natural-language requirements",async({page})=>{
  const events=await fixtureAPI(page); const writes:unknown[]=[];
  await page.route(`**/api/v1/releases/${release.id}/builds`,async route=>{
    if(route.request().method()==="POST") { writes.push(route.request().postDataJSON()); return route.fulfill({json:build}); }
    return route.fulfill({json:[build]});
  });
  await page.goto(workspaceURL(path));
  await page.getByRole("button",{name:"发起构建",exact:true}).click();
  const dialog=page.getByRole("dialog");
  await expect(dialog.locator('textarea[name="goal"]')).toHaveCount(0);
  await dialog.locator('input[name="ref"]').fill("refs/tags/v1.2.0");
  await dialog.locator('input[name="ref"]').press("Enter");
  await dialog.getByRole("button",{name:"继续",exact:true}).click();
  await dialog.getByRole("button",{name:"继续",exact:true}).click();
  const instructions = "使用生产配置构建。\n只收集最终发布文件。";
  await dialog.getByRole("textbox", { name: "补充构建要求", exact: true }).fill(instructions);
  await dialog.getByRole("button",{name:"确认发起构建",exact:true}).click();
  await expect(page).toHaveURL(workspaceURL(`${path}/builds/${build.number}`));
  expect(writes).toEqual([{
    ref: "refs/tags/v1.2.0",
    goal: `构建本项目，并收集所选平台的可分发产物。\n\n补充要求\n${instructions}`,
    targets: ["linux-amd64", "image"],
    target_requirements: defaultTargets,
    parameters: {},
  }]);
  expect(events.writes).toEqual([]);
});

test("publication selects one successful build across independent source and target contracts",async({page})=>{
  await fixtureAPI(page);
  const current={...build,id:"build-current",number:131,status:"succeeded",requested_ref:"refs/heads/release/v1"};
  const previous={...build,id:"build-old",number:130,status:"succeeded",requested_ref:"refs/tags/v1.1.0",target_requirements:[{kind:"image",key:"image",platforms:["linux/amd64"]}],selected_targets:["image"]};
  let saved: Release=release; const writes:unknown[]=[];
  await page.route(`**/api/v1/releases/${release.id}`,route=>route.fulfill({json:saved}));
  await page.route(`**/api/v1/releases/${release.id}/builds`,route=>route.fulfill({json:[current,previous,{...build,id:"failed-current",number:132,status:"failed"}]}));
  await page.route(`**/api/v1/releases/${release.id}/publish`,async route=>{writes.push(route.request().postDataJSON());saved={...saved,status:"published",selected_build_id:previous.id};await route.fulfill({json:saved});});
  await page.goto(workspaceURL(path));
  await page.getByRole("button",{name:"正式发布",exact:true}).click();
  const dialog=page.getByRole("dialog");
  await dialog.getByRole("combobox").click();
  const options=page.getByRole("listbox").getByRole("option");
  await expect(options).toHaveCount(2);
  await expect(options.nth(0)).toContainText(`refs/heads/release/v1 · ${build.commit_sha} · macos (darwin/arm64)`);
  await expect(options.nth(1)).toContainText("refs/tags/v1.1.0");
  await expect(options.nth(1)).toContainText("image (linux/amd64)");
  await options.nth(1).click();
  await dialog.getByRole("button",{name:"确认正式发布",exact:true}).click();
  await expect(page.getByRole("button",{name:"编辑说明",exact:true})).toBeVisible();
  await expect(page.getByRole("button",{name:"发起构建",exact:true})).toHaveCount(0);
  expect(writes).toEqual([{build_id:previous.id}]);
});

test("failed publication retries the same selected delivery",async({page})=>{
  await fixtureAPI(page); const writes:unknown[]=[];
  let failed: Release={...release,status:"publish_failed",selected_build_id:"build-frozen",publish_error:"registry temporarily unavailable"};
  await page.route(`**/api/v1/releases/${release.id}`,route=>route.fulfill({json:failed}));
  await page.route(`**/api/v1/releases/${release.id}/publish`,async route=>{writes.push(route.request().postDataJSON());failed={...failed,status:"publishing"};await route.fulfill({json:failed});});
  await page.goto(workspaceURL(path));
  await page.getByRole("button",{name:"重试正式发布",exact:true}).click();
  await expect(page.getByRole("dialog").getByRole("combobox")).toHaveCount(0);
  await page.getByRole("button",{name:"确认正式发布",exact:true}).click();
  await expect(page.getByText("正在冻结并发布所选构建的交付物。说明仍可编辑。",{exact:true})).toBeVisible();
  expect(writes).toEqual([{build_id:"build-frozen"}]);
});

test("Release list searches notes and sorts SemVer",async({page})=>{
  await fixtureAPI(page);
  await page.route("**/api/v1/releases?*",route=>route.fulfill({json:[{...release,id:"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",version:"1.2.0-rc.10",notes:"older candidate"},{...release,id:"cccccccc-cccc-4ccc-8ccc-cccccccccccc",version:"1.2.0",notes:"needle notes"},{...release,version:"1.2.0-rc.2"}]}));
  await page.goto(workspaceURL(`/projects/${project.slug}/releases`));
  const versions = page.getByRole("region", { name: "版本", exact: true }).locator("tbody a");
  await expect(versions).toHaveText(["1.2.0","1.2.0-rc.10","1.2.0-rc.2"]);
  await page.locator('.workspace-filter input').fill("needle");
  await expect(versions).toHaveText(["1.2.0"]);
});

test("the version list starts a build for the selected pre-release", async ({ page }) => {
  const events = await fixtureAPI(page);
  const listURL = workspaceURL(`/projects/${project.slug}/releases`);
  const otherDraft: Release = { ...release, id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", version: "1.3.0" };
  const publishing: Release = { ...release, id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", version: "1.1.0", status: "publishing" };
  const failed: Release = { ...release, id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", version: "1.0.0", status: "publish_failed" };
  const published: Release = { ...release, id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", version: "0.9.0", status: "published" };
  await page.route("**/api/v1/releases?*", route => route.fulfill({ json: [release, otherDraft, publishing, failed, published] }));
  const writes: unknown[] = [];
  await page.route(`**/api/v1/releases/${release.id}/builds`, async route => {
    if (route.request().method() !== "POST") return route.fallback();
    writes.push(route.request().postDataJSON());
    return route.fulfill({ json: build });
  });

  await page.goto(listURL);
  const table = page.getByRole("region", { name: "版本", exact: true });
  const row = (version: string) => table.getByRole("row").filter({ has: page.getByRole("link", { name: version, exact: true }) });
  const startBuild = { name: "发起构建", exact: true } as const;
  await expect(table.getByRole("columnheader", { name: "操作", exact: true })).toBeVisible();
  await expect(row(release.version).getByRole("img", { name: "pre-release", exact: true })).toBeVisible();
  await expect(row(otherDraft.version).getByRole("button", startBuild)).toBeVisible();
  for (const sealed of [publishing, failed, published]) {
    await expect(row(sealed.version).getByRole("img", { name: sealed === published ? "release" : "pre-release", exact: true })).toBeVisible();
    await expect(row(sealed.version).getByRole("button", startBuild)).toHaveCount(0);
  }

  const statusFilter = page.getByRole("combobox", { name: "按状态筛选", exact: true });
  await statusFilter.click();
  const options = page.getByRole("listbox").getByRole("option");
  await expect(options).toHaveCount(3);
  await expect(options.filter({ hasText: /^pre-release$/ })).toHaveCount(1);
  await page.getByRole("option", { name: "release", exact: true }).click();
  const versions = table.locator("tbody a");
  await expect(versions).toHaveText([published.version]);
  await statusFilter.click();
  await page.getByRole("option", { name: "pre-release", exact: true }).click();
  await expect(versions).toHaveText([otherDraft.version, release.version, publishing.version, failed.version]);

  await row(release.version).getByRole("button", startBuild).click();
  const dialog = page.getByRole("dialog", startBuild);
  await expect(dialog.getByText(`版本 ${release.version}`, { exact: true })).toBeVisible();
  await expect(page).toHaveURL(listURL);
  expect(writes).toEqual([]);

  const source = dialog.locator('input[name="ref"]');
  await source.fill("refs/heads/main");
  await source.press("Enter");
  await dialog.getByRole("button", { name: "继续", exact: true }).click();
  await dialog.getByRole("button", { name: "继续", exact: true }).click();
  await dialog.getByRole("button", { name: "确认发起构建", exact: true }).click();
  await expect(page).toHaveURL(workspaceURL(`${path}/builds/${build.number}`));
  expect(writes).toEqual([expect.objectContaining({ ref: "refs/heads/main", target_requirements: defaultTargets })]);
  expect(events.writes).toEqual([]);
});

test("Release notes expand with the keyboard without resizing the version row", async ({ page }, info) => {
  await fixtureAPI(page);
  const notes = "Release summary\n" + "Delivery detail with full evidence. ".repeat(70) + "\nFinal retained note.";
  await page.route("**/api/v1/releases?*", route => route.fulfill({ json: [{ ...release, notes }] }));
  await page.goto(workspaceURL(`/projects/${project.slug}/releases`));
  const table = page.getByRole("region", { name: "版本", exact: true });
  await expect(table).toHaveAttribute("tabindex", "0");
  const row = table.locator("tbody tr:not(.record-detail)");
  const disclosure = row.getByRole("button", { name: /展开完整摘要/ });
  const detail = table.locator(".record-detail");
  await expect(disclosure).toHaveAttribute("aria-expanded", "false");
  await expect(detail).toBeHidden();
  const initialHeight = (await row.boundingBox())!.height;
  await disclosure.focus();
  await page.keyboard.press("Enter");
  const collapse = row.getByRole("button", { name: /收起摘要/ });
  await expect(collapse).toHaveAttribute("aria-expanded", "true");
  await expect(collapse).toBeFocused();
  await expect(detail).toBeVisible();
  await expect(detail.locator(".release-notes-body")).toHaveText(notes);
  expect((await row.boundingBox())!.height).toBe(initialHeight);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await page.screenshot({ path: info.outputPath("release-notes-expanded.png"), fullPage: true });
  await page.keyboard.press("Enter");
  await expect(disclosure).toHaveAttribute("aria-expanded", "false");
  await expect(detail).toBeHidden();
});

for (const role of ["viewer","archived"] as const) test(`${role} contexts expose no release mutation`,async({page})=>{
  const events=await fixtureAPI(page,role === "viewer" ? "viewer" : "admin");
  if(role === "archived") await page.route(`**/api/v1/projects/by-slug/${project.slug}`,route=>route.fulfill({json:{...project,status:"archived"}}));
  await page.goto(workspaceURL(path));
  for(const name of ["编辑说明","发起构建","正式发布"]) await expect(page.getByRole("button",{name,exact:true})).toHaveCount(0);
  await page.goto(workspaceURL(`/projects/${project.slug}/releases/new`));
  await expect(page).toHaveURL(workspaceURL(`/projects/${project.slug}/releases`));
  await expect(page.getByRole("heading", { name: "版本", level: 1, exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "新建版本", exact: true })).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "新建版本", exact: true })).toHaveCount(0);
  const table = page.getByRole("region", { name: "版本", exact: true });
  await expect(table.getByRole("link", { name: release.version, exact: true })).toBeVisible();
  await expect(table.getByRole("columnheader", { name: "操作", exact: true })).toBeVisible();
  await expect(table.getByRole("button", { name: "发起构建", exact: true })).toHaveCount(0);
  expect(events.writes).toEqual([]);
});
test("versions list opens a focused Release form with version and notes only", async ({ page }) => {
  const events = await fixtureAPI(page);
  const list = workspaceURL(`/projects/${project.slug}/releases`);
  await page.goto(list);
  const trigger = page.locator("main .page-title").getByRole("button", { name: "新建版本", exact: true });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "新建版本", exact: true });
  await expect(page).toHaveURL(list);
  await expect(dialog.locator('input[name="version"]')).toBeFocused();
  await expect(dialog.locator('textarea[name="notes"]')).toBeVisible();
  await expect(dialog.locator('input[name="ref"]')).toHaveCount(0);
  await expect(dialog.locator('textarea[name="goal"]')).toHaveCount(0);
  const notes = dialog.locator('textarea[name="notes"]');
  await notes.fill("Keep these notes");
  const confirmation = page.getByRole("alertdialog", { name: "未保存的修改", exact: true });
  await page.keyboard.press("Escape");
  await confirmation.getByRole("button", { name: "继续编辑", exact: true }).click();
  await expect(confirmation).toHaveCount(0);
  await expect(notes).toHaveValue("Keep these notes");
  await dialog.getByRole("button", { name: "关闭对话框", exact: true }).click();
  await confirmation.getByRole("button", { name: "放弃修改", exact: true }).click();
  await expect(confirmation).toHaveCount(0);
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(page).toHaveURL(list);
  await trigger.click();
  await expect(notes).toHaveValue("");
  expect(events.writes).toEqual([]);
});

test("each build chooses its own source and target contract", async ({ page }) => {
  await fixtureAPI(page);
  await page.goto(workspaceURL(path));
  await page.getByRole("button", { name: "发起构建", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.locator('input[name="ref"]').fill("refs/heads/main");
  await dialog.locator('input[name="ref"]').press("Enter");
  await dialog.getByRole("button", { name: "继续", exact: true }).click();
  await expect(dialog.getByRole("checkbox", { name: "原生制品", exact: true })).toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: "OCI 镜像", exact: true })).toBeChecked();
});

test("published Release notes remain editable", async ({ page }) => {
  await fixtureAPI(page);
  await page.route(`**/api/v1/releases/${release.id}`, route => route.fulfill({ json: { ...release, status: "published" } }));
  await page.goto(workspaceURL(path));
  await expect(page.getByRole("button", { name: "编辑说明", exact: true })).toBeVisible();
});


for (const status of ["draft", "publishing", "published", "publish_failed"] as const) test(`${status} controls execution retry while retaining build source and targets`, async ({ page }) => {
  await fixtureAPI(page);
  const failed = {...build, status:"failed", jobs:build.jobs?.map(job => ({...job,status:"failed"}))};
  await page.route(`**/api/v1/releases/${release.id}`, route => route.fulfill({json:{...release,status}}));
  await page.route(`**/api/v1/projects/by-slug/${project.slug}/builds/${build.number}`, route => route.fulfill({json:failed}));
  await page.goto(workspaceURL(`${path}/builds/${build.number}`));
  await page.getByRole("tab", {name:"执行",exact:true}).click();
  const metadata = page.locator(".build-detail-meta");
  await expect(metadata).toContainText(build.requested_ref);
  await expect(metadata.locator("code")).toHaveAttribute("title", build.commit_sha!);
  await expect(metadata).toContainText("macos (darwin/arm64)");
  await expect(page.getByRole("button", {name:"以新 attempt 重试此目标",exact:true})).toHaveCount(status === "draft" ? 1 : 0);
});


for (const invalidates of [false, true]) test(`publication polling ${invalidates ? "disables an invalid selected build" : "keeps its initial successful build"}`, async ({page}) => {
  await fixtureAPI(page);
  const first = {...build,id:"build-first",number:130,status:"succeeded",requested_ref:"refs/heads/stable"};
  const newer = {...build,id:"build-newer",number:131,status:"running",requested_ref:"refs/tags/newer"};
  let polled = false;
  let refreshed = false;
  const writes: unknown[] = [];
  await page.route(`**/api/v1/releases/${release.id}/builds`, route => {
    if (polled) refreshed = true;
    return route.fulfill({json:[{...newer,status:polled ? "succeeded" : "running"},{...first,status:polled && invalidates ? "failed" : "succeeded"}]});
  });
  await page.route(`**/api/v1/releases/${release.id}/publish`, route => {
    writes.push(route.request().postDataJSON());
    return route.fulfill({json:{...release,status:"published",selected_build_id:first.id}});
  });
  await page.goto(workspaceURL(path));
  await page.getByRole("button", {name:"正式发布",exact:true}).click();
  const dialog = page.getByRole("dialog");
  const selection = dialog.getByRole("combobox");
  await expect(selection).toHaveAttribute("data-value",first.id);
  await expect(selection).toContainText("refs/heads/stable");
  polled = true;
  await expect.poll(() => refreshed).toBe(true);
  const confirm = dialog.getByRole("button",{name:"确认正式发布",exact:true});
  if (invalidates) {
    await expect(confirm).toBeDisabled();
    await expect(selection).toHaveAttribute("data-value", "");
    await expect(selection).not.toContainText("refs/tags/newer");
    expect(writes).toEqual([]);
    await selection.click();
    await page.getByRole("option",{name:/#131/}).click();
    await expect(confirm).toBeEnabled();
    return;
  }
  await expect(selection).toHaveAttribute("data-value",first.id);
  await expect(selection).toContainText("refs/heads/stable");
  await confirm.click();
  expect(writes).toEqual([{build_id:first.id}]);
});
