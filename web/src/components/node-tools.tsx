/**
 * [INPUT]: 依赖节点诊断、库存工具快照、授权 ACP 接口和共享状态图标。
 * [OUTPUT]: 提供设备 ACP 开关、适配器就绪状态、工具列表及签名授权。
 * [POS]: 节点详情的环境分区；库存字段覆盖同名诊断字段。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useId, useState } from "react";
import {
  NodeDisclosure,
  NodeDataError,
  NodeFacts,
  NodeSection,
  NodeTimestamp,
} from "@/components/node-detail-parts";
import { Loading, Status } from "@/components/common";
import { useUI } from "@/components/providers";
import { mutation, useRemote } from "@/lib/api";
import { asError } from "@/lib/errors";
import { notify } from "@/lib/notify";
import type { Node, NodeInventory, NodeMetadataSnapshot } from "@/lib/types";

function NodeAcp({ node, canManage, onChange }: {
  node: Node;
  canManage: boolean;
  onChange: (enabled: boolean) => void;
}) {
  const { t } = useUI();
  const id = useId();
  const [saving, setSaving] = useState(false);
  const supported = node.capabilities.includes("acp-diagnostics-v1");
  const enabled = node.acp_enabled ?? false;
  const snapshot = useRemote<NodeMetadataSnapshot>(supported ? `/nodes/${node.id}/metadata` : null, 10000);
  const observation = snapshot.data?.acp;
  const ready = observation?.adapters.some((adapter) => adapter.available);

  async function toggle() {
    if (saving) return;
    setSaving(true);
    try {
      const policy = await mutation<{ enabled: boolean }>(
        `/nodes/${node.id}/acp-policy`,
        { enabled: !enabled },
        "PATCH",
      );
      onChange(policy.enabled);
      notify.success(t(policy.enabled ? "nodes.acpEnabled" : "nodes.acpDisabled"));
    } catch (error) {
      notify.error(asError(error));
    } finally {
      setSaving(false);
    }
  }

  const state = !enabled ? "disabled"
    : !node.online ? "offline"
    : !supported || node.revoked ? "unavailable"
    : ready ? "ready"
    : !snapshot.data && !snapshot.error ? "checking"
    : "unavailable";

  return (
    <NodeSection title={t("nodes.acpDelegation")}>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p id={`${id}-label`} className="text-sm font-medium">{t("nodes.acpSwitch")}</p>
          <p id={`${id}-hint`} className="mt-1 text-xs leading-5 text-muted-foreground">
            {t("nodes.acpHint")}
          </p>
        </div>
        {canManage && (
          <button type="button" role="switch" aria-checked={enabled} aria-disabled={saving}
            aria-labelledby={`${id}-label`} aria-describedby={`${id}-hint`}
            className="group flex min-h-11 shrink-0 items-center rounded-md px-1.5 aria-disabled:opacity-50"
            onClick={() => void toggle()}>
            <span aria-hidden="true" className="inline-flex h-6 w-11 items-center rounded-full border border-muted-foreground bg-muted p-0.5 transition-colors group-aria-checked:border-primary group-aria-checked:bg-primary">
              <span className="size-4 rounded-full bg-muted-foreground transition-transform group-aria-checked:translate-x-5 group-aria-checked:bg-primary-foreground motion-reduce:transition-none" />
            </span>
          </button>
        )}
      </div>
      <div className="mt-3" role="status">
        <Status small value={state} label={t(`nodes.acpDelegationState.${state}`)} />
      </div>
      {supported && <AcpAdapters snapshot={snapshot} />}
    </NodeSection>
  );
}

function AcpAdapters({ snapshot }: {
  snapshot: { data?: NodeMetadataSnapshot; error?: Error; reload: () => Promise<unknown> };
}) {
  const { t } = useUI();
  const observation = snapshot.data?.acp;
  return (
    <div className="mt-5 border-t pt-4">
      <h4 className="mb-3 text-sm font-medium">{t("nodes.acpAdapters")}</h4>
      <NodeDataError error={snapshot.error} retry={snapshot.reload} />
      {!snapshot.data && !snapshot.error && <Loading variant="detail" />}
      {!!observation?.adapters.length && (
        <>
          {observation.observed_at && (
            <NodeFacts entries={[[t("nodes.acpObservedAt"), <NodeTimestamp key="observed" value={observation.observed_at} />]]} />
          )}
          <div className="node-tool-list">
            {observation.adapters.map((adapter) => {
              const state = adapter.available ? "ready" : adapter.state === "ready" ? "unavailable" : adapter.state;
              return (
                <div className="node-tool" key={adapter.id}>
                  <div className="node-tool-heading">
                    <h5 className="record-line text-[13px] font-medium" title={adapter.id}>{adapter.id}</h5>
                    <span className="node-tool-version record-line" title={adapter.adapter_version}>
                      {adapter.adapter_version}
                    </span>
                    <span className="node-tool-availability">
                      <Status small appearance="icon" value={state} label={t(`nodes.acpState.${state}`)} />
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {t(adapter.preflight_verified ? "nodes.acpPreflightVerified" : "nodes.acpPreflightUnverified")}
                  </p>
                </div>
              );
            })}
          </div>
        </>
      )}
      {snapshot.data && !observation?.adapters.length && <p className="node-empty">{t("nodes.notReported")}</p>}
    </div>
  );
}

function Tags({ values }: { values: string[] }) {
  const { t } = useUI();
  return values.length ? (
    <div className="flex flex-wrap gap-2">
      {values.map((value) => (
        <span className="tag max-w-full break-all" key={value}>
          {value}
        </span>
      ))}
    </div>
  ) : (
    <p className="node-empty">{t("nodes.notReported")}</p>
  );
}

export function NodeTools({
  node,
  inventory,
  canManageAcp,
  onAcpChange,
}: {
  node: Node;
  inventory?: NodeInventory;
  canManageAcp: boolean;
  onAcpChange: (enabled: boolean) => void;
}) {
  const { t } = useUI();
  const diagnostics = node.diagnostics.tools || {};
  const reported = inventory?.tools || {};
  const tools = [
    ...new Set([...Object.keys(diagnostics), ...Object.keys(reported)]),
  ].sort();
  return (
    <div className="node-section-stack">
      <NodeAcp node={node} canManage={canManageAcp} onChange={onAcpChange} />
      <NodeSection title={t("nodes.capabilities")}>
        <Tags
          values={[
            ...new Set([
              ...node.capabilities,
              ...(inventory?.capabilities || []),
            ]),
          ]}
        />
      </NodeSection>
      <NodeSection title={t("nodes.tools")}>
        {tools.length ? (
          <div className="node-tool-list">
            {tools.map((name) => {
              const tool = { ...diagnostics[name], ...reported[name] };
              return (
                <div key={name} className="node-tool">
                  <div className="node-tool-heading">
                    <h4 className="record-line" title={name}>{name}</h4>
                    <span className="node-tool-version record-line" title={tool.version ?? undefined}>
                      {tool.version || t("nodes.unknown")}
                    </span>
                    <span className="node-tool-availability">
                      <Status small value={tool.available === true ? "ready" : tool.available === false ? "not_ready" : "unknown"} label={t(
                        tool.available === true
                          ? "nodes.toolAvailable"
                          : tool.available === false
                            ? "nodes.toolUnavailable"
                            : "nodes.unknown",
                      )} />
                    </span>
                  </div>
                  {tool.path && <NodeDisclosure title={t("nodes.toolPath")}>
                    <p className="node-tool-path">
                      {tool.path || t("nodes.unknown")}
                    </p>
                  </NodeDisclosure>}
                </div>
              );
            })}
          </div>
        ) : (
          <p className="node-empty">{t("nodes.notReported")}</p>
        )}
      </NodeSection>
      <NodeSection title={t("nodes.signingAuthorization")}>
        <Tags values={node.signing_profiles} />
      </NodeSection>
      <NodeSection title={t("nodes.configuredSigning")}>
        <Tags
          values={
            node.diagnostics.configured_signing_profiles ||
            inventory?.signing_profile_refs ||
            []
          }
        />
      </NodeSection>
      {!!Object.keys(inventory?.collectors || {}).length && (
        <NodeSection title={t("nodes.collectors")}>
          <NodeFacts entries={Object.entries(inventory!.collectors!)} />
        </NodeSection>
      )}
    </div>
  );
}
