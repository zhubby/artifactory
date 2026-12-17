/**
 * [INPUT]: 依赖 agent-chat-fixture 的已保存回复、增量预览和回执记录。
 * [OUTPUT]: 验证表头跟随与退出、窄屏横滚、整列定位、原文复制和引用。核对残行与代码边界。切换阅读模式后核对横滚位置、展开代码与正文分页。
 * [POS]: 在本地模拟构建中检查对话表格。长代码由 agent-code 覆盖。选区由 agent-reading 覆盖。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { openChat, openPreview } from "./agent-chat-fixture";

for (const en of [false, true]) test(`compare build targets inline without losing the source (${en ? "en" : "zh"})`, async ({ page }, info) => {
  if (info.project.name === "mobile") await page.setViewportSize({ width: 320, height: 680 });
  const lead = en ? "These targets share one configuration." : "三个目标共用一份打包配置。";
  const ending = en ? "Only the DMG needs signing." : "只有 DMG 需要签名。";
  const reply = [lead, en ? "| Target | Package | Size |" : "| 目标 | 制品 | 大小 |", "| :--- | :---: | ---: |",
    "| macOS | **DMG** | 86 MB |", "| Linux | `deb` | 74 MB |", "| Windows | ZIP | 102 MB |", ending].join("\n");
  const sent = await openChat(page, { reply, dark: en });
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true,
    value: { writeText: async (text: string) => { document.documentElement.dataset.copied = text; } } }));
  await page.getByRole("button", { name: en ? "Expand chat" : "展开对话" }).click();
  const stream = page.locator(".agent-stream");
  const turn = stream.locator(".agent-turn").filter({ hasText: lead });
  await page.screenshot({ path: info.outputPath("agent-table" + (en ? "-dark" : "") + ".png"), scale: "css" });
  const table = turn.getByRole("table");
  await expect(table.getByRole("columnheader")).toHaveCount(3);
  await expect(table.getByRole("row")).toHaveCount(4);
  await expect(table.locator("strong")).toHaveText("DMG");
  await expect(table.locator("code")).toHaveText("deb");
  await expect(table.getByRole("cell", { name: "86 MB" })).toHaveCSS("text-align", "right");
  await expect(table.getByRole("cell", { name: "DMG" })).toHaveCSS("text-align", "center");
  await expect(table).toBeInViewport({ ratio: 1 });
  await expect(turn.getByText(ending)).toBeInViewport({ ratio: 1 });
  await expect(turn.locator(".agent-table")).not.toHaveAttribute("tabindex", "0");
  expect(await stream.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  const audit = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(audit.violations.map(v => v.id)).toEqual([]);
  await table.getByText("Windows").click();
  await page.getByRole("button", { name: en ? "Copy" : "复制", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-copied", reply);
  expect(sent).toEqual([]);
});

test("wide comparisons scroll independently and reveal matched cells for quoting", async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 620 });
  const reply = ["目标 | 制品 | 架构 | 通道 | 签名 | 标识", "---|---|---|---|---|---",
    "macOS | DMG | arm64 | 稳定版 | 需要 | `build-429`", "Linux | DEB | x64 | 测试版 | 无 | build-430"].join("\n");
  const sent = await openChat(page, { reply });
  await page.getByRole("button", { name: "展开对话" }).click();
  const input = page.locator("textarea[name=answer]");
  await input.fill("只生成安装包");
  const stream = page.locator(".agent-stream");
  const pane = stream.locator(".agent-table");
  await expect(pane).toHaveAttribute("tabindex", "0");
  await pane.press("ArrowRight");
  const column = await pane.locator("th").first().evaluate(el => el.getBoundingClientRect().width);
  expect(await pane.evaluate(el => el.scrollLeft)).toBeCloseTo(column, 0);
  await pane.press("ArrowLeft");
  expect(await pane.evaluate(el => el.scrollLeft)).toBe(0);
  await page.getByRole("button", { name: "查找对话" }).click();
  await page.getByRole("combobox").fill("build-429");
  await page.getByRole("option").click();
  const found = pane.locator("td mark");
  await expect(found).toBeInViewport({ ratio: 1 });
  expect(await pane.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
  const target = pane.getByRole("cell", { name: "macOS", exact: true });
  await expect(target).toBeInViewport({ ratio: 1 });
  expect((await target.boundingBox())!.x).toBeCloseTo((await pane.boundingBox())!.x + 1, 0);
  expect((await found.boundingBox())!.x).toBeGreaterThan((await target.boundingBox())!.x + (await target.boundingBox())!.width);
  expect(await stream.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: info.outputPath("agent-table-found.png"), scale: "css" });
  await found.evaluate(el => window.getSelection()?.selectAllChildren(el));
  await page.getByRole("button", { name: "引用", exact: true }).click();
  await expect(page.locator(".agent-quote .record-line")).toHaveText("build-429");
  await expect(input).toHaveValue("只生成安装包");
  await page.setViewportSize({ width: 1024, height: 760 });
  await expect(pane).not.toHaveAttribute("tabindex", "0");
  expect(sent).toEqual([]);
});

for (const expanded of [false, true]) test(`long table keeps row and column context (${expanded ? "expanded" : "inline"})`, async ({ page }, info) => {
  if (info.project.use.hasTouch) await page.setViewportSize({ width: 320, height: 480 });
  const reply = ["目标 | 制品 | 架构 | 版本 | 大小 | 构建编号", "---|---|---|---|---:|---",
    ...Array.from({ length: 60 }, (_, i) => `客户端 ${i} | DMG | arm64 | 1.0.${i} | ${80 + i} MB | build-${420 + i}`),
    "", "核对完成。".repeat(800)].join("\n");
  const sent = await openChat(page, { reply });
  const draft = page.locator("textarea[name=answer]");
  await draft.fill("保留符号");
  if (expanded) await page.getByRole("button", { name: "展开对话" }).click();
  const pane = page.locator(".agent-table");
  const header = pane.locator("thead tr");
  const pinned = () => pane.evaluate(node => {
    const top = document.querySelector(".agent-reading-bar")!.getBoundingClientRect().bottom;
    const head = node.querySelector("thead tr")!.getBoundingClientRect();
    const first = node.querySelector("th")!.getBoundingClientRect();
    return Math.abs(head.top - top) < 1 && Math.abs(first.left - node.getBoundingClientRect().left - node.clientLeft) < 1 &&
      !!document.elementFromPoint(first.left + 12, top + 12)?.closest("thead") &&
      node.scrollHeight <= node.clientHeight + 1;
  });
  await pane.locator("tbody tr").nth(18).evaluate(row => row.scrollIntoView({ block: "center", behavior: "instant" }));
  await pane.evaluate(node => { node.scrollLeft = node.scrollWidth; });
  await expect.poll(pinned).toBe(true);
  await expect(pane.getByRole("columnheader")).toHaveCount(6);
  await expect(pane.locator("th").last()).toBeInViewport({ ratio: 1 });
  await pane.evaluate(node => { node.scrollLeft = 0; });
  await page.getByRole("button", { name: "查找对话" }).click();
  await page.getByRole("combobox").fill("build-456");
  await page.getByRole("option").click();
  await expect.poll(pinned).toBe(true);
  const found = pane.locator("td mark");
  await expect(found).toHaveCount(1);
  await expect(pane.locator("th").last()).toBeInViewport({ ratio: 1 });
  await expect(pane.getByRole("cell", { name: "客户端 36", exact: true })).toBeInViewport({ ratio: 1 });
  expect((await found.boundingBox())!.y).toBeGreaterThan(await header.evaluate(el => el.getBoundingClientRect().bottom));
  const end = pane.locator("tbody tr").last();
  await end.evaluate(row => {
    const history = row.closest(".agent-stream")!;
    const top = history.previousElementSibling!.getBoundingClientRect().bottom;
    (history.hasAttribute("role") ? history : window).scrollBy({ top: row.getBoundingClientRect().top - top - 10, behavior: "instant" });
  });
  await expect.poll(async () => (await header.evaluate(el => el.getBoundingClientRect().bottom)) - (await end.boundingBox())!.y).toBeLessThan(1);
  await expect(end.locator("td").last()).toBeInViewport({ ratio: 1 });
  await expect(draft).toHaveValue("保留符号");
  expect(sent).toEqual([]);
});

test("an oversized header yields to a match inside a tall cell on short screens", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 480 });
  const reply = ["目标 | 制品 | 版本 | 大小 | " + "超长列标题".repeat(24), "---|---|---|---|---",
    ...Array.from({ length: 36 }, (_, i) => `客户端 ${i} | DMG | 1.0.${i} | ${80 + i} MB | ${i === 18 ? "日志".repeat(120) + "build-438" : "已完成"}`),
  ].join("\n");
  const sent = await openChat(page, { reply });
  await page.getByRole("button", { name: "展开对话" }).click();
  const draft = page.locator("textarea[name=answer]");
  await draft.fill("核对签名");
  await page.getByRole("button", { name: "查找对话" }).click();
  await page.getByRole("combobox").fill("build-438");
  await page.getByRole("option").click();
  const pane = page.locator(".agent-table");
  const found = pane.locator("td mark");
  await expect(found).toBeInViewport({ ratio: 1 });
  await expect(pane.locator("thead tr")).not.toBeInViewport();
  await expect.poll(() => found.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return document.elementFromPoint(rect.left + 4, rect.top + 4) === el;
  })).toBe(true);
  await found.evaluate(el => window.getSelection()?.selectAllChildren(el));
  await page.getByRole("button", { name: "引用", exact: true }).click();
  await expect(page.locator(".agent-quote .record-line")).toHaveText("build-438");
  await expect(draft).toHaveValue("核对签名");
  expect(sent).toEqual([]);
});

test("action log keeps the current table column, expanded code and loaded paragraphs", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  const reply = ["目标 | 制品 | 架构 | 通道 | 签名", "---|---|---|---|---",
    "macOS | DMG | arm64 | 稳定版 | 需要", "", "```yaml", "target: dmg\n".repeat(36), "```",
    "构建详情".repeat(4200), "", "第二页结论"].join("\n");
  const sent = await openChat(page, { reply });
  const thread = page.locator(".agent-transcript");
  const body = thread.locator(".audit-document").filter({ has: page.locator("table") });
  await body.locator(":scope > button").click();
  const code = body.locator(".agent-code-fold");
  await code.locator("summary").press("Enter");
  const pane = body.locator(".agent-table");
  await pane.press("ArrowRight");
  await pane.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
  const column = await pane.evaluate(el => el.scrollLeft);
  expect(column).toBeGreaterThan(0);
  const top = (await pane.boundingBox())!.y;
  await page.getByRole("button", { name: "操作记录", exact: true }).click();
  await expect(thread).toBeHidden();
  await page.getByRole("button", { name: "对话", exact: true }).click();
  await expect(pane).toHaveAttribute("tabindex", "0");
  expect(await pane.evaluate(el => el.scrollLeft)).toBe(column);
  expect(Math.abs((await pane.boundingBox())!.y - top)).toBeLessThanOrEqual(1);
  await expect(code.locator("pre")).toBeVisible();
  await expect(body.getByText("第二页结论")).toBeVisible();
  expect(sent).toEqual([]);
});

test("format complete rows and preserve escaped pipes, examples and the conclusion", async ({ page }) => {
  const source = "| 原文 | 签名 |\n| --- | --- |\n| 示例 | 否 |";
  const reply = ["```md", source, "```", "", "A | B", "---|---|---", "raw | text", "",
    "目标 | 命令", ":-:|--:", "DMG \\| ZIP | `a | b`", "保留 | 多出 | 的字段", "继续核对。"].join("\n");
  await openChat(page, { reply });
  const turn = page.locator(".agent-turn").filter({ hasText: "继续核对。" });
  await expect(turn.locator("pre")).toHaveText(source);
  await expect(turn.locator("table")).toHaveCount(1);
  await expect(turn.locator("td")).toHaveText(["DMG | ZIP", "a | b"]);
  await expect(turn.locator("td code")).toHaveText("a | b");
  await expect(turn).toContainText("raw | text");
  await expect(turn).toContainText("保留 | 多出 | 的字段");
});

test("a streaming table keeps the draft through incomplete rows and final delivery", async ({ page }) => {
  const { state, events } = await openPreview(page);
  const input = page.locator("textarea[name=answer]");
  await input.fill("保留符号");
  const start = "| 目标 | 状态 |\n| --- | --- |\n| arm64 | 就绪 |\n| x64";
  state.preview = { text: start, revision: 3 };
  await page.clock.fastForward(1100);
  const live = page.locator(".agent-preview");
  await expect(live.locator("tbody tr")).toHaveCount(1);
  await expect(live).toContainText("x64");
  state.finalText = start + " | 待确认 |";
  state.preview = { text: state.finalText, revision: 4 };
  await page.clock.fastForward(1100);
  await expect(live.locator("tbody tr")).toHaveCount(2);
  state.complete = true;
  state.preview = undefined;
  await page.clock.fastForward(1100);
  await expect(live).toHaveCount(0);
  await expect(page.locator(".agent-transcript table")).toHaveCount(1);
  await expect(page.locator(".agent-transcript tbody tr")).toHaveCount(2);
  await expect(input).toHaveValue("保留符号");
  await expect(input).toBeFocused();
  expect(events.writes).toEqual([]);
});
