/**
 * [INPUT]: 依赖项目设备平台接口和真实构建引导。
 * [OUTPUT]: 验证授权设备约束、制品格式、自然语言要求和失败重试。
 * [POS]: 目标选择的设备边界行为回归。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test, type Page } from "@playwright/test";
import { build, fixtureAPI, project, release, tenantURL } from "./fixtures";
import { chooseOption } from "./select-helpers";

const platforms = [
  {os:"windows",arch:"amd64",device_count:1,online_count:0},
  {os:"darwin",arch:"arm64",device_count:1,online_count:1},
];
async function targets(page:Page) {
  await page.goto(tenantURL(`/projects/${project.slug}/releases/${release.id}`));
  await page.getByRole("button",{name:"发起构建",exact:true}).click();
  const dialog=page.getByRole("dialog");
  const source = dialog.locator('input[name="ref"]');
  await source.fill("refs/heads/main");
  await source.press("Enter");
  await dialog.getByRole("button",{name:"继续",exact:true}).click();
  await dialog.getByRole("radio",{name:"构建并收集产物",exact:true}).check();
  await dialog.getByRole("button",{name:"继续",exact:true}).click();
  return dialog;
}
test("native platforms allow multiple authorized choices with a spaced natural-language input",async({page})=>{
  await fixtureAPI(page);
  await page.route(`**/api/v1/projects/${project.id}/build-platforms`,route=>route.fulfill({json:platforms}));
  const dialog=await targets(page);
  const mac = dialog.getByRole("checkbox",{name:"macOS · ARM64",exact:true});
  const windows = dialog.getByRole("checkbox",{name:"Windows · x64",exact:true});
  await expect(mac).toBeChecked();
  await expect(dialog.getByRole("checkbox",{name:"Linux · x64",exact:true})).toBeDisabled();
  await expect(dialog.getByRole("checkbox",{name:"Linux · ARM64",exact:true})).toBeDisabled();
  await expect(dialog.getByRole("checkbox",{name:"macOS · Intel x64",exact:true})).toBeDisabled();
  await windows.check();
  await expect(mac).toBeChecked();
  await expect(windows).toBeChecked();
  const target = dialog.getByRole("region", { name: "目标 1", exact: true });
  const advanced = target.getByRole("textbox", { name: "高级目标设置", exact: true });
  await expect(target.getByRole("textbox")).toHaveCount(1);
  await expect(advanced).toBeVisible();
  const [kindCards, legend, platformCards, input] = await Promise.all([
    target.locator(".guide-options").boundingBox(),
    target.getByText("选择运行平台，可多选", { exact: true }).boundingBox(),
    target.locator(".guide-platforms").boundingBox(),
    advanced.boundingBox(),
  ]);
  expect(legend!.y - (kindCards!.y + kindCards!.height)).toBeGreaterThanOrEqual(16);
  expect(input!.y - (platformCards!.y + platformCards!.height)).toBeGreaterThanOrEqual(20);
  const instructions = "只收集最终归档，并保留调试符号。";
  await advanced.fill(instructions);
  await dialog.getByRole("button",{name:"继续",exact:true}).click();
  await expect(dialog.getByRole("heading",{name:"确认后即可发起构建",exact:true})).toBeVisible();
  await expect(dialog.getByText(/darwin-arm64 \(darwin\/arm64\).*windows-amd64 \(windows\/amd64\)/)).toBeVisible();
  await expect(dialog.getByText(instructions, { exact: true })).toBeVisible();
});

test("desktop and mobile formats are submitted with their own target and host", async ({ page }) => {
  await fixtureAPI(page);
  await page.route(`**/api/v1/projects/${project.id}/build-platforms`, route => route.fulfill({
    json: [...platforms, { os: "linux", arch: "amd64", device_count: 1, online_count: 1 }],
  }));
  await page.route(`**/api/v1/releases/${release.id}/builds`, route => route.fulfill({
    json: route.request().method() === "POST" ? build : [build],
  }));
  const dialog = await targets(page);
  for (const name of ["Windows · x64", "Linux · x64", "Android", "iOS"]) {
    await dialog.getByRole("checkbox", { name, exact: true }).check();
  }
  const format = (target: string) => dialog.getByRole("combobox", { name: `制品格式 · ${target}`, exact: true });
  await chooseOption(format("macOS · ARM64"), ".pkg");
  await chooseOption(format("Windows · x64"), ".msi");
  await chooseOption(format("Linux · x64"), ".rpm");
  await expect(format("Android")).toHaveAttribute("data-value", ".apk");
  await expect(format("iOS")).toHaveAttribute("data-value", ".ipa");
  await chooseOption(format("iOS"), ".zip");
  await dialog.getByRole("button", { name: "继续", exact: true }).click();
  await expect(dialog.getByText(/android \(linux\/amd64\) \.apk.*ios \(darwin\/arm64\) \.zip/)).toBeVisible();
  await dialog.getByRole("button", { name: "修改交付目标", exact: true }).click();
  await expect(format("iOS")).toHaveAttribute("data-value", ".zip");
  await chooseOption(format("iOS"), ".ipa");
  await dialog.getByRole("button", { name: "保存并返回确认", exact: true }).click();
  const request = page.waitForRequest(req => req.method() === "POST" && req.url().endsWith(`/releases/${release.id}/builds`));
  await dialog.getByRole("button", { name: "确认发起构建", exact: true }).click();
  expect((await request).postDataJSON().target_requirements).toMatchObject([
    { os: "darwin", arch: "arm64", application_platform: "macos", format_suffix: ".pkg" },
    { os: "windows", arch: "amd64", application_platform: "windows", format_suffix: ".msi" },
    { os: "linux", arch: "amd64", application_platform: "linux", format_suffix: ".rpm" },
    { os: "linux", arch: "amd64", application_platform: "android", format_suffix: ".apk" },
    { os: "darwin", arch: "arm64", application_platform: "ios", format_suffix: ".ipa" },
  ]);
});

test("device query failures block native continuation and recover through retry",async({page})=>{
  const events=await fixtureAPI(page);let calls=0;
  await page.route(`**/api/v1/projects/${project.id}/build-platforms`,route=>++calls===1?route.fulfill({status:503,json:{error:"device query unavailable"}}):route.fulfill({json:platforms}));
  const dialog=await targets(page);
  await expect(dialog.getByRole("checkbox",{name:"macOS · ARM64",exact:true})).toBeDisabled();
  await dialog.getByRole("button",{name:"继续",exact:true}).click();
  await expect(dialog.getByRole("heading",{name:"需要哪些交付目标？",exact:true})).toBeVisible();
  expect(events.writes).toEqual([]);
  await dialog.getByRole("button",{name:"重试",exact:true}).click();
  await expect(dialog.getByRole("checkbox",{name:"macOS · ARM64",exact:true})).toBeChecked();
  await dialog.getByRole("button",{name:"继续",exact:true}).click();
  await expect(dialog.getByRole("heading",{name:"确认后即可发起构建",exact:true})).toBeVisible();
});

test("late device responses preserve an explicitly selected image target",async({page})=>{
  await fixtureAPI(page);let respond!:()=>void;
  const response=new Promise<void>(resolve=>{respond=resolve;});
  await page.route(`**/api/v1/projects/${project.id}/build-platforms`,async route=>{await response;return route.fulfill({json:platforms});});
  const dialog=await targets(page);
  await expect(dialog.getByRole("checkbox",{name:"macOS · ARM64",exact:true})).toBeDisabled();
  await dialog.getByRole("radio",{name:/^OCI 镜像/}).check();
  respond();
  await expect(dialog.getByText("正在读取项目设备",{exact:true})).toHaveCount(0);
  await expect(dialog.getByRole("radio",{name:/^OCI 镜像/})).toBeChecked();
  await dialog.getByRole("radio",{name:/^原生/}).check();
  await expect(dialog.getByRole("checkbox",{name:"macOS · ARM64",exact:true})).toBeChecked();
});

test("projects without native devices can select image platforms independently",async({page})=>{
  await fixtureAPI(page);
  await page.route(`**/api/v1/projects/${project.id}/build-platforms`,route=>route.fulfill({json:[]}));
  const dialog=await targets(page);
  await expect(dialog.getByRole("radio",{name:/^原生/})).toBeDisabled();
  await expect(dialog.getByRole("radio",{name:/^OCI 镜像/})).toBeChecked();
  await expect(dialog.getByRole("checkbox",{name:"linux/arm64",exact:true})).toBeEnabled();
  await dialog.getByRole("button",{name:"继续",exact:true}).click();
  await expect(dialog.getByRole("heading",{name:"确认后即可发起构建",exact:true})).toBeVisible();
});
