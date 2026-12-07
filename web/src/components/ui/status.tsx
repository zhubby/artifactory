/**
 * [INPUT]: 依赖 Lucide 图标、语义配色和双语状态名称。
 * [OUTPUT]: 提供状态标签、就地文字和具名图标。
 * [POS]: 表格、卡片和详情共用同一套状态表达。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import {
  Archive, ArrowDownToLine, ArrowUp, ArrowUpFromLine, Check, Circle, CircleHelp,
  CirclePause, CircleSlash, Clock3, FilePenLine, HardDrive, Link2Off,
  LoaderCircle, MessageCircleQuestion, Minus, RotateCcw, Search, ShieldAlert,
  ShieldCheck, ShieldOff, Square, Star, Trash2, TriangleAlert, X,
  type LucideIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";

type Tone = "neutral" | "success" | "danger" | "info" | "warning";
type Appearance = readonly [icon: LucideIcon, tone: Tone, animated?: boolean];

const appearances = {
  active: [Check, "success"],
  archived: [Archive, "neutral"],
  deleting: [Trash2, "danger"],
  draft: [FilePenLine, "neutral"],
  pre_release: [FilePenLine, "neutral"],
  release: [Check, "success"],
  publishing: [LoaderCircle, "info", true],
  published: [Check, "success"],
  publish_failed: [X, "danger"],
  not_requested: [Minus, "neutral"],
  resolving: [Search, "info"],
  preparing: [LoaderCircle, "info", true],
  planning: [LoaderCircle, "info", true],
  replanning: [LoaderCircle, "info", true],
  needs_input: [MessageCircleQuestion, "warning"],
  waiting: [Clock3, "neutral"],
  pending: [Clock3, "neutral"],
  queued: [Clock3, "neutral"],
  scheduled: [Clock3, "neutral"],
  leased: [Check, "info"],
  building: [LoaderCircle, "info", true],
  running: [LoaderCircle, "info", true],
  succeeded: [Check, "success"],
  failed: [X, "danger"],
  unavailable: [Minus, "neutral"],
  authentication_required: [ShieldAlert, "warning"],
  checking: [Search, "info"],
  busy: [Clock3, "info"],
  timed_out: [Clock3, "warning"],
  canceled: [CircleSlash, "neutral"],
  cancelled: [CircleSlash, "neutral"],
  canceling: [Square, "warning"],
  interrupted: [CirclePause, "warning"],
  lost: [Link2Off, "danger"],
  online: [Circle, "success"],
  offline: [Circle, "neutral"],
  draining: [Clock3, "warning"],
  revoked: [ShieldOff, "danger"],
  expired: [Clock3, "warning"],
  valid: [ShieldCheck, "success"],
  invalid: [ShieldAlert, "danger"],
  enabled: [Circle, "success"],
  disabled: [Circle, "neutral"],
  default: [Star, "neutral"],
  used: [Check, "success"],
  verified: [ShieldCheck, "success"],
  notarized: [ShieldCheck, "success"],
  notary_required: [ShieldAlert, "warning"],
  unverified: [ShieldAlert, "warning"],
  skipped: [Minus, "neutral"],
  idle: [Circle, "neutral"],
  paused: [CirclePause, "warning"],
  connecting: [LoaderCircle, "info", true],
  connected: [Circle, "success"],
  reconnecting: [RotateCcw, "warning"],
  closed: [Square, "neutral"],
  error: [X, "danger"],
  requested: [ArrowUpFromLine, "info"],
  accepted: [Check, "success"],
  rejected: [X, "danger"],
  completed: [Check, "success"],
  partial: [TriangleAlert, "warning"],
  missing: [Minus, "warning"],
  ambiguous: [CircleHelp, "warning"],
  not_started: [Circle, "neutral"],
  ready: [Check, "success"],
  not_ready: [CirclePause, "warning"],
  offered: [ArrowUpFromLine, "info"],
  activating: [ShieldCheck, "info"],
  above_target: [ArrowUp, "success"],
  awaiting_update: [ArrowUp, "warning"],
  waiting_release: [Clock3, "warning"],
  download: [ArrowDownToLine, "info"],
  downloading: [ArrowDownToLine, "info"],
  space_check: [HardDrive, "info"],
  refresh_url: [RotateCcw, "info"],
  verify: [ShieldCheck, "info"],
  drain: [Clock3, "warning"],
  health: [ShieldCheck, "info"],
  sending: [ArrowUpFromLine, "info"],
  terminated: [Square, "neutral"],
  rolled_back: [RotateCcw, "warning"],
  stalled: [TriangleAlert, "warning"],
  degraded: [TriangleAlert, "warning"],
  unknown: [CircleHelp, "neutral"],
} satisfies Record<string, Appearance>;

const inlineStates = new Set(["online", "offline", "connected", "enabled", "disabled"]);

export function Status({ value, label, small = false, appearance }: {
  value: string;
  label?: string;
  small?: boolean;
  appearance?: "badge" | "dot" | "text" | "icon";
}) {
  const t = useTranslations();
  const key = value.toLowerCase().replaceAll("-", "_");
  const [Icon, tone, animated] = Object.hasOwn(appearances, key)
    ? appearances[key as keyof typeof appearances]
    : appearances.unknown;
  const translation = `status.${key === "cancelled" ? "canceled" : key}`;
  const name = label ?? (t.has(translation) ? t(translation) : t("status.unknown"));
  const mode = appearance ?? (inlineStates.has(key) ? "dot" : "badge");

  return (
    <span
      role="img"
      aria-label={name}
      title={name}
      className={cn("status", small && "status-small", `status-${key}`)}
      data-appearance={mode}
      data-tone={tone}
    >
      {mode === "dot" && <span className="status-dot" aria-hidden="true" />}
      {(mode === "badge" || mode === "icon") &&
        <Icon aria-hidden="true" strokeWidth={2} className={animated ? "status-spin" : undefined} />}
      {mode !== "icon" && <span className="status-label">{name}</span>}
    </span>
  );
}
