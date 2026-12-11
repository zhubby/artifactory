/**
 * [INPUT]: 依赖 Playwright、页面路由及测试夹具。
 * [OUTPUT]: 验证节点详情布局、工具探测表格、分区查询、智能委派开关、智能体角标与吊销状态。
 * [POS]: 使用模拟 API 的界面浏览器回归入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test, type Page } from "@playwright/test";
import { themeStorage } from "../../src/lib/preferences";
import {fixtureAPI, nodes, nodeTelemetry, workspaceURL } from "./fixtures";
import type { Node } from "../../src/lib/types";

async function english(page: Page) {
  await page
    .context()
    .addCookies([
      { name: "artifactory-locale", value: "en", url: "http://127.0.0.1:3100" },
    ]);
}

async function openDetails(page: Page, name = "Mac Studio") {
  await page
    .getByRole("button", { name: `View details for ${name}`, exact: true })
    .click();
  await expect(
    page.getByRole("tab", { name: "Overview", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  return page.getByRole("dialog", { name: new RegExp(name) });
}

async function noOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  ).toBe(true);
  const dialog = page.getByRole("dialog");
  if (await dialog.count()) {
    const box = await dialog.boundingBox();
    expect(box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    expect(box!.height).toBeLessThanOrEqual(page.viewportSize()!.height);
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
    expect(
      await dialog.evaluate(
        (element) => element.scrollWidth <= element.clientWidth + 1,
      ),
    ).toBe(true);
  }
}

for (const theme of ["light", "dark"]) {
  test(`${theme}: compact cards and complete detail tabs fit the viewport`, async ({
    page,
  }, info) => {
    const events = await fixtureAPI(page);
    await english(page);
    await page.addInitScript(
      ({ themeStorage, theme }) => {
        localStorage.setItem(themeStorage, theme);
      },
      { themeStorage, theme },
    );
    const longName =
      "Windows-Signing-Runner-with-a-very-long-device-name-production-2026";
    await page.route("**/api/v1/nodes?*", (route) =>
      route.fulfill({
        json: [
          {
            ...nodes[0],
            diagnostics: {
              ...nodes[0].diagnostics,
              tools: {
                ...nodes[0].diagnostics.tools,
                git: { available: true, version: "2.56.0" },
              },
            },
          },
          nodes[1],
          {
            ...nodes[0],
            id: "node-windows",
            name: longName,
            os: "windows",
            arch: "amd64",
            active_jobs: 2,
            draining: true,
          },
        ],
      }),
    );
    const telemetry = structuredClone(nodeTelemetry);
    telemetry.host!.sample.networks!.push(
      { interface: "utun3", received_bytes: 0, transmit_errors: 0 },
    );
    await page.route("**/api/v1/nodes/*/telemetry", route => route.fulfill({ json: telemetry }));
    await page.goto(workspaceURL("/nodes"));
    const cards = page.locator(".node-card");
    await expect(cards).toHaveCount(3);
    await expect(cards.first().getByRole("meter")).toHaveAttribute(
      "aria-valuenow",
      "1",
    );
    await expect(cards.getByText("Xcode 26.0")).toHaveCount(0);
    await expect(cards.getByTestId("node-ota")).toHaveCount(0);
    const heights = await cards.evaluateAll((elements) =>
      elements.map((element) => element.getBoundingClientRect().height),
    );
    expect(Math.max(...heights) - Math.min(...heights)).toBeLessThan(2);
    await noOverflow(page);
    await page.screenshot({
      path: `test-results/ui/nodes-${theme}-${info.project.name}.png`,
      fullPage: true,
    });

    const dialog = await openDetails(page);
    await expect(
      dialog.getByText("Apple M4 Max", { exact: true }),
    ).toBeVisible();
    await expect(dialog.getByText("desktop", { exact: true })).toBeVisible();
    await noOverflow(page);
    await page.screenshot({
      path: `test-results/ui/node-overview-${theme}-${info.project.name}.png`,
    });
    await page.getByRole("tab", { name: "Resources", exact: true }).click();
    await expect(
      dialog.getByRole("img", { name: "Current sample", exact: true }),
    ).toBeVisible();
    await expect(dialog.getByText("48.0 GiB", { exact: true })).toBeVisible();
    await expect(
      dialog.getByRole("cell", { name: "/Volumes/Build", exact: true }),
    ).toBeVisible();
    const networks = dialog.getByRole("list", { name: "Network interfaces" });
    const ethernet = networks.getByRole("listitem").filter({ hasText: "en0" });
    await expect(ethernet.getByText("11.8 MiB", { exact: true })).toBeVisible();
    await expect(ethernet.getByText("22.4 MiB", { exact: true })).toBeVisible();
    const received = (await ethernet.locator('[data-direction="received"]').boundingBox())!;
    const sent = (await ethernet.locator('[data-direction="sent"]').boundingBox())!;
    expect(received.width / sent.width).toBeCloseTo(12345678 / 23456789, 2);
    const tunnel = networks.getByRole("listitem").filter({ hasText: "utun3" });
    await expect(tunnel.getByText("0 B", { exact: true })).toBeVisible();
    await expect(tunnel.getByText("Unknown", { exact: true })).toHaveCount(2);
    await expect(tunnel.locator('[data-direction="received"]')).toHaveCSS("width", "0px");
    await expect(tunnel.locator('[data-direction="sent"]')).toHaveCount(0);
    const graphics = dialog.locator(".node-detail-section").filter({
      has: page.getByRole("heading", { name: "Graphics devices", exact: true }),
    });
    await expect(graphics.getByRole("columnheader")).toHaveText(["Model", "GPU utilization", "VRAM used"]);
    const gpu = graphics.getByRole("row").filter({ hasText: "Apple GPU" });
    await expect(gpu.getByText("Device ID · gpu-0", { exact: true })).toBeVisible();
    await expect(gpu.getByRole("cell", { name: "12.5%", exact: true })).toBeVisible();
    await expect(gpu.getByRole("cell", { name: "1.0 GiB", exact: true })).toBeVisible();
    await noOverflow(page);
    await page.screenshot({
      path: `test-results/ui/node-resources-${theme}-${info.project.name}.png`,
    });
    await page.getByRole("tab", { name: "Toolchain", exact: true }).click();
    await expect(
      dialog.getByRole("img", { name: "Unavailable", exact: true }),
    ).toBeVisible();
    const tools = dialog.getByRole("table", { name: "Tool probe results" });
    await expect(tools.getByRole("columnheader")).toHaveText(["Name", "Version", "Status"]);
    const git = tools.getByRole("row").filter({
      has: page.getByRole("cell", { name: "git", exact: true }),
    });
    await expect(git.getByRole("cell", { name: "2.56.0", exact: true })).toBeVisible();
    await expect(git.getByRole("button")).toHaveCount(0);
    await tools.getByRole("button", { name: "xcode", exact: true }).click();
    await expect(
      tools.getByText("/Applications/Xcode.app", { exact: true }),
    ).toBeVisible();
    await expect(tools.getByText("Xcode 26.0", { exact: true })).toHaveCount(1);
    await page.getByRole("tab", { name: "Metadata", exact: true }).click();
    await expect(
      dialog.getByText("custom.site", { exact: true }),
    ).toBeVisible();
    await dialog.locator("summary").filter({ hasText: "tools.cargo" }).click();
    await expect(
      dialog.getByText('"available": false', { exact: false }),
    ).toBeVisible();
    await noOverflow(page);
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("button", {
        name: "View details for Mac Studio",
        exact: true,
      }),
    ).toBeFocused();
    await page
      .getByRole("button", {
        name: `View details for ${longName}`,
        exact: true,
      })
      .click();
    await expect(
      page
        .getByRole("dialog")
        .getByRole("heading", { name: new RegExp(longName) }),
    ).toBeVisible();
    await noOverflow(page);
    expect(events.writes).toEqual([]);
  });
}

test("detail requests are lazy and stop when their tabs or dialog close", async ({
  page,
}) => {
  await fixtureAPI(page);
  await english(page);
  await page.clock.install();
  const queries = { telemetry: 0, metadata: 0, ota: 0 };
  await page.route("**/api/v1/nodes/*/telemetry", (route) => {
    queries.telemetry++;
    return route.fulfill({ json: nodeTelemetry });
  });
  await page.route("**/api/v1/nodes/*/metadata", (route) => {
    queries.metadata++;
    return route.fulfill({
      json: { startup_id: "start", received_at: null, metadata: {} },
    });
  });
  await page.route("**/api/v1/emissary-updates", (route) => {
    queries.ota++;
    return route.fulfill({ json: [] });
  });
  await page.goto(workspaceURL("/nodes"));
  await expect(page.getByText("Mac Studio", { exact: true })).toBeVisible();
  expect(queries).toEqual({ telemetry: 0, metadata: 0, ota: 0 });
  await openDetails(page);
  await expect.poll(() => queries.telemetry).toBe(1);
  await page.clock.fastForward(31000);
  await expect.poll(() => queries.telemetry).toBe(2);
  await page.getByRole("tab", { name: "Metadata", exact: true }).click();
  await expect.poll(() => queries.metadata).toBe(1);
  await page.clock.fastForward(31000);
  await expect.poll(() => queries.metadata).toBe(2);
  await page.getByRole("tab", { name: "Operations", exact: true }).click();
  await expect.poll(() => queries.ota).toBe(1);
  await page.clock.fastForward(3100);
  await expect.poll(() => queries.ota).toBe(2);
  await page.getByRole("tab", { name: "Overview", exact: true }).click();
  const stoppedTabs = { metadata: queries.metadata, ota: queries.ota };
  await page.clock.fastForward(7000);
  expect({ metadata: queries.metadata, ota: queries.ota }).toEqual(stoppedTabs);
  await page.keyboard.press("Escape");
  const stopped = { ...queries };
  await page.clock.fastForward(35000);
  expect(queries).toEqual(stopped);
});

test("overview and toolchain share delegation health and agent information", async ({
  page,
}) => {
  await fixtureAPI(page);
  await english(page);
  await page.setViewportSize({ width: 320, height: 740 });
  await page.route("**/api/v1/nodes?*", (route) =>
    route.fulfill({ json: [{ ...nodes[0], acp_enabled: true, capabilities: ["acp-diagnostics-v1", "acp-preflight-v1"] }] }),
  );
  const observedAt = "2026-12-04T18:00:00Z";
  let metadataReads = 0;
  await page.route("**/api/v1/nodes/*/metadata", (route) => {
    metadataReads++;
    return route.fulfill({ json: {
      startup_id: "start",
      received_at: null,
      metadata: { "emissary.acp": { adapters: ["pi"] }, "emissary.acp_preflight_adapters": ["pi"], "custom.label": "runner" },
      acp: {
        observed_at: observedAt,
        adapters: [
          { id: "codex", adapter_version: "2.13.0", protocol_version: 1, state: "ready", available: true, preflight_verified: true },
          { id: "pi", adapter_version: "0.3.2", protocol_version: 1, state: "authentication_required", available: false, preflight_verified: false },
        ],
      },
    } });
  });
  await page.goto(workspaceURL("/nodes"));
  await expect(page.locator(".node-card .node-agent-badge")).toHaveText("Agent");
  const dialog = await openDetails(page);
  await expect(dialog.locator(".node-detail-title-row .node-agent-badge")).toHaveText("Agent");
  await expect(dialog.getByText("Enabled · Agent ready")).toBeVisible();
  await expect(dialog.getByRole("switch")).toHaveCount(0);
  const agents = dialog.getByRole("heading", { name: "Agents" }).locator("..");
  const codex = agents.getByRole("listitem").filter({ has: page.getByRole("heading", { name: "Codex", exact: true }) });
  const pi = agents.getByRole("listitem").filter({ has: page.getByRole("heading", { name: "Pi", exact: true }) });
  await expect(codex.getByText("2.13.0", { exact: true })).toBeVisible();
  await expect(codex.getByText("Communication protocol version", { exact: true }).locator("..").locator("dd")).toHaveText("1");
  await expect(codex.getByText("Available", { exact: true })).toBeVisible();
  await expect(pi.getByText("Authentication required", { exact: true })).toBeVisible();
  await expect(codex.getByText("Verified", { exact: true })).toBeVisible();
  await expect(pi.getByText("Unverified", { exact: true })).toBeVisible();
  await expect(agents.locator("time")).toHaveAttribute("datetime", observedAt);
  await noOverflow(page);
  await dialog.getByRole("heading", { name: "Intelligent delegation", exact: true }).locator("..")
    .screenshot({ path: test.info().outputPath("acp-overview.png") });
  await dialog.getByRole("tab", { name: "Toolchain", exact: true }).click();
  await expect(dialog.getByRole("switch", { name: "Intelligent delegation on this device" })).toBeChecked();
  await expect(agents.getByRole("heading", { name: "Pi", exact: true })).toBeVisible();
  await expect(dialog.getByText("acp-diagnostics-v1", { exact: true })).toHaveCount(0);
  expect(metadataReads).toBe(1);
  await dialog.getByRole("tab", { name: "Metadata", exact: true }).click();
  await expect(dialog.getByText("custom.label", { exact: true })).toBeVisible();
  await expect(dialog.getByText(/emissary\.acp/)).toHaveCount(0);
});

test("device delegation switch updates both badges after the server confirms", async ({ page }) => {
  await fixtureAPI(page);
  await english(page);
  await page.setViewportSize({ width: 320, height: 740 });
  let enabled = false;
  const writes: unknown[] = [];
  let confirmFirstWrite!: () => void;
  const firstWrite = new Promise<void>(resolve => { confirmFirstWrite = resolve; });
  const browserDialogs: string[] = [];
  page.on("dialog", async (dialog) => {
    browserDialogs.push(dialog.type());
    await dialog.dismiss();
  });
  await page.route("**/api/v1/nodes?*", (route) =>
    route.fulfill({ json: [{ ...nodes[0], acp_enabled: enabled }, nodes[1]] }),
  );
  await page.route(`**/api/v1/nodes/${nodes[0].id}/acp-policy`, async (route) => {
    expect(route.request().method()).toBe("PATCH");
    const update = route.request().postDataJSON();
    writes.push(update);
    if (writes.length === 1) await firstWrite;
    if (writes.length === 2) return route.fulfill({ status: 409, json: { error: "Device setting changed" } });
    enabled = update.enabled;
    return route.fulfill({ json: { enabled } });
  });
  await page.goto(workspaceURL("/nodes"));
  const cardBadge = page.locator('.node-card[aria-label="Mac Studio"] .node-agent-badge');
  await expect(cardBadge).toHaveCount(0);
  const dialog = await openDetails(page);
  const detailBadge = page.locator(".node-detail-title-row .node-agent-badge");
  await expect(detailBadge).toHaveCount(0);
  await dialog.getByRole("tab", { name: "Toolchain", exact: true }).click();
  const toggle = dialog.getByRole("switch", { name: "Intelligent delegation on this device" });
  await expect(dialog.getByText("Disabled", { exact: true })).toBeVisible();
  await expect(toggle).not.toBeChecked();
  try {
    await toggle.press("Space");
    await expect.poll(() => writes.length).toBe(1);
    await expect(toggle).toBeDisabled();
    await expect(toggle).not.toBeChecked();
    await expect(detailBadge).toHaveCount(0);
    await expect(cardBadge).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(1);
    await dialog.getByRole("tab", { name: "Overview", exact: true }).click();
    await dialog.getByRole("tab", { name: "Toolchain", exact: true }).click();
    await expect(toggle).toBeDisabled();
    await toggle.press("Space");
    expect(writes).toEqual([{ enabled: true }]);
  } finally {
    confirmFirstWrite();
  }
  await expect(toggle).toBeChecked();
  await expect(dialog.getByText("Enabled · No agent ready")).toBeVisible();
  await expect(detailBadge).toHaveText("Agent");
  await expect(cardBadge).toHaveText("Agent");
  await noOverflow(page);
  await dialog.locator(".node-detail-heading").screenshot({ path: test.info().outputPath("agent-badge-detail.png") });
  await toggle.click();
  const failure = page.getByRole("alert").filter({ hasText: "Device setting changed" });
  await expect(failure).toBeVisible();
  await expect(toggle).toBeChecked();
  await expect(detailBadge).toHaveText("Agent");
  await expect(cardBadge).toHaveText("Agent");
  await failure.getByRole("button", { name: "Dismiss notification" }).click();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await expect(dialog.getByText("Disabled", { exact: true })).toBeVisible();
  await expect(detailBadge).toHaveCount(0);
  await expect(cardBadge).toHaveCount(0);
  expect(writes).toEqual([{ enabled: true }, { enabled: false }, { enabled: false }]);
  expect(browserDialogs).toEqual([]);
  await noOverflow(page);
});

test("device members can read delegation state without a switch", async ({ page }) => {
  await fixtureAPI(page, "viewer");
  await english(page);
  await page.goto(workspaceURL("/nodes"));
  const dialog = await openDetails(page, "Linux Runner");
  await expect(dialog.getByText("Disabled")).toBeVisible();
  await expect(dialog.getByText("No agent reported")).toBeVisible();
  await dialog.getByRole("tab", { name: "Toolchain", exact: true }).click();
  await expect(dialog.getByText("Disabled")).toBeVisible();
  await expect(dialog.getByRole("switch")).toHaveCount(0);
});

test("arrow keys switch tabs and the revoke dialog restores focus", async ({
  page,
}) => {
  await fixtureAPI(page);
  await english(page);
  await page.goto(workspaceURL("/nodes"));
  await openDetails(page);
  const overview = page.getByRole("tab", { name: "Overview", exact: true });
  await overview.focus();
  await page.keyboard.press("ArrowRight");
  await expect(
    page.getByRole("tab", { name: "Resources", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("End");
  await expect(
    page.getByRole("tab", { name: "Operations", exact: true }),
  ).toBeFocused();
  await expect(page.getByRole("dialog")).toContainText("An administrator confirms each update");
  await expect(page.getByRole("button", { name: "Set / roll back version", exact: true })).toHaveCount(0);
  await expect(
    page.getByRole("tab", { name: "Operations", exact: true }),
  ).toBeVisible();
  const revoke = page.getByRole("button", { name: "Revoke", exact: true });
  await revoke.click();
  await expect(
    page.getByRole("button", { name: "Confirm revocation", exact: true }),
  ).toBeVisible();
  const layers = await page.locator('[data-app-modal][data-state="open"]').evaluateAll(elements => elements.map(element => Number(getComputedStyle(element).zIndex)));
  expect(layers[1]).toBeGreaterThan(layers[0]);
  await page.keyboard.press("Escape");
  await expect(revoke).toBeFocused();
  await revoke.click();
  await page.getByRole("button", { name: "Keep node", exact: true }).click();
  await expect(revoke).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByRole("button", {
      name: "View details for Mac Studio",
      exact: true,
    }),
  ).toBeFocused();
});

test("missing and expired resource values stay unknown and failed data can be retried", async ({
  page,
}) => {
  await fixtureAPI(page);
  await english(page);
  let available = false;
  await page.route("**/api/v1/nodes/*/telemetry", (route) =>
    available
      ? route.fulfill({
          json: {
            ...nodeTelemetry,
            host: {
              ...nodeTelemetry.host,
              sampled_at: "2020-01-01T00:00:00Z",
              fresh: true,
              sample: {
                ...nodeTelemetry.host!.sample,
                cpu_percent: null,
                available_memory_bytes: null,
                build_disk_available_bytes: null,
              },
            },
          },
        })
      : route.fulfill({
          status: 503,
          json: { error: "Telemetry temporarily unavailable" },
        }),
  );
  await page.goto(workspaceURL("/nodes"));
  const dialog = await openDetails(page);
  await expect(page.locator('[data-notify][data-kind="error"]')).toContainText(
    "Telemetry temporarily unavailable",
  );
  await dialog.locator("summary").filter({ hasText: "Identity and connection" }).click();
  await expect(dialog.getByText("node-main", { exact: true })).toBeVisible();
  available = true;
  await dialog
    .getByRole("button", { name: "Reload data", exact: true })
    .click();
  await expect(dialog.getByText("Apple M4 Max", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Resources", exact: true }).click();
  await expect(
    dialog.getByRole("img", { name: /Historical or expired sample/ }),
  ).toBeVisible();
  await expect(dialog.locator(".node-resource-metric strong")).toHaveText([
    "Unknown",
    "Unknown",
    "Unknown",
  ]);
  await expect(page.locator('[data-notify][data-kind="error"]')).toHaveCount(0);
});

test("old nodes and unavailable metadata preserve the other detail tabs", async ({
  page,
}) => {
  await fixtureAPI(page);
  await english(page);
  await page.route("**/api/v1/nodes/*/metadata", (route) =>
    route.fulfill({
      status: 404,
      json: { error: "Metadata endpoint unavailable" },
    }),
  );
  await page.goto(workspaceURL("/nodes"));
  const dialog = await openDetails(page, "Linux Runner");
  await expect(
    dialog.getByText("Unknown", { exact: true }).first(),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Resources", exact: true }).click();
  await expect(dialog).toContainText("No resource samples have been received");
  await page.getByRole("tab", { name: "Metadata", exact: true }).click();
  await expect(page.locator('[data-notify][data-kind="error"]')).toContainText(
    "Metadata endpoint unavailable",
  );
  if (page.viewportSize()!.width <= 640) {
    const navigation = (await dialog.getByRole("tablist").boundingBox())!;
    await expect.poll(async () => (await page.locator('[data-notify][data-kind="error"]').boundingBox())!.y)
      .toBeGreaterThanOrEqual(navigation.y + navigation.height + 8);
  }
  await page.getByRole("tab", { name: "Toolchain", exact: true }).click({ timeout: 2000 });
  await expect(page.locator('[data-notify][data-kind="error"]')).toContainText("Metadata endpoint unavailable");
  await expect(dialog.getByText("gcc", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Operations", exact: true }).click();
  await expect(
    dialog.getByRole("button", { name: "Configure", exact: true }),
  ).toBeVisible();
  if (page.viewportSize()!.width <= 640) {
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect.poll(async () => (await page.locator('[data-notify][data-kind="error"]').boundingBox())!.y).toBe(72);
  }
});

for (const role of ["viewer", "operator"] as const) {
  test(`${role}: details expose information without management actions`, async ({
    page,
  }) => {
    const events = await fixtureAPI(page, role);
    await english(page);
    await page.goto(workspaceURL("/nodes"));
    const dialog = await openDetails(page);
    await page.getByRole("tab", { name: "Operations", exact: true }).click();
    await expect(dialog.getByTestId("node-ota")).toBeVisible();
    await expect(
      dialog.getByRole("button", {
        name: /^(Configure|Revoke|Set \/ roll back version)$/,
      }),
    ).toHaveCount(0);
    expect(events.writes).toEqual([]);
  });
}

test("saving configuration refreshes details and revoking removes the node", async ({
  page,
}) => {
  await fixtureAPI(page);
  await english(page);
  let node: Node = structuredClone(nodes[0]);
  const writes: unknown[] = [];
  await page.route("**/api/v1/nodes?*", (route) =>
    route.fulfill({ json: [node] }),
  );
  await page.route("**/api/v1/nodes/node-main", async (route) => {
    expect(route.request().method()).toBe("PATCH");
    const update = route.request().postDataJSON();
    writes.push(update);
    node = { ...node, ...update };
    await route.fulfill({ json: {} });
  });
  await page.goto(workspaceURL("/nodes"));
  const dialog = await openDetails(page);
  await page.getByRole("tab", { name: "Operations", exact: true }).click();
  await expect(dialog.locator("form")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Configure", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Node authorization & scheduling", exact: true });
  await editor
    .getByRole("spinbutton", { name: /^Concurrency slots/ })
    .fill("3");
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expect(editor).toBeHidden();
  await expect(
    dialog.getByRole("button", { name: "Configure", exact: true }),
  ).toBeVisible();
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ slots: 3, revoked: false });
  await page.getByRole("tab", { name: "Overview", exact: true }).click();
  await expect(dialog.getByText("1 / 3", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Operations", exact: true }).click();
  await dialog.getByRole("button", { name: "Revoke", exact: true }).click();
  await page
    .getByRole("button", { name: "Confirm revocation", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".node-card")).toHaveCount(0);
  await expect(page.locator(".workspace-filter input")).toBeFocused();
  expect(writes).toHaveLength(2);
  expect(writes[1]).toMatchObject({ slots: 3, draining: true, revoked: true });
});

test("OTA retry stays inside node details and uses the existing action", async ({
  page,
}) => {
  await fixtureAPI(page);
  await english(page);
  let retried = false;
  await page.route("**/api/v1/emissary-version", route => route.fulfill({ json: { product_version: "0.2.0", release_id: "release-current", release_version: "0.2.0", release_status: "ready" } }));
  await page.route("**/api/v1/emissary-updates", (route) =>
    route.fulfill({
      json: [
        {
          id: "failed-update",
          release_id: "release-current",
          node_id: nodes[0].id,
          version: "0.2.0",
          previous_version: "v-old",
          status: retried ? "queued" : "failed",
          error: retried ? null : "Download failed",
          finished_at: retried ? null : "2026-11-14T00:00:00Z",
        },
      ],
    }),
  );
  await page.route(
    "**/api/v1/emissary-updates/failed-update/retry",
    (route) => {
      expect(route.request().method()).toBe("POST");
      retried = true;
      return route.fulfill({ json: {} });
    },
  );
  await page.goto(workspaceURL("/nodes"));
  const dialog = await openDetails(page);
  await page.getByRole("tab", { name: "Operations", exact: true }).click();
  await dialog.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(dialog.getByTestId("node-ota")).not.toContainText(
    "Download failed",
  );
  expect(retried).toBe(true);
  await expect(
    page.getByRole("tab", { name: "Operations", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
});

test("a node removed by polling closes its detail with a notice", async ({
  page,
}) => {
  await fixtureAPI(page);
  await english(page);
  await page.clock.install();
  let present = true;
  await page.route("**/api/v1/nodes?*", (route) =>
    route.fulfill({ json: present ? nodes : [nodes[1]] }),
  );
  await page.goto(workspaceURL("/nodes"));
  await openDetails(page);
  present = false;
  await page.clock.fastForward(10001);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByText(
      "This node is no longer in the current list. Its details have been closed.",
      { exact: true },
    ),
  ).toBeVisible();
});

test("a delayed response cannot populate the next node's details", async ({
  page,
}) => {
  await fixtureAPI(page);
  await english(page);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started = false;
  await page.route("**/api/v1/nodes/node-main/telemetry", async (route) => {
    started = true;
    await pending;
    await route.fulfill({ json: nodeTelemetry });
  });
  await page.goto(workspaceURL("/nodes"));
  await openDetails(page);
  await expect.poll(() => started).toBe(true);
  await page.keyboard.press("Escape");
  const dialog = await openDetails(page, "Linux Runner");
  release();
  await page.getByRole("tab", { name: "Resources", exact: true }).click();
  await expect(dialog).toContainText("No resource samples have been received");
  await expect(dialog.getByText("Apple M4 Max", { exact: true })).toHaveCount(
    0,
  );
});

test("large metadata and tool output wrap while the dialog header remains visible", async ({
  page,
}) => {
  await fixtureAPI(page);
  await english(page);
  await page.route("**/api/v1/nodes/*/telemetry", (route) =>
    route.fulfill({
      json: {
        ...nodeTelemetry,
        inventory: {
          ...nodeTelemetry.inventory,
          inventory: {
            ...nodeTelemetry.inventory!.inventory,
            tools: Object.fromEntries(
              Array.from({ length: 40 }, (_, i) => [
                `compiler-${i}`,
                {
                  available: i % 2 === 0,
                  version: "long-version-output".repeat(30),
                  path: `/tools/${"compiler-path".repeat(30)}`,
                },
              ]),
            ),
          },
        },
      },
    }),
  );
  await page.route("**/api/v1/nodes/*/metadata", (route) =>
    route.fulfill({
      json: {
        startup_id: "startup-long",
        digest: "b".repeat(64),
        received_at: null,
        metadata: Object.fromEntries(
          Array.from({ length: 60 }, (_, i) => [
            `custom.${i}.${"label".repeat(20)}`,
            { value: "unbroken".repeat(60), nested: [1, 2, 3] },
          ]),
        ),
      },
    }),
  );
  await page.goto(workspaceURL("/nodes"));
  const dialog = await openDetails(page);
  await page.getByRole("tab", { name: "Toolchain", exact: true }).click();
  const tools = dialog.getByRole("table", { name: "Tool probe results" });
  await expect(tools.locator(".node-tool-row")).toHaveCount(41);
  const compiler = tools.getByRole("row").filter({
    has: page.getByRole("button", { name: "compiler-39", exact: true }),
  });
  const version = compiler.getByText("long-version-output".repeat(30), { exact: true });
  await expect(version).toHaveCSS("overflow-wrap", "anywhere");
  await compiler.getByRole("button").click();
  await expect(tools.locator(".record-detail:visible").getByText(`/tools/${"compiler-path".repeat(30)}`, { exact: true })).toBeVisible();
  await noOverflow(page);
  await page.getByRole("tab", { name: "Metadata", exact: true }).click();
  await expect(dialog.locator(".node-metadata-list > div")).toHaveCount(60);
  const before = await page
    .getByRole("tab", { name: "Metadata", exact: true })
    .boundingBox();
  await dialog
    .locator(".node-metadata-list > div")
    .last()
    .scrollIntoViewIfNeeded();
  await dialog.locator(".node-metadata-list > div").last().locator("summary").first().click();
  const after = await page
    .getByRole("tab", { name: "Metadata", exact: true })
    .boundingBox();
  expect(Math.abs(after!.y - before!.y)).toBeLessThan(1);
  await noOverflow(page);
  await expect(
    page.getByRole("button", { name: "Close dialog", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
});
