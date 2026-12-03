/**
 * [INPUT]: 依赖 Bun、控制台锁定的 Tailwind CSS 以及原型资源。
 * [OUTPUT]: 将原型、字体与品牌打包成可离线运行的单个 HTML。
 * [POS]: 交互原型构建入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compile } from "../../../web/node_modules/@tailwindcss/node/dist/index.mjs";
import { Scanner } from "../../../web/node_modules/@tailwindcss/oxide/index.js";

const output = process.argv[2];
if (!output) throw new Error("Usage: bun build.mjs <output.html>");

const file = (name) => fileURLToPath(new URL(name, import.meta.url));
const readText = (name) => readFile(file(name), "utf8");
const dataUrl = async (name, mime) => `data:${mime};base64,${(await readFile(file(name))).toString("base64")}`;

const [html, theme, brand, inter, mono, interLicense, monoLicense, bundle] = await Promise.all([
  readText("index.html"),
  readText("theme.css"),
  dataUrl("assets/brand.svg", "image/svg+xml"),
  dataUrl("assets/inter.woff2", "font/woff2"),
  dataUrl("assets/mono.woff2", "font/woff2"),
  readText("assets/Inter-OFL.txt"),
  readText("assets/Mono-OFL.txt"),
  Bun.build({
    entrypoints: [file("app.js")],
    target: "browser",
    format: "iife",
  }),
]);
if (!bundle.success) throw new Error(bundle.logs.join("\n"));

const compiler = await compile(theme, {
  base: file("."),
  from: file("theme.css"),
  onDependency() {},
  shouldRewriteUrls: false,
});
const scanner = new Scanner({ sources: compiler.sources });
const css = compiler.build(scanner.scan())
  .replaceAll("assets/inter.woff2", inter)
  .replaceAll("assets/mono.woff2", mono);
const script = (await bundle.outputs[0].text())
  .replaceAll("assets/brand.svg", brand)
  .replace(/<\/script/gi, "<\\/script");

const page = html
  .replace('href="assets/brand.svg"', `href="${brand}"`)
  .replace('  <link rel="preload" href="assets/inter.woff2" as="font" type="font/woff2" crossorigin>\n', "")
  .replace('<link rel="stylesheet" href="theme.css">', () => `<!--\n${interLicense}\n${monoLicense}\n-->\n<style>${css}</style>`)
  .replace('<script type="module" src="app.js"></script>', () => `<script>${script}</script>`);
await writeFile(resolve(output), page);
