/**
 * [INPUT]: 依赖 React Bits SpotlightCard 的边缘聚光实现与控制台动效偏好。
 * [OUTPUT]: 提供随指针移动的终端圆角边缘高光。
 * [POS]: 聚光层仅装饰终端外框。来源与许可见 THIRD_PARTY_NOTICES.md。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useEffect, useRef, type PointerEvent, type ReactNode } from "react";
import { usePreferences } from "@/components/providers";

export function TerminalSpotlight({ children }: { children: ReactNode }) {
  const surface = useRef<HTMLDivElement>(null);
  const frame = useRef(0);
  const { motion } = usePreferences();

  useEffect(() => () => cancelAnimationFrame(frame.current), [motion]);

  function move(event: PointerEvent<HTMLDivElement>) {
    if (!motion || event.pointerType !== "mouse") return;
    const { clientX, clientY } = event;
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const node = surface.current;
      if (!node) return;
      const rect = node.getBoundingClientRect();
      node.style.setProperty("--spotlight-x", `${clientX - rect.left}px`);
      node.style.setProperty("--spotlight-y", `${clientY - rect.top}px`);
    });
  }

  return <div ref={surface} className="terminal-surface" onPointerMove={move}
    onPointerLeave={() => cancelAnimationFrame(frame.current)}>
    {children}
    <span className="spotlight-edge" aria-hidden="true" />
  </div>;
}
