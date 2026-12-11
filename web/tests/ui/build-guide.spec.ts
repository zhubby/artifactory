/**
 * [INPUT]: 依赖真实构建引导、Release 轮询与构建接口夹具。
 * [OUTPUT]: 验证三步草稿、交付目标、窄屏确认操作与最终提交。
 * [POS]: Release 内分步弹窗的行为验收。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { build, fixtureAPI, project, release, workspaceURL } from "./fixtures";

test("three guided steps preserve answers and create a build only after confirmation", async ({page}) => {
  await fixtureAPI(page);
  const writes:unknown[]=[];
  await page.route(`**/api/v1/releases/${release.id}/builds`,async route=>{
    if(route.request().method()==="POST") { writes.push(route.request().postDataJSON());return route.fulfill({json:build}); }
    return route.fulfill({json:[]});
  });
  await page.goto(workspaceURL(`/projects/${project.slug}/releases/${release.id}`));
  await page.getByRole("button",{name:"发起构建",exact:true}).click();
  const dialog=page.getByRole("dialog");
  await expect(dialog.getByRole("heading",{name:"要构建哪份源码？",exact:true})).toBeFocused();
  await expect(dialog.getByRole("textbox",{name:"补充构建要求"})).toHaveCount(0);
  await expect(dialog.locator(".wizard-steps li")).toHaveCount(3);
  await expect(dialog.locator('input[name="ref"]')).toHaveValue("");
  await expect(dialog.getByRole("button",{name:"继续",exact:true})).toBeDisabled();
  await dialog.locator('input[name="ref"]').fill("refs/tags/v1.2.0");
  await dialog.locator('input[name="ref"]').press("Enter");
  await dialog.getByRole("button",{name:"继续",exact:true}).click();
  await expect(dialog.getByRole("heading",{name:"需要哪些交付目标？",exact:true})).toBeFocused();
  await expect(dialog.getByRole("textbox",{name:"补充构建要求"})).toHaveCount(0);
  await expect(dialog.getByRole("checkbox",{name:"原生制品",exact:true})).toBeChecked();
  await expect(dialog.getByRole("checkbox",{name:"OCI 镜像",exact:true})).toBeChecked();
  await dialog.getByRole("checkbox",{name:"linux/amd64",exact:true}).uncheck();
  await dialog.getByRole("checkbox",{name:"linux/arm64",exact:true}).uncheck();
  await dialog.getByRole("checkbox",{name:"macOS · ARM64",exact:true}).check();
  await dialog.getByRole("checkbox",{name:"Linux · x64",exact:true}).uncheck();
  await dialog.getByRole("button",{name:"继续",exact:true}).click();
  await expect(dialog.getByRole("heading",{name:"确认后即可发起构建",exact:true})).toBeFocused();
  await expect(dialog.getByRole("textbox",{name:"补充构建要求"})).toBeVisible();
  await expect(dialog.getByText("refs/tags/v1.2.0",{exact:true})).toBeVisible();
  expect(writes).toEqual([]);
  await dialog.getByRole("button",{name:"修改源码",exact:true}).click();
  await expect(dialog.locator('input[name="ref"]')).toHaveValue("refs/tags/v1.2.0");
  await dialog.locator('input[name="ref"]').fill("refs/heads/release/v1");
  await dialog.locator('input[name="ref"]').press("Enter");
  await dialog.getByRole("button",{name:"保存并返回确认",exact:true}).click();
  await expect(dialog.getByText("refs/heads/release/v1",{exact:true})).toBeVisible();
  await dialog.getByRole("button",{name:"确认发起构建",exact:true}).click();
  await expect(page).toHaveURL(workspaceURL(`/projects/${project.slug}/releases/${release.id}/builds/${build.number}`));
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ref:"refs/heads/release/v1",goal:"构建本项目，并收集所选平台的可分发产物。",targets:["darwin-arm64"],target_requirements:[{kind:"native",key:"darwin-arm64",os:"darwin",arch:"arm64",application_platform:"macos"}],parameters:{}});
});

async function openGuide(page:Page){
  await page.goto(workspaceURL(`/projects/${project.slug}/releases/${release.id}`));
  await page.getByRole("button",{name:"发起构建",exact:true}).click();
  return page.getByRole("dialog");
}
async function review(page:Page){
  const dialog=await openGuide(page);
  await dialog.locator('input[name="ref"]').click();
  await page.getByRole("option", { name: /^main/ }).click();
  await expect(dialog.locator('input[name="ref"]')).toHaveValue("refs/heads/main");
  await dialog.getByRole("button",{name:"继续",exact:true}).click();
  await dialog.getByRole("button",{name:"继续",exact:true}).click();
  return dialog;
}

test("invalid refs keep the guide on source selection",async({page})=>{
  await fixtureAPI(page);
  const dialog=await openGuide(page);
  const source=dialog.locator('input[name="ref"]');
  await source.fill("   ");
  await expect(dialog.getByRole("button",{name:"继续",exact:true})).toBeDisabled();
  await source.fill("-invalid");await source.press("Enter");
  await expect(dialog.getByRole("button",{name:"继续",exact:true})).toBeDisabled();
  await expect(source).toHaveAttribute("aria-invalid","true");
  await expect(source).toHaveAccessibleDescription(/源码引用/);
  await expect(dialog.getByRole("heading",{name:"要构建哪份源码？",exact:true})).toBeVisible();
});

test("native and OCI targets can be selected together and submit with the final instructions",async({page})=>{
  await fixtureAPI(page);const writes:unknown[]=[];
  await page.route(`**/api/v1/releases/${release.id}/builds`,async route=>{
    if(route.request().method()==="POST"){writes.push(route.request().postDataJSON());return route.fulfill({json:build});}
    return route.fulfill({json:[]});
  });
  const dialog=await review(page);
  await dialog.getByRole("button",{name:"修改交付目标",exact:true}).click();
  const target=dialog.getByRole("region",{name:"构建目标",exact:true});
  const native=target.getByRole("checkbox",{name:"原生制品",exact:true});
  const image=target.getByRole("checkbox",{name:"OCI 镜像",exact:true});
  const mac=target.getByRole("checkbox",{name:"macOS · ARM64",exact:true});
  const platforms=["linux/amd64","linux/arm64","linux/riscv64","linux/arm/v7","linux/arm/v6"];
  const platform=(name:string)=>target.getByRole("checkbox",{name,exact:true});
  await expect(native).toBeChecked();
  await expect(image).toBeChecked();
  await expect(dialog.getByRole("button",{name:/^(添加|移除)目标$/})).toHaveCount(0);
  await mac.check();
  await expect(native).toBeChecked();
  await expect(mac).toBeChecked();
  for(const value of platforms)await platform(value).uncheck();
  await native.uncheck();
  await dialog.getByRole("button",{name:"保存并返回确认",exact:true}).click();
  await expect(dialog.getByRole("heading",{name:"需要哪些交付目标？",exact:true})).toBeVisible();
  await expect(page.locator('[data-notify][data-kind="error"]')).toContainText("请至少选择一个构建平台。");
  expect(writes).toEqual([]);
  for(const value of platforms)await platform(value).check();
  await expect(mac).toHaveCount(0);
  await native.check();
  await expect(mac).toBeChecked();
  for(const value of platforms)await expect(platform(value)).toBeChecked();
  await dialog.getByRole("button",{name:"保存并返回确认",exact:true}).click();
  await expect(dialog.getByText(`linux-amd64 (linux/amd64) · darwin-arm64 (darwin/arm64) · image (${platforms.join(", ")})`,{exact:true})).toBeVisible();
  const instructions="原生制品保留调试符号。\n镜像内仅保留运行时依赖。";
  const input=dialog.getByRole("textbox",{name:"补充构建要求",exact:true});
  await input.fill(instructions);
  await dialog.getByRole("button",{name:"修改交付目标",exact:true}).click();
  await expect(input).toHaveCount(0);
  await dialog.getByRole("button",{name:"保存并返回确认",exact:true}).click();
  await expect(input).toHaveValue(instructions);
  await dialog.getByRole("button",{name:"确认发起构建",exact:true}).click();
  await expect(page).toHaveURL(workspaceURL(`/projects/${project.slug}/releases/${release.id}/builds/${build.number}`));
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({
    goal: `构建本项目，并收集所选平台的可分发产物。\n\n补充要求\n${instructions}`,
    targets: ["linux-amd64", "darwin-arm64", "image"],
    target_requirements: [
      { kind: "native", key: "linux-amd64" },
      { kind: "native", key: "darwin-arm64" },
      { kind: "image", key: "image", platforms },
    ],
  });
});

test("an empty native group still submits the selected OCI platforms", async ({ page }) => {
  await fixtureAPI(page);
  await page.route(`**/api/v1/releases/${release.id}/builds`, route => route.fulfill({
    json: route.request().method() === "POST" ? build : [],
  }));
  const dialog = await review(page);
  await dialog.getByRole("button", { name: "修改交付目标", exact: true }).click();
  await expect(dialog.getByRole("checkbox", { name: "原生制品", exact: true })).toBeChecked();
  await dialog.getByRole("checkbox", { name: "Linux · x64", exact: true }).uncheck();
  await dialog.getByRole("button", { name: "保存并返回确认", exact: true }).click();
  await expect(dialog.getByText("image (linux/amd64, linux/arm64)", { exact: true })).toBeVisible();
  const request = page.waitForRequest(req => req.method() === "POST" && req.url().endsWith(`/releases/${release.id}/builds`));
  await dialog.getByRole("button", { name: "确认发起构建", exact: true }).click();
  expect((await request).postDataJSON()).toMatchObject({
    targets: ["image"],
    target_requirements: [{ kind: "image", key: "image", platforms: ["linux/amd64", "linux/arm64"] }],
  });
});

test("pending confirmation blocks dismissal and failed requests preserve the draft for retry",async({page})=>{
  await fixtureAPI(page);const writes:unknown[]=[];
  let fail!:()=>void;const firstResponse=new Promise<void>(resolve=>{fail=resolve;});
  await page.route(`**/api/v1/releases/${release.id}/builds`,async route=>{
    if(route.request().method()!=="POST")return route.fulfill({json:[]});
    writes.push(route.request().postDataJSON());
    if(writes.length===1){await firstResponse;return route.fulfill({status:503,json:{error:"Build temporarily unavailable"}});}
    return route.fulfill({json:build});
  });
  const dialog=await review(page);
  const instructions = "只运行单元测试。\n保留调试符号。";
  await dialog.getByRole("textbox", { name: "补充构建要求", exact: true }).fill(instructions);
  await dialog.getByRole("button",{name:"确认发起构建",exact:true}).click();
  await expect.poll(()=>writes.length).toBe(1);
  await dialog.locator("form").evaluate(form=>{(form as HTMLFormElement).requestSubmit();(form as HTMLFormElement).requestSubmit();});
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();await expect(dialog.getByRole("button",{name:"关闭对话框",exact:true})).toBeDisabled();
  expect(writes).toHaveLength(1);fail();
  await expect(page.locator('[data-notify][data-kind="error"]')).toContainText("Build temporarily unavailable");
  await expect(dialog.getByRole("textbox", { name: "补充构建要求", exact: true })).toHaveValue(instructions);
  await dialog.getByRole("button",{name:"确认发起构建",exact:true}).click();
  await expect(page).toHaveURL(workspaceURL(`/projects/${project.slug}/releases/${release.id}/builds/${build.number}`));
  expect(writes).toHaveLength(2);expect(writes[1]).toEqual(writes[0]);
  expect(writes[0]).toMatchObject({
    goal: "构建本项目，并收集所选平台的可分发产物。\n\n补充要求\n" + instructions,
    parameters: {},
  });
});

test("Release polling keeps answers when publication makes creation unavailable",async({page})=>{
  await fixtureAPI(page);let saved=release;
  await page.route(`**/api/v1/releases/${release.id}`,route=>route.fulfill({json:saved}));
  const dialog=await review(page);
  saved={...release,status:"published"};
  await expect(dialog.getByRole("status")).toContainText("已不可构建",{timeout:10000});
  await expect(dialog.getByText("refs/heads/main",{exact:true})).toBeVisible();
  await expect(dialog.getByRole("button",{name:"确认发起构建",exact:true})).toBeDisabled();
});

test("discard protection retains answers and restores the launch button focus",async({page})=>{
  await fixtureAPI(page);const dialog=await openGuide(page);
  const source = dialog.locator('input[name="ref"]');
  await source.fill("refs/tags/unsaved");
  await page.keyboard.press("Escape");
  const cancel = dialog.getByRole("button",{name:"取消",exact:true});
  const confirmation = page.getByRole("alertdialog", { name: "未保存的修改", exact: true });
  const keepEditing = confirmation.getByRole("button", { name: "继续编辑", exact: true });
  await cancel.click();
  await expect(keepEditing).toBeFocused();
  await keepEditing.click();
  await expect(confirmation).toHaveCount(0);
  await expect(source).toHaveValue("refs/tags/unsaved");
  await expect(cancel).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(confirmation).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(confirmation).toHaveCount(0);
  await expect(source).toHaveValue("refs/tags/unsaved");
  await dialog.getByRole("button",{name:"关闭对话框",exact:true}).click();
  await confirmation.getByRole("button", { name: "放弃修改", exact: true }).click();
  await expect(confirmation).toHaveCount(0);
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button",{name:"发起构建",exact:true})).toBeFocused();
});

test("step navigation and confirmation actions stay visible while target content scrolls",async({page},testInfo)=>{
  await fixtureAPI(page);const dialog=await review(page);
  await dialog.getByRole("button",{name:"修改交付目标",exact:true}).click();
  const target=dialog.getByRole("region",{name:"构建目标",exact:true});
  await expect(target.getByRole("checkbox",{name:"Linux · x64",exact:true})).toBeChecked();
  await expect(target.locator(".guide-platform-icon")).toHaveCount(9);
  await page.screenshot({path:testInfo.outputPath("guided-build-platforms.png"),fullPage:true});
  await dialog.locator('[data-modal-scroll]').evaluate(element=>element.scrollTop=element.scrollHeight);
  await expect(dialog.getByRole("list",{name:"创建构建步骤",exact:true})).toBeInViewport();
  await expect(dialog.getByRole("button",{name:"保存并返回确认",exact:true})).toBeInViewport();
  expect(await dialog.evaluate(element=>element.scrollWidth<=element.clientWidth+1)).toBe(true);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  await page.screenshot({path:testInfo.outputPath("guided-build-targets.png"),fullPage:true});
});

for(const theme of ["light","dark"]){
  test(`English ${theme} guide has accessible steps and a responsive review`,async({page},testInfo)=>{
    test.setTimeout(120000);
    if (testInfo.project.name === "mobile") {
      await page.setViewportSize({ width: 320, height: 667 });
    }
    const events=await fixtureAPI(page);
    await page.context().addCookies([{name:"artifactory-locale",value:"en",url:"http://127.0.0.1"}]);
    await page.addInitScript(value=>localStorage.setItem("artifactory-theme",value),theme);
    await page.goto(workspaceURL(`/projects/${project.slug}/releases/${release.id}`));
    await page.getByRole("button",{name:"Start build",exact:true}).click();
    const dialog=page.getByRole("dialog");
    await dialog.locator('input[name="ref"]').click();
    await page.getByRole("option", { name: /^main/ }).click();
    for(let step=0;step<3;step++){
      if(step===1)await expect(dialog.getByRole("checkbox",{name:"OCI image",exact:true})).toBeChecked();
      const result=await new AxeBuilder({page}).withTags(["wcag2a","wcag2aa","wcag21aa"]).analyze();
      expect(result.violations.map(item=>({id:item.id,nodes:item.nodes.map(node=>node.target)}))).toEqual([]);
      expect(await dialog.evaluate(element=>element.scrollWidth<=element.clientWidth+1)).toBe(true);
      if(step<2)await dialog.getByRole("button",{name:"Continue",exact:true}).click();
    }
    const confirm = dialog.getByRole("button", { name: "Confirm and start build", exact: true });
    await expect(confirm).toBeInViewport({ ratio: 1 });
    await expect(confirm).toBeEnabled();
    expect(events.writes).toEqual([]);
    await page.screenshot({path:testInfo.outputPath(`guided-build-review-${theme}.png`),fullPage:true});
  });
}
