/**
 * [INPUT]: 依赖 Glass HQ DOM 场景、环境背景和浏览器辅助偏好。
 * [OUTPUT]: 为可见导航、工具组和插画注册共享玻璃渲染器。
 * [POS]: 根布局的装饰层，场景只采样独立的环境背景。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useEffect, useRef } from "react";
import type { GlassScene, GlassSurfaceHandle } from "@glass-sdk/liquid-glass";

const surfaces = [
  ".sidebar,.workspace-topbar,.notification-page-header",
  ".prism-auth-glass,.ph-glass,.prism-hall .header-tools,.prism-project-tile,.prism-project-node",
  ".prism-project-toolbar,.audit-toolbar,.node-detail-tabs,.terminal-controls",
].join(",");

type Registration = { layer: HTMLElement; surface: GlassSurfaceHandle };

function supportsGlass() {
  if (typeof OffscreenCanvas === "undefined" || typeof Worker === "undefined" ||
      !("transferControlToOffscreen" in HTMLCanvasElement.prototype)) return false;
  const context = document.createElement("canvas").getContext("webgl2", {
    failIfMajorPerformanceCaveat: true,
  });
  if (!context) return false;
  const info = context.getExtension("WEBGL_debug_renderer_info");
  const renderer = info ? String(context.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "";
  context.getExtension("WEBGL_lose_context")?.loseContext();
  return !/swiftshader|llvmpipe|software rasterizer|microsoft basic render/i.test(renderer);
}

export function LiquidGlass() {
  const backdrop = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!backdrop.current) return;
    const captureRoot: HTMLDivElement = backdrop.current;
    const root = document.documentElement;
    const preferences = [
      matchMedia("(prefers-reduced-transparency: reduce)"),
      matchMedia("(prefers-contrast: more)"),
      matchMedia("(forced-colors: active)"),
    ];
    const elements = new Map<HTMLElement, Registration | null>();
    let scene: GlassScene | undefined;
    let loading = false;
    let unavailable = false;
    let disposed = false;
    let frame = 0;

    const appearance = () => root.dataset.theme === "light" ? "light" : "dark";
    const enabled = () => !unavailable && !preferences.some(query => query.matches)
      && root.dataset.transparency !== "reduce" && root.dataset.contrast !== "more";

    function remove(registration: Registration) {
      registration.surface.remove();
      registration.layer.remove();
    }

    const visibility = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const element = entry.target as HTMLElement;
        if (!scene || !enabled() || !elements.has(element) || !element.isConnected) continue;
        const registration = elements.get(element);
        if (entry.isIntersecting && !registration) {
          const layer = document.createElement("span");
          layer.className = "liquid-glass-layer";
          layer.setAttribute("aria-hidden", "true");
          element.prepend(layer);
          const surface = scene.addSurface(layer, { bleed: 0 });
          elements.set(element, { layer, surface });
        } else if (!entry.isIntersecting && registration) {
          remove(registration);
          elements.set(element, null);
        }
      }
    });

    function clear() {
      visibility.disconnect();
      for (const registration of elements.values()) registration?.layer.remove();
      elements.clear();
      scene?.destroy();
      scene = undefined;
    }

    function applyPreferences() {
      if (!enabled()) {
        cancelAnimationFrame(frame);
        frame = 0;
        clear();
        return;
      }
      scene?.configure({ appearance: appearance() });
      schedule();
    }

    async function sync() {
      frame = 0;
      if (!enabled()) {
        clear();
        return;
      }
      if (!document.querySelector(surfaces)) {
        clear();
        return;
      }
      if (!scene && !loading) {
        loading = true;
        try {
          if (!supportsGlass()) {
            unavailable = true;
            return;
          }
          const { createGlassScene } = await import("@glass-sdk/liquid-glass");
          if (disposed || !enabled() || !document.querySelector(surfaces)) return;
          scene = createGlassScene({
            root: captureRoot,
            appearance: appearance(),
            tintAmount: "tinted",
            material: "regular",
            adaptive: false,
          });
        } catch {
          unavailable = true;
          return;
        } finally {
          loading = false;
        }
      }
      if (!scene) return;
      for (const [element, registration] of elements) {
        if (element.isConnected && element.matches(surfaces)) continue;
        visibility.unobserve(element);
        if (registration) remove(registration);
        elements.delete(element);
      }
      document.querySelectorAll<HTMLElement>(surfaces).forEach(element => {
        if (elements.has(element)) return;
        elements.set(element, null);
        visibility.observe(element);
      });
    }

    function schedule() {
      if (!frame && !disposed) frame = requestAnimationFrame(() => void sync());
    }

    const dom = new MutationObserver(records => {
      const changed = records.some(record => {
        if (record.type === "attributes") {
          const target = record.target as HTMLElement;
          return elements.has(target) || target.matches(surfaces);
        }
        return [...record.addedNodes, ...record.removedNodes].some(node =>
          node instanceof HTMLElement && (node.matches(surfaces) || node.querySelector(surfaces)));
      });
      if (changed) schedule();
    });
    const theme = new MutationObserver(applyPreferences);
    dom.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
    theme.observe(root, { attributes: true, attributeFilter: ["data-theme", "data-transparency", "data-contrast"] });
    preferences.forEach(query => query.addEventListener("change", applyPreferences));
    schedule();
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      dom.disconnect();
      theme.disconnect();
      preferences.forEach(query => query.removeEventListener("change", applyPreferences));
      clear();
    };
  }, []);
  return <div ref={backdrop} className="liquid-glass-backdrop" aria-hidden="true"><div /></div>;
}
