/**
 * [INPUT]: 依赖设备策略、元数据中的 Agent 握手与健康信息、共享状态组件。
 * [OUTPUT]: 展示 ACP 委派与 Code Agent 状态，在工具链弹窗修改委派。
 * [POS]: 设备概览与工具链共用的 ACP 分区。设备档案持有元数据请求。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useState } from "react";
import { Loading, Status } from "@/components/common";
import { SubmitForm } from "@/components/forms";
import { NodeDataError, NodeFacts, NodeSection, NodeTimestamp } from "@/components/node-detail-parts";
import { useUI } from "@/components/providers";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/dialog";
import { mutation, type useRemote } from "@/lib/api";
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
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const supported = node.capabilities.includes("acp-diagnostics-v1");
  const enabled = node.acp_enabled ?? false;
  const observation = snapshot.data?.acp;
  const adapters = observation?.adapters ?? [];
  const restriction = node.revoked ? "revoked" : !node.online ? "offline"
    : node.draining || node.ota_draining ? "draining" : undefined;
  const delegation = delegationState(enabled, restriction, supported, snapshot);

  return (
    <NodeSection title={t("nodes.acpDelegation")}>
      <div className="flex flex-wrap items-center gap-3">
        <div role="status">
          <Status small value={delegation} label={t(`nodes.acpDelegationState.${delegation}`)} />
        </div>
        {onChange && <Button variant="secondary" size="sm" aria-haspopup="dialog" onClick={() => setEditing(true)}>
          {t("nodes.editAcp")}
        </Button>}
      </div>
      {onChange && <Modal open={editing} onOpenChange={setEditing} dismissible={!saving}
        title={t("nodes.editAcp")} description={t("nodes.acpHint")}>
        <SubmitForm modalCancel disabled={saving} onSubmit={async (form, markSaved) => {
          setSaving(true);
          try {
            const policy = await mutation<{ enabled: boolean }>(
              `/nodes/${node.id}/acp-policy`, { enabled: form.has("enabled") }, "PATCH",
            );
            onChange(policy.enabled);
            markSaved();
            setEditing(false);
          } finally {
            setSaving(false);
          }
        }}>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="enabled" defaultChecked={enabled} />
            {t("nodes.acpSwitch")}
          </label>
        </SubmitForm>
      </Modal>}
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
