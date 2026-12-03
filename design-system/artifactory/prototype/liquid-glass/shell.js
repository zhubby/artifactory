/**
 * [INPUT]: 依赖 Glass HQ DOM API、项目外壳和内容脚本。
 * [OUTPUT]: 提供项目导航、主题切换和背景玻璃。
 * [POS]: 原型入口。玻璃场景只采样环境背景。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { createGlassScene } from "../../../../web/node_modules/@glass-sdk/liquid-glass/dist/index.js";
import { mountContent } from "./content.js";

const paths = {
  activity: "M3 12h4l3-7 4 14 3-7h4",
  arrowRight: "M5 12h14m-6-6 6 6-6 6",
  arrowUpRight: "M7 17 17 7M7 7h10v10",
  box: "m12 3 9 5v8l-9 5-9-5V8l9-5Zm0 9 9-4m-9 4L3 8m9 4v9",
  branch: "M6 7v10m0 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4ZM6 7a2 2 0 1 1 0-4 2 2 0 0 1 0 4Zm12 0a2 2 0 1 1 0-4 2 2 0 0 1 0 4ZM18 7c0 7-12 6-12 10",
  check: "m5 12 4 4L19 6",
  chevronDown: "m6 9 6 6 6-6",
  chevronRight: "m9 6 6 6-6 6",
  clock: "M12 7v5l3 2m6-2a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z",
  filter: "M4 7h16m-13 5h10m-7 5h4",
  layers: "m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5",
  "layout-grid": "M4 4h6v6H4zm10 0h6v6h-6zM4 14h6v6H4zm10 0h6v6h-6z",
  loader: "M20 12a8 8 0 1 1-8-8",
  menu: "M4 6h16M4 12h16M4 18h16",
  minus: "M6 12h12",
  moon: "M20.8 14.4A9 9 0 0 1 9.6 3.2a9 9 0 1 0 11.2 11.2Z",
  package: "m12 3 9 5v8l-9 5-9-5V8l9-5Zm0 9 9-4m-9 4L3 8m9 4v9M7.5 5.5l9 5",
  plus: "M5 12h14m-7-7v14",
  search: "M20 20l-4-4m2-5a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z",
  sun: "M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5m-2 7a5 5 0 1 1-10 0 5 5 0 0 1 10 0Z",
  tag: "M3 4h8l10 10-7 7L3 10V4Zm5 4h.01",
  x: "m6 6 12 12M18 6 6 18",
};

window.prototypeIcons = (name, size = 18) => {
  if (name === "brand") {
    return '<svg viewBox="0 0 256 256" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M16 224 112 32H144L240 224H192L128 96 96 160H128L144 192H80L64 224Z"/></svg>';
  }
  const path = paths[name];
  return path ? `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>` : "";
};

const root = document.documentElement;
const theme = document.querySelector(".theme-toggle");
const navigation = document.querySelector(".nav-toggle");
const sidebar = document.querySelector(".sidebar");
const narrow = matchMedia("(max-width: 760px)");
const preferences = [
  matchMedia("(prefers-reduced-transparency: reduce)"),
  matchMedia("(prefers-contrast: more)"),
  matchMedia("(forced-colors: active)"),
];
const capture = document.querySelector(".scene-backdrop");
let scene;
let surfaces = [];
let scheduled = false;

function updateNavigation(open = false) {
  sidebar.dataset.open = String(open);
  sidebar.inert = narrow.matches && !open;
  navigation.setAttribute("aria-expanded", String(open));
  navigation.setAttribute("aria-label", open ? "关闭项目导航" : "打开项目导航");
}

function updateTheme(appearance) {
  root.dataset.theme = appearance;
  const dark = appearance === "dark";
  theme.innerHTML = window.prototypeIcons(dark ? "sun" : "moon");
  theme.title = dark ? "切换到浅色" : "切换到深色";
  theme.setAttribute("aria-label", theme.title);
  scene?.configure({ appearance });
}

function reconcileGlass() {
  scheduled = false;
  if (preferences.some((query) => query.matches)) {
    scene?.destroy();
    scene = undefined;
    surfaces.forEach(({ layer }) => layer.remove());
    surfaces = [];
    return;
  }
  if (!scene && typeof OffscreenCanvas !== "undefined") {
    scene = createGlassScene({ root: capture, appearance: root.dataset.theme, tintAmount: "default", adaptive: false });
  }
  if (!scene) return;
  surfaces = surfaces.filter(({ host, surface, layer }) => {
    if (host.isConnected && host.getClientRects().length) return true;
    surface.remove();
    layer.remove();
    return false;
  });
  for (const host of document.querySelectorAll("[data-glass]")) {
    if (!host.getClientRects().length || surfaces.some((entry) => entry.host === host)) continue;
    const layer = document.createElement("span");
    layer.className = "glass-layer";
    layer.setAttribute("aria-hidden", "true");
    host.prepend(layer);
    const surface = scene.addSurface(layer, { bleed: 0 });
    surfaces.push({ host, layer, surface });
  }
}

function scheduleGlass() {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(reconcileGlass);
}

document.querySelectorAll("[data-icon]").forEach((element) => {
  element.innerHTML = window.prototypeIcons(element.dataset.icon);
});
theme.addEventListener("click", () => updateTheme(root.dataset.theme === "dark" ? "light" : "dark"));
navigation.addEventListener("click", () => {
  updateNavigation(navigation.getAttribute("aria-expanded") !== "true");
  scheduleGlass();
});
document.addEventListener("click", (event) => {
  if (narrow.matches && event.target.closest("[data-view]")) {
    updateNavigation();
    document.querySelector("#workspace-content").focus();
    scheduleGlass();
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !narrow.matches || sidebar.inert) return;
  updateNavigation();
  navigation.focus();
  scheduleGlass();
});
narrow.addEventListener("change", () => { updateNavigation(); scheduleGlass(); });
preferences.forEach((query) => query.addEventListener("change", scheduleGlass));
new MutationObserver(scheduleGlass).observe(document.querySelector("#workspace-content"), { childList: true });
updateNavigation();
updateTheme(root.dataset.theme);
mountContent();
scheduleGlass();
