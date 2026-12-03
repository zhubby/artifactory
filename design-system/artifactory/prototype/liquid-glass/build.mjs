/**
 * [INPUT]: 依赖 Bun、Web 锁定的 Glass HQ SDK 和原型源码。
 * [OUTPUT]: 生成可直接在浏览器打开的独立 HTML。
 * [POS]: 原型本地打包入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const output = process.argv[2];
if (!output) throw new Error("Usage: bun build.mjs <output.html>");

const asset = (name) => new URL(name, import.meta.url);
const [html, styles, license, bundle] = await Promise.all([
  readFile(asset("./index.html"), "utf8"),
  readFile(asset("./styles.css"), "utf8"),
  readFile(asset("../../../../web/node_modules/@glass-sdk/liquid-glass/LICENSE"), "utf8"),
  Bun.build({
    entrypoints: [asset("./shell.js").pathname],
    target: "browser",
    format: "iife",
    plugins: [{
      name: "standalone-glass-worker",
      setup(build) {
        build.onLoad({ filter: /liquid-glass\/dist\/chunks\/client-[^/]+\.js$/ }, async ({ path }) => {
          // Chromium 的 file: 页面支持经典 Blob Worker。SDK 的 Worker 主体无需模块导入。
          const source = await readFile(path, "utf8");
          const revoke = "URL.revokeObjectURL(import.meta.url);";
          if (!source.includes(revoke)) throw new Error("Review the bundled Glass HQ Worker before upgrading the SDK.");
          return {
            contents: source.replace(revoke, "URL.revokeObjectURL(self.location.href);")
              .replaceAll('type: "module"', 'type: "classic"'),
            loader: "js",
          };
        });
      },
    }],
  }),
]);
if (!bundle.success) throw new Error(bundle.logs.join("\n"));

const script = (await bundle.outputs[0].text()).replace(/<\/script/gi, "<\\/script");
const page = html
  .replace('<link rel="stylesheet" href="./styles.css">', () => `<style>${styles}</style>`)
  .replace('<script type="module" src="./shell.js"></script>', () => `<!--\n${license}-->\n<script>${script}</script>`);
await writeFile(resolve(output), page);
