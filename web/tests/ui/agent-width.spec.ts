/**
 * [INPUT]: 依赖带工具记录、澄清问题和已存回复的对话夹具。
 * [OUTPUT]: 验证摘要、对话、长构建目标、操作记录和回答框与主容器对齐，展开后输入框跟随消息区。检查回复行宽和构建目标悬停操作。
 * [POS]: 桌面、超宽屏、平板与手机的 Agent 布局回归。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test, type Locator } from "@playwright/test";
import { openChat } from "./agent-chat-fixture";

async function edges(item: Locator, content = false) {
  return item.evaluate((el, content) => {
    const { left, right } = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return content ? { left: left + parseFloat(style.paddingLeft), right: right - parseFloat(style.paddingRight) }
      : { left, right };
  }, content);
}

test("Agent fills the build workspace across chat, records and expanded chat", async ({ page }, info) => {
  const goal = "Retry the macOS arm64 CLI build on the original device after freeing up disk space. " +
    "Use the preinstalled stable Rust toolchain at /opt/rust/toolchains/stable-aarch64-apple-darwin/bin. " +
    "Check the available disk space before compiling, then verify the executable and publish its checksum.";
  const response = "已确认安装包和签名设置。接下来会先检查构建设备上的可用空间和 Rust 工具链，再编译命令行程序，核对可执行文件的目标架构和运行结果。验证通过后会生成校验和，并将校验文件与安装包一同交付。如果工具链版本或剩余空间不满足要求，我会先列出具体差异，保留现有文件并暂停构建。";
  const sent = await openChat(page, { goal, reply: response });
  const main = page.locator("main.main");
  const meta = page.locator(".build-detail-meta");
  const switcher = page.locator(".agent-switch");
  const transcript = page.locator(".agent-transcript");
  const target = transcript.locator('[data-role="goal"]');
  const reply = transcript.getByText(response, { exact: true });
  const form = page.locator(".agent-current form");
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  const checkChat = async () => {
    const frame = await edges(main, true);
    expect(await edges(main)).toEqual(await edges(page.locator(".workspace")));
    for (const item of [meta, page.locator(".build-detail-tabs-wrap > .ui-tabs"), page.locator(".agent-reading-bar"), transcript, form]) {
      expect(await edges(item), item.toString()).toEqual(frame);
    }
    expect((await edges(switcher)).left).toBe(frame.left);
    expect((await edges(page.locator(".agent-reading-actions"))).right).toBe(frame.right);
    expect(await edges(target)).toEqual(frame);
    const message = await edges(reply);
    expect(message.left).toBe(frame.left);
    expect(frame.right - message.right).toBe(frame.right - frame.left >= 928 ? 72 : 0);
    expect(await overflow()).toBeLessThanOrEqual(1);
  };

  await expect(meta).toBeVisible();
  await expect(meta.locator("dd")).toHaveCount(6);
  await expect(target.locator(".audit-document")).toHaveText(goal);
  await expect(form).toBeVisible();
  await page.evaluate(async () => { await document.fonts.ready; window.scrollTo({ top: 0, behavior: "instant" }); });
  await checkChat();
  await page.screenshot({ path: info.outputPath("chat.png"), scale: "css" });
  if (info.project.name === "desktop") {
    await target.hover();
    const buttons = target.locator(".agent-quick > div");
    await expect(buttons).toBeInViewport({ ratio: 1 });
    const rect = (await buttons.boundingBox())!;
    expect(rect.x).toBeGreaterThanOrEqual((await edges(target.locator(".audit-document"))).right);
    expect(rect.x + rect.width).toBeLessThanOrEqual((await edges(target)).right);
    await page.mouse.move(2, 2);
    await page.setViewportSize({ width: 2048, height: 1080 });
    await checkChat();
    await page.screenshot({ path: info.outputPath("wide.png"), scale: "css" });
  }

  await switcher.getByRole("button", { name: "操作记录" }).click();
  const records = page.locator(".audit-reading:visible");
  await expect(records).toBeVisible();
  expect(await edges(records)).toEqual(await edges(meta));
  expect((await edges(switcher)).left).toBe((await edges(meta)).left);
  expect(await overflow()).toBeLessThanOrEqual(1);
  await switcher.getByRole("button", { name: "对话", exact: true }).click();
  await page.getByRole("button", { name: "展开对话" }).click();
  await expect(meta).toBeHidden();
  await expect(form).toBeVisible();
  expect(await edges(form)).toEqual(await edges(transcript));
  expect(await edges(target)).toEqual(await edges(transcript));
  // 视口比例内边距的计算值和浏览器实际布局可能相差一个亚像素。
  const bar = await edges(page.locator(".agent-reading-bar"), true);
  const input = await edges(form);
  expect(input.left).toBeCloseTo(bar.left, 1);
  expect(input.right).toBeCloseTo(bar.right, 1);
  expect(await overflow()).toBeLessThanOrEqual(1);
  await page.screenshot({ path: info.outputPath("expanded.png"), scale: "css" });
  await page.keyboard.press("Escape");
  await expect(meta).toBeVisible();
  await checkChat();
  expect(sent).toEqual([]);
});
