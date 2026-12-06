/**
 * [INPUT]: 依赖节点诊断、库存工具快照、授权 ACP 观测和共享状态图标。
 * [OUTPUT]: 展示节点能力、ACP 适配器的就绪状态和预检能力、工具列表及签名授权。
 * [POS]: 节点详情的环境分区；库存字段覆盖同名诊断字段。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import {
  NodeDisclosure,
  NodeDataError,
  NodeFacts,
  NodeSection,
  NodeTimestamp,
} from "@/components/node-detail-parts";
import { Loading, Status } from "@/components/common";
import { useUI } from "@/components/providers";
import { useRemote } from "@/lib/api";
import type { Node, NodeInventory, NodeMetadataSnapshot } from "@/lib/types";

function AcpAdapters({ id }: { id: string }) {
  const { t } = useUI();
  const snapshot = useRemote<NodeMetadataSnapshot>(`/nodes/${id}/metadata`, 10000);
  const observation = snapshot.data?.acp;
  return (
    <NodeSection title={t("nodes.acpAdapters")}>
      <NodeDataError error={snapshot.error} retry={snapshot.reload} />
      {!snapshot.data && !snapshot.error && <Loading variant="detail" />}
      {observation && (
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
                    <h4 className="record-line" title={adapter.id}>{adapter.id}</h4>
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
      {snapshot.data && !observation && <p className="node-empty">{t("nodes.notReported")}</p>}
    </NodeSection>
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
}: {
  node: Node;
  inventory?: NodeInventory;
}) {
  const { t } = useUI();
  const diagnostics = node.diagnostics.tools || {};
  const reported = inventory?.tools || {};
  const tools = [
    ...new Set([...Object.keys(diagnostics), ...Object.keys(reported)]),
  ].sort();
  return (
    <div className="node-section-stack">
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
      {node.capabilities.includes("acp-diagnostics-v1") && <AcpAdapters id={node.id} />}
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
