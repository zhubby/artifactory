/**
 * [INPUT]: 依赖 Playwright 设备配置和可选浏览器通道。
 * [OUTPUT]: 提供桌面、平板和手机的控制台验收配置。
 * [POS]: 普通回归使用默认浏览器，可通过环境变量指定浏览器通道。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { defineConfig, devices } from "@playwright/test";

const port = process.env.ARTIFACTORY_UI_PORT || "3100";
const localURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "./tests/ui",
  timeout: 45000,
  expect: { timeout: 8000 },
  fullyParallel: false,
  workers: 1,
  reporter: [
    ["list"],
    [
      "html",
      {
        outputFolder:
          process.env.ARTIFACTORY_UI_REPORT || "playwright-report/ui",
        open: "never",
      },
    ],
  ],
  outputDir: process.env.ARTIFACTORY_UI_OUTPUT || "test-results/ui",
  use: {
    baseURL: process.env.ARTIFACTORY_UI_URL || localURL,
    channel: process.env.ARTIFACTORY_UI_CHANNEL,
    // Keep functional/visual assertions deterministic on software-rendered CI.
    // motion.spec.ts explicitly enables and verifies real animation frames.
    reducedMotion: "reduce",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: process.env.ARTIFACTORY_UI_PRODUCTION
      ? `npm run start -- --hostname 127.0.0.1 --port ${port}`
      : `npm run dev -- --port ${port}`,
    url: `${localURL}/login`,
    reuseExistingServer: !process.env.CI,
    timeout: 120000,
  },
  projects: [
    {
      name: "desktop",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 1000 },
      },
    },
    {
      name: "tablet",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 820, height: 1180 },
      },
    },
    {
      name: "mobile",
      use: { ...devices["iPhone 13"], defaultBrowserType: "chromium" },
    },
  ],
});
