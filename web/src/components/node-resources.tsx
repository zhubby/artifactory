/**
 * [INPUT]: 依赖节点身份、主机采样、硬件清单与共享状态图标。
 * [OUTPUT]: 提供资源指标、分钟趋势、接口流量比较、图形设备型号与采样诊断。
 * [POS]: 节点详情的资源分区；比例只使用当前采样，保留未知值和诊断。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import dynamic from "next/dynamic";
import { Activity, Cpu, HardDrive } from "lucide-react";
import { SkeletonBlock, Status } from "@/components/common";
import { NodeTrendSkeleton } from "@/components/workspace-skeletons";
import {
  NodeDisclosure,
  NodeFacts,
  NodeRawData,
  NodeSection,
  NodeTimestamp,
} from "@/components/node-detail-parts";
import { useUI } from "@/components/providers";
import type { Node, NodeTelemetry } from "@/lib/types";
import { bytes } from "@/lib/utils";

const NodeResourceTrends = dynamic(() => import("@/components/node-resource-trends"), {
  ssr: false,
  loading: () => <div className="node-detail-section">
    <div className="node-trend-header" aria-hidden="true">
      <div><SkeletonBlock className="h-4 w-24" /><SkeletonBlock className="mt-2 w-36" /></div>
      <SkeletonBlock className="h-11 w-32" />
    </div>
    <NodeTrendSkeleton />
  </div>,
});

export function NodeResources({
  node,
  telemetry,
  failed,
}: {
  node: Node;
  telemetry?: NodeTelemetry;
  failed: boolean;
}) {
  const { t, number } = useUI();
  const host = telemetry?.host;
  if (!host) return <div className="node-section-stack">
    <p className="node-empty">{t("nodes.noResourceSample")}</p>
    <NodeResourceTrends key={node.id} nodeId={node.id} />
  </div>;
  const sample = host.sample;
  const networks = sample.networks ?? [];
  const networkScale = networks.reduce(
    (maximum, network) => Math.max(maximum, network.received_bytes ?? 0, network.transmitted_bytes ?? 0),
    0,
  );
  const graphicsDevices = telemetry.inventory?.inventory.accelerators;
  const formatBytes = (value?: number | null) =>
    value == null ? t("nodes.unknown") : bytes(value);
  const numeric = (value?: number | null) =>
    value == null ? t("nodes.unknown") : number(value);
  const percent = (value?: number | null) =>
    value == null
      ? t("nodes.unknown")
      : `${number(Math.round(value * 10) / 10)}%`;
  const recent = (value?: string | null) => {
    const age = value ? Date.now() - Date.parse(value) : NaN;
    return Number.isFinite(age) && age < 90000 && age >= -30000;
  };
  const fresh =
    !failed &&
    node.online &&
    host.fresh === true &&
    recent(host.sampled_at) &&
    recent(host.received_at);
  const metrics = [
    {
      label: `CPU ${t("nodes.cpuUsage")}`,
      value: percent(sample.cpu_percent),
      icon: Cpu,
      ratio: sample.cpu_percent,
    },
    {
      label: t("nodes.availableMemory"),
      value: formatBytes(sample.available_memory_bytes),
      icon: Activity,
      ratio: sample.available_memory_bytes != null && sample.memory_total_bytes != null && sample.memory_total_bytes > 0
        ? sample.available_memory_bytes / sample.memory_total_bytes * 100 : undefined,
    },
    {
      label: t("nodes.disk"),
      value: formatBytes(sample.build_disk_available_bytes),
      icon: HardDrive,
      ratio: undefined,
    },
  ];
  return (
    <div className="node-section-stack">
      <div
        className="node-resource-freshness"
        role="status"
      >
        <Status small value={fresh ? "ready" : "expired"} label={t(fresh ? "nodes.freshSample" : "nodes.staleSample")} />
        <span>
          {t("nodes.sampledAt")} <NodeTimestamp value={host.sampled_at} />
        </span>
      </div>
      <div className="node-resource-grid">
        {metrics.map(({ label, value, ratio, icon: Icon }) => (
          <div className="node-resource-metric" key={label}>
            <span>
              <Icon size={15} aria-hidden="true" />
              {label}
            </span>
            <strong>{value}</strong>
            {ratio != null && <div className="node-resource-meter" aria-hidden="true"><span style={{ width: `${Math.min(100, Math.max(0, ratio))}%` }} /></div>}
          </div>
        ))}
      </div>
      <NodeResourceTrends key={node.id} nodeId={node.id} />
      <NodeSection title={t("nodes.memoryAndLoad")}>
        <div className="node-resource-facts">
          <NodeFacts
            entries={[
              [t("nodes.memoryUsed"), formatBytes(sample.memory_used_bytes)],
              [t("nodes.memoryTotal"), formatBytes(sample.memory_total_bytes)],
              [t("nodes.swapUsed"), formatBytes(sample.swap_used_bytes)],
              [t("nodes.swapTotal"), formatBytes(sample.swap_total_bytes)],
              [t("nodes.loadOne"), numeric(sample.load_one)],
              [t("nodes.activeAttempts"), numeric(sample.active_attempts)],
            ]}
          />
        </div>
      </NodeSection>
      <NodeSection title={t("nodes.disks")}>
        {sample.disks?.length ? (
          <div className="node-detail-table record-table" tabIndex={0} role="region" aria-label={t("nodes.disks")}>
            <table>
              <thead>
                <tr>
                  {[
                    t("nodes.device"),
                    t("nodes.mount"),
                    t("nodes.total"),
                    t("nodes.available"),
                    t("nodes.readBytes"),
                    t("nodes.writtenBytes"),
                  ].map((label) => (
                    <th key={label}>{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {sample.disks.map((disk, index) => (
                  <tr key={`${disk.device}:${disk.mount}:${index}`}>
                    <td title={disk.device}>{disk.device}</td>
                    <td title={disk.mount}>{disk.mount}</td>
                    <td>{formatBytes(disk.total_bytes)}</td>
                    <td>{formatBytes(disk.available_bytes)}</td>
                    <td>{formatBytes(disk.read_bytes)}</td>
                    <td>{formatBytes(disk.written_bytes)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="node-empty">{t("nodes.notReported")}</p>
        )}
      </NodeSection>
      <NodeSection title={t("nodes.networks")}>
        {networks.length ? (
          <>
            <p className="node-section-note mb-3">{t("nodes.cumulativeCounters")}</p>
            <ul className="node-network-chart" aria-label={t("nodes.networks")} role="list">
              {networks.map((network) => (
                <li key={network.interface}>
                  <h4>{network.interface}</h4>
                  <dl className="node-network-series">
                    {([
                      ["received", t("nodes.receivedBytes"), network.received_bytes],
                      ["sent", t("nodes.transmittedBytes"), network.transmitted_bytes],
                    ] as const).map(([direction, label, value]) => (
                      <div key={direction}>
                        <dt>{label}</dt>
                        <dd>{formatBytes(value)}</dd>
                        {value != null && (
                          <dd className="node-network-track" aria-hidden="true">
                            <span data-direction={direction} style={{ width: `${networkScale ? value / networkScale * 100 : 0}%` }} />
                          </dd>
                        )}
                      </div>
                    ))}
                  </dl>
                  <dl className="node-network-errors">
                    <div><dt>{t("nodes.receiveErrors")}</dt><dd>{numeric(network.receive_errors)}</dd></div>
                    <div><dt>{t("nodes.transmitErrors")}</dt><dd>{numeric(network.transmit_errors)}</dd></div>
                  </dl>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="node-empty">{t("nodes.notReported")}</p>
        )}
      </NodeSection>
      <NodeSection title={t("nodes.accelerators")}>
        {sample.accelerators?.length ? (
          <div className="node-detail-table record-table" tabIndex={0} role="region" aria-label={t("nodes.accelerators")}>
            <table>
              <thead>
                <tr>
                  {[
                    t("nodes.model"),
                    t("nodes.gpuUsage"),
                    t("nodes.vramUsed"),
                  ].map((label) => (
                    <th key={label}>{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {sample.accelerators.map((accelerator) => {
                  const model = graphicsDevices
                    ?.find(device => device.id === accelerator.id)?.model?.trim();
                  const notReported = t("nodes.notReported");
                  return (
                    <tr key={accelerator.id}>
                      <td>
                        <span className="record-line" title={model}>{model && model !== "unknown" ? model : t("nodes.unknown")}</span>
                        <span className="record-line text-xs text-muted-foreground" title={accelerator.id}>
                          {t("nodes.deviceId")} · {accelerator.id}
                        </span>
                      </td>
                      <td>
                        {accelerator.utilization_percent == null ? notReported : percent(accelerator.utilization_percent)}
                      </td>
                      <td>
                        {accelerator.memory_used_bytes == null ? notReported : formatBytes(accelerator.memory_used_bytes)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="node-empty">{t("nodes.notReported")}</p>
        )}
      </NodeSection>
      <NodeDisclosure title={t("nodes.sampleDiagnostics")}>
        <NodeFacts
          entries={[
            [t("nodes.sessionId"), host.session_id],
            [
              t("nodes.receivedAt"),
              <NodeTimestamp key="received" value={host.received_at} />,
            ],
            [t("nodes.droppedBatches"), numeric(host.dropped_batches)],
          ]}
        />
      </NodeDisclosure>
      <NodeRawData value={host} />
    </div>
  );
}
