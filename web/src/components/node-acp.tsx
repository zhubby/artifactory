/**
 * [INPUT]: 依赖设备策略、元数据中的 Agent 握手与健康信息、共享状态组件。
 * [OUTPUT]: 提供 ACP 委派状态、Code Agent 信息和授权开关。
 * [POS]: 设备概览与工具链共用的 ACP 分区。设备档案持有元数据请求。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useId, useState } from "react";
import { Loading, Status } from "@/components/common";
import { NodeDataError, NodeFacts, NodeSection, NodeTimestamp } from "@/components/node-detail-parts";
import { useUI } from "@/components/providers";
import { mutation, type useRemote } from "@/lib/api";
import { asError } from "@/lib/errors";
import { notify } from "@/lib/notify";
import type { Node, NodeMetadataSnapshot } from "@/lib/types";

const agentNames = {
  pi: "Pi",
  codex: "Codex",
  claude: "Claude Code",
  "claude-code": "Claude Code",
} as const;

type Adapter = NonNullable<NodeMetadataSnapshot["acp"]>["adapters"][number];
type DeviceRestriction = "revoked" | "offline" | "draining";

function adapterState(adapter: Adapter) {
  if (adapter.available) return "ready";
  return adapter.state === "ready" ? "unavailable" : adapter.state;
}

function delegationState(
  enabled: boolean,
  restriction: DeviceRestriction | undefined,
  supported: boolean,
  snapshot: { data?: NodeMetadataSnapshot; error?: Error },
) {
  if (!enabled) return "disabled";
  if (restriction) return restriction;
  if (!supported) return "unavailable";
  if (snapshot.error) return "unknown";
  if (!snapshot.data) return "checking";

  const states = snapshot.data.acp?.adapters.map(adapterState) ?? [];
  return (["ready", "busy", "checking", "authentication_required"] as const)
    .find((state) => states.includes(state)) ?? "unavailable";
}

export function NodeAcp({ node, snapshot, onChange }: {
  node: Node;
  snapshot: Pick<ReturnType<typeof useRemote<NodeMetadataSnapshot>>, "data" | "error" | "reload">;
  onChange?: (enabled: boolean) => void;
}) {
  const { t } = useUI();
  const id = useId();
  const [saving, setSaving] = useState(false);
  const supported = node.capabilities.includes("acp-diagnostics-v1");
  const enabled = node.acp_enabled ?? false;
  const observation = snapshot.data?.acp;
  const adapters = observation?.adapters ?? [];
  const restriction = node.revoked ? "revoked" : !node.online ? "offline"
    : node.draining || node.ota_draining ? "draining" : undefined;
  const delegation = delegationState(enabled, restriction, supported, snapshot);

  async function toggle() {
    if (saving || !onChange) return;
    setSaving(true);
    try {
      const policy = await mutation<{ enabled: boolean }>(
        `/nodes/${node.id}/acp-policy`, { enabled: !enabled }, "PATCH",
      );
      onChange(policy.enabled);
      notify.success(t(policy.enabled ? "nodes.acpEnabled" : "nodes.acpDisabled"));
    } catch (error) {
      notify.error(asError(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <NodeSection title={t("nodes.acpDelegation")}>
      {onChange && (
        <div className="mb-3 flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <p id={`${id}-label`} className="text-sm font-medium">{t("nodes.acpSwitch")}</p>
            <p id={`${id}-hint`} className="mt-1 text-xs leading-5 text-muted-foreground">
              {t("nodes.acpHint")}
            </p>
          </div>
          <button type="button" role="switch" aria-checked={enabled} aria-disabled={saving}
            aria-labelledby={`${id}-label`} aria-describedby={`${id}-hint`}
            className="group flex min-h-11 shrink-0 items-center rounded-md px-1.5 aria-disabled:opacity-50"
            onClick={() => void toggle()}>
            <span aria-hidden="true" className="inline-flex h-6 w-11 items-center rounded-full border border-muted-foreground bg-muted p-0.5 transition-colors group-aria-checked:border-primary group-aria-checked:bg-primary">
              <span className="size-4 rounded-full bg-muted-foreground transition-transform group-aria-checked:translate-x-5 group-aria-checked:bg-primary-foreground motion-reduce:transition-none" />
            </span>
          </button>
        </div>
      )}
      <div role="status">
        <Status small value={delegation} label={t(`nodes.acpDelegationState.${delegation}`)} />
      </div>
      <div className="mt-4 border-t pt-4">
        <h4 className="text-sm font-medium">{t("nodes.acpAgents")}</h4>
        {observation?.observed_at && (
          <p className="node-section-note">
            {t("nodes.acpObservedAt")} <NodeTimestamp value={observation.observed_at} />
          </p>
        )}
        <NodeDataError error={snapshot.error} retry={snapshot.reload} />
        {supported && !snapshot.data && !snapshot.error && <Loading variant="detail" />}
        {(!supported || (snapshot.data && adapters.length === 0)) && (
          <p className="node-empty mt-2">{t("nodes.acpAgentsNotReported")}</p>
        )}
        {adapters.length > 0 && <ul className="mt-2 divide-y divide-border">
          {adapters.map((adapter) => {
            const name = Object.hasOwn(agentNames, adapter.id)
              ? agentNames[adapter.id as keyof typeof agentNames] : adapter.id;
            const health = restriction ?? (snapshot.error ? "unknown" : adapterState(adapter));
            const preflight = adapter.preflight_verified === undefined ? t("nodes.notReported")
              : t(adapter.preflight_verified ? "nodes.acpPreflightVerified" : "nodes.acpPreflightUnverified");
            return (
              <li key={adapter.id} className="min-w-0 py-3 last:pb-0">
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                  <h5 className="min-w-0 text-sm font-medium wrap-anywhere">{name}</h5>
                  <Status small value={health} label={t(`nodes.acpState.${health}`)} />
                </div>
                <NodeFacts optional entries={[
                  [t("nodes.acpAgentId"), name === adapter.id ? undefined : <code>{adapter.id}</code>],
                  [t("nodes.acpAdapterVersion"), adapter.adapter_version],
                  [t("nodes.acpProtocolVersion"), adapter.protocol_version],
                  [t("nodes.acpPreflight"), preflight],
                ]} />
              </li>
            );
          })}
        </ul>}
      </div>
    </NodeSection>
  );
}
