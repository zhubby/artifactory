/**
 * [INPUT]: 依赖节点诊断、库存工具快照、ACP 分区和共享状态组件。
 * [OUTPUT]: 组合智能委派分区、工具能力、紧凑工具表格及签名授权。
 * [POS]: 节点详情的环境分区；库存字段覆盖同名诊断字段。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { Fragment, useId, useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import {
  NodeFacts,
  NodeSection,
} from "@/components/node-detail-parts";
import { Status } from "@/components/common";
import { useUI } from "@/components/providers";
import type { Node, NodeInventory } from "@/lib/types";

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
  acp,
}: {
  node: Node;
  inventory?: NodeInventory;
  acp: ReactNode;
}) {
  const { t } = useUI();
  const tableId = useId();
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const diagnostics = node.diagnostics.tools || {};
  const reported = inventory?.tools || {};
  const tools = [
    ...new Set([...Object.keys(diagnostics), ...Object.keys(reported)]),
  ].sort();
  return (
    <div className="node-section-stack">
      {acp}
      <NodeSection title={t("nodes.capabilities")}>
        <Tags
          values={[
            ...new Set([
              ...node.capabilities,
              ...(inventory?.capabilities || []),
            ]),
          ].filter(value => !value.startsWith("acp-"))}
        />
      </NodeSection>
      <NodeSection title={t("nodes.tools")}>
        {tools.length ? (
          <div className="node-detail-table record-table node-tool-table">
            <table aria-label={t("nodes.tools")}>
              <thead>
                <tr>
                  <th scope="col">{t("common.name")}</th>
                  <th scope="col">{t("nodes.toolVersion")}</th>
                  <th scope="col">{t("common.status")}</th>
                </tr>
              </thead>
              <tbody>
                {tools.map((name, index) => {
                  const tool = { ...diagnostics[name], ...reported[name] };
                  const detailId = `${tableId}-${index}`;
                  const hasDetails = Boolean(tool.path || tool.version);
                  const open = expanded[name] === true;
                  return (
                    <Fragment key={name}>
                      <tr className="node-tool-row">
                        <td>
                          {hasDetails ? (
                            <button type="button" className="node-tool-toggle" title={name}
                              aria-expanded={open} aria-controls={detailId}
                              onClick={() => setExpanded(previous => ({ ...previous, [name]: previous[name] !== true }))}>
                              <ChevronRight size={14} aria-hidden="true" />
                              <span className="record-line">{name}</span>
                            </button>
                          ) : <span className="record-line" title={name}>{name}</span>}
                        </td>
                        <td>
                          <span className="record-line text-muted-foreground" title={tool.version || undefined}>
                            {tool.version || t("nodes.unknown")}
                          </span>
                        </td>
                        <td>
                          <Status small value={tool.available === true ? "ready" : tool.available === false ? "not_ready" : "unknown"} label={t(
                            tool.available === true
                              ? "nodes.toolAvailable"
                              : tool.available === false
                                ? "nodes.toolUnavailable"
                                : "nodes.unknown",
                          )} />
                        </td>
                      </tr>
                      {hasDetails && <tr className="record-detail" hidden={!open} id={detailId}>
                        <td colSpan={3}>
                          <NodeFacts optional entries={[
                            [t("nodes.toolVersion"), tool.version],
                            [t("nodes.toolPath"), tool.path],
                          ]} />
                        </td>
                      </tr>}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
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
