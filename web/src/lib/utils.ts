/**
 * [INPUT]: 依赖 clsx、tailwind-merge、原生键盘事件和浏览器的日期格式化能力。
 * [OUTPUT]: 识别输入法按键，合并样式类，格式化摘要、日期、字节数和耗时。
 * [POS]: 控制台交互与展示共用的纯函数，调用方提供原始值。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function isCompositionKey(event: KeyboardEvent) {
  // 部分浏览器在确认候选词时已清除 isComposing，只保留键码 229。
  return event.isComposing || event.keyCode === 229;
}

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
export function short(value?: string | null) {
  return value ? value.slice(0, 8) : "—";
}
export function date(value?: string | null, locale = "zh-CN") {
  return value
    ? new Intl.DateTimeFormat(locale, {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).format(new Date(value))
    : "—";
}
export function bytes(value?: number) {
  if (value === undefined) return "—";
  if (value < 1024) return `${value} B`;
  return `${(value / 1024 ** Math.floor(Math.log(value) / Math.log(1024))).toFixed(1)} ${["B", "KiB", "MiB", "GiB", "TiB"][Math.floor(Math.log(value) / Math.log(1024))]}`;
}
export function elapsed(start?: string | null, end?: string | null) {
  if (!start) return "—";
  const seconds = Math.max(
    0,
    Math.floor(
      ((end ? new Date(end).getTime() : Date.now()) -
        new Date(start).getTime()) /
        1000,
    ),
  );
  return seconds < 60
    ? `${seconds}s`
    : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}
