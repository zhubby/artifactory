/**
 * [INPUT]: 依赖 Lucide 图标、语义配色和双语状态名称。
 * [OUTPUT]: 提供具名状态图标，涵盖 ACP 不可用和诊断超时。
 * [POS]: 表格、卡片和详情共用同一套状态表达。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import {
  Archive, ArrowDownToLine, ArrowUp, ArrowUpFromLine, Ban, Check, Circle,
  CircleHelp, CirclePause, CircleSlash, ClipboardCheck, Clock3, CloudUpload, Cog,
  FilePenLine, HardDrive, Hourglass, Link2Off, ListChecks, LoaderCircle, MessageCircleQuestion,
  Minus, PackageCheck, PlugZap, Power, PowerOff, Radio, RotateCcw, Search,
  ShieldAlert, ShieldCheck, ShieldOff, SlidersHorizontal, Sparkles, Square,
  Star, TimerOff, Trash2, TriangleAlert, Unplug, Wifi, WifiOff, Workflow, X,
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
  publishing: [CloudUpload, "info"],
  published: [PackageCheck, "success"],
  publish_failed: [X, "danger"],
  not_requested: [Minus, "neutral"],
  resolving: [Search, "info"],
  preparing: [SlidersHorizontal, "info"],
  planning: [Sparkles, "info"],
  replanning: [Workflow, "info"],
  needs_input: [MessageCircleQuestion, "warning"],
  waiting: [Clock3, "warning"],
  pending: [Clock3, "warning"],
  queued: [Hourglass, "warning"],
  leased: [ClipboardCheck, "info"],
  building: [Cog, "info"],
  running: [LoaderCircle, "info", true],
  succeeded: [Check, "success"],
  failed: [X, "danger"],
  unavailable: [CirclePause, "warning"],
  authentication_required: [ShieldAlert, "warning"],
  checking: [Search, "info"],
  busy: [Cog, "info"],
  timed_out: [TimerOff, "warning"],
  canceled: [CircleSlash, "neutral"],
  cancelled: [CircleSlash, "neutral"],
  canceling: [Square, "warning"],
  interrupted: [Unplug, "warning"],
  lost: [Link2Off, "danger"],
  online: [Wifi, "success"],
  offline: [WifiOff, "neutral"],
  draining: [ListChecks, "warning"],
  revoked: [ShieldOff, "danger"],
  expired: [TimerOff, "warning"],
  valid: [ShieldCheck, "success"],
  invalid: [ShieldAlert, "danger"],
  enabled: [Power, "success"],
  disabled: [PowerOff, "neutral"],
  default: [Star, "neutral"],
  used: [Check, "success"],
  verified: [ShieldCheck, "success"],
  notarized: [ClipboardCheck, "success"],
  notary_required: [ShieldAlert, "warning"],
  unverified: [ShieldAlert, "warning"],
  skipped: [Minus, "neutral"],
  idle: [Circle, "neutral"],
  paused: [CirclePause, "warning"],
  connecting: [PlugZap, "info"],
  connected: [Radio, "success"],
  reconnecting: [RotateCcw, "warning"],
  closed: [Square, "neutral"],
  error: [X, "danger"],
  requested: [ArrowUpFromLine, "info"],
  accepted: [ClipboardCheck, "success"],
  rejected: [Ban, "danger"],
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
  waiting_release: [Hourglass, "warning"],
  download: [ArrowDownToLine, "info"],
  downloading: [ArrowDownToLine, "info"],
  space_check: [HardDrive, "info"],
  refresh_url: [RotateCcw, "info"],
  verify: [ShieldCheck, "info"],
  drain: [ListChecks, "warning"],
  health: [ShieldCheck, "info"],
  sending: [ArrowUpFromLine, "info"],
  terminated: [Square, "neutral"],
  rolled_back: [RotateCcw, "warning"],
  stalled: [TriangleAlert, "warning"],
  degraded: [TriangleAlert, "warning"],
  unknown: [CircleHelp, "neutral"],
} satisfies Record<string, Appearance>;

export function Status({ value, label, small = false }: {
  value: string;
  label?: string;
  small?: boolean;
}) {
  const t = useTranslations();
  const key = value.toLowerCase().replaceAll("-", "_");
  const [Icon, tone, animated] = Object.hasOwn(appearances, key)
    ? appearances[key as keyof typeof appearances]
    : appearances.unknown;
  const translation = `status.${key}`;
  const name = label ?? (t.has(translation) ? t(translation) : value);

  return (
    <span
      role="img"
      aria-label={name}
      title={name}
      className={cn("status", small && "status-small", `status-${key}`)}
      data-tone={tone}
    >
      <Icon aria-hidden="true" strokeWidth={2.15} className={animated ? "status-spin" : undefined} />
    </span>
  );
}
