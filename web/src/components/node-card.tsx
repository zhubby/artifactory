/**
 * [INPUT]: 依赖节点快照、身份摘要、状态组件及 UI 词条。
 * [OUTPUT]: 提供节点身份、智能体与虚拟化角标、状态、任务槽位和标题详情入口。
 * [POS]: 设备列表与卡片共用身份、硬件和容量快照。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { Apple, ArrowUpRight, Bot, Layers3, Monitor, Smartphone, Terminal } from "lucide-react";
import { SkeletonBlock, Status } from "@/components/common";
import { useUI } from "@/components/providers";
import type { Node } from "@/lib/types";
import { nodeHardware, nodeHostname } from "@/lib/node-identity";

export const nodePlatform = (os: string) => ({ android: "Android", darwin: "macOS", linux: "Linux", windows: "Windows" })[os] || os;
const platformIcons = new Map([["android", Smartphone], ["darwin", Apple], ["linux", Terminal]]);
export const nodeStatus = (node: Node) => node.revoked ? "revoked" : node.draining || node.ota_draining ? "draining" : node.online ? "online" : "offline";

export function NodeAgentBadge({ enabled }: { enabled: boolean }) {
  const { t } = useUI();
  if (!enabled) return null;
  return <span className="tag node-title-badge node-agent-badge" title={t("nodes.acpEnabled")}><Bot aria-hidden="true" />{t("nodes.agentBadge")}</span>;
}

export function NodeVirtualizationBadge({ virtualization }: { virtualization?: string | null }) {
  const environment = virtualization?.trim();
  if (!environment) return null;
  return <span className="tag node-title-badge node-virtualization-badge" title={environment}><Layers3 aria-hidden="true" />Virtualization</span>;
}

export function NodeCardSkeleton() {
  return <article className="node-card">
    <div className="node-identity">
      <SkeletonBlock className="node-icon" />
      <div className="min-w-0 flex-1">
        <SkeletonBlock className="h-3.5 w-3/5" />
        <SkeletonBlock className="mt-2 w-4/5" />
      </div>
    </div>
    <div className="node-status"><SkeletonBlock className="h-3 w-11" /></div>
    <div className="node-pool"><SkeletonBlock className="w-20" /></div>
    <div className="node-capacity">
      <div className="flex justify-between gap-2">
        <SkeletonBlock className="w-16" /><SkeletonBlock className="w-7" />
      </div>
      <SkeletonBlock className="node-capacity-track w-full" />
    </div>
  </article>;
}

export function NodeCard({ node, onDetails }: {
  node: Node;
  onDetails: () => void;
}) {
  const { t, number } = useUI();
  const utilization = node.slots > 0 ? Math.min(100, Math.max(0, node.active_jobs / node.slots * 100)) : 0;
  const hostname = nodeHostname(node);
  const identity = [hostname && hostname !== node.name ? hostname : undefined, `${nodePlatform(node.os)} / ${node.arch}`, node.id.slice(0, 8)].filter(Boolean).join(" · ");
  const hardware = nodeHardware(node).join(" · ");
  const subtitle = [identity, hardware].filter(Boolean).join(" · ");
  const PlatformIcon = platformIcons.get(node.os) ?? Monitor;
  const detailsLabel = t("nodes.viewNamed", { name: node.name });
  return <article className="node-card" aria-label={node.name} data-node-platform={node.os}>
    <div className="node-identity">
      <span className="node-icon"><PlatformIcon size={23} aria-hidden="true" /></span>
      <div className="min-w-0">
        <h2 className="node-title-row min-w-0 text-sm font-medium">
          <button type="button" className="node-title" onClick={onDetails} aria-label={detailsLabel} title={node.name}>
            <span className="truncate">{node.name}</span>
            <ArrowUpRight className="node-title-arrow" aria-hidden="true" />
          </button>
          <NodeAgentBadge enabled={node.acp_enabled} />
          <NodeVirtualizationBadge virtualization={node.identity?.virtualization} />
        </h2>
        <p className="node-identity-line mt-1 font-mono text-code text-muted-foreground" title={subtitle}>
          {identity}{hardware && <> · <span>{hardware}</span></>}
        </p>
      </div>
    </div>
    <div className="node-status"><Status small value={nodeStatus(node)} /></div>
    <div className="node-pool flex min-w-0 items-center gap-2 text-xs text-muted-foreground" title={node.pool_name}>
      <Layers3 size={14} className="shrink-0" aria-hidden="true" /><span className="truncate">{node.pool_name}</span>
    </div>
    <div className="node-capacity">
      <div className="mb-2 flex justify-between gap-2 text-xs text-muted-foreground">
        <span className="truncate">{t("nodes.capacity")}</span><span className="shrink-0 whitespace-nowrap font-mono tabular-nums">{number(node.active_jobs)} / {number(node.slots)}</span>
      </div>
      <div className="node-capacity-track" data-empty={node.active_jobs === 0 || undefined} role="meter" aria-label={t("nodes.capacity")}
        aria-valuemin={0} aria-valuemax={Math.max(node.slots, node.active_jobs, 1)} aria-valuenow={node.active_jobs}
        aria-valuetext={t("nodes.capacityValue", { used: node.active_jobs, total: node.slots })}>
        <div className="node-capacity-fill" style={{ width: utilization + "%" }} />
      </div>
    </div>
  </article>;
}
