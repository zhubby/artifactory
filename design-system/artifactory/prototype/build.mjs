/**
 * [INPUT]: 依赖 Bun、控制台的 Tailwind CSS 和本地字体，以及原型资源。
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

const leonPath = "../../../web/public/fonts/leon-sans.woff2";
const monoPath = "../../../web/public/fonts/pt-mono.ttf";
const [html, theme, brand, leon, mono, leonLicense, monoLicense, miSansLicense, bundle] = await Promise.all([
  readText("index.html"),
  readText("theme.css"),
  dataUrl("assets/brand.svg", "image/svg+xml"),
  dataUrl(leonPath, "font/woff2"),
  dataUrl(monoPath, "font/ttf"),
  readText("../../../web/public/fonts/LeonSans-OFL.txt"),
  readText("../../../web/public/fonts/PTMono-OFL.txt"),
  readText("../../../web/public/fonts/MiSans-License.txt"),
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
let css = compiler.build(scanner.scan())
  .replaceAll(leonPath, leon)
  .replaceAll(monoPath, mono);
const miSansPaths = [...new Set(css.match(/\.\/misans\/[^"')\s]+\.woff2/g))];
const miSansFonts = await Promise.all(miSansPaths.map(async (path) => [
  path, await dataUrl(`../../../web/public/fonts/${path}`, "font/woff2"),
]));
for (const [path, font] of miSansFonts) css = css.replaceAll(path, font);
const script = (await bundle.outputs[0].text())
  .replaceAll("assets/brand.svg", brand)
  .replace(/<\/script/gi, "<\\/script");

const page = html
  .replace('href="assets/brand.svg"', `href="${brand}"`)
  .replace('<link rel="stylesheet" href="theme.css">', () => `<!--\n${leonLicense}\n${monoLicense}\n${miSansLicense}\n-->\n<style>${css}</style>`)
  .replace('<script type="module" src="app.js"></script>', () => `<script>${script}</script>`);
await writeFile(resolve(output), page);
