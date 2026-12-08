/**
 * [INPUT]: 依赖节点在线状态与连接诊断、节点授权、Emissary 目标版本、终端路由与 OTA API。
 * [OUTPUT]: 展示连接、遥测和调度配置。通过弹窗修改设备配置及确认吊销。
 * [POS]: 设备详情的运维分区；保留授权校验、轮询与嵌套弹窗流程。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useRef, useState } from "react";
import { Settings2, Terminal } from "lucide-react";
import { ErrorBox, Status } from "@/components/common";
import { FiniteNodeOperations } from "@/components/finite-node-operations";
import { NodeTelemetryStatus } from "@/components/node-telemetry-status";
import { NodeOTA } from "@/components/emissary-ota";
import { NodeForm } from "@/components/forms";
import {
  NodeDataError,
  NodeDisclosure,
  NodeFacts,
  NodeRawData,
  NodeSection,
  NodeTimestamp,
} from "@/components/node-detail-parts";
import { useUI } from "@/components/providers";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/dialog";
import { mutation, useRemote } from "@/lib/api";
import { asError } from "@/lib/errors";
import { notify } from "@/lib/notify";
import type { EmissaryVersion, EmissaryUpdate, Node, Pool, User } from "@/lib/types";
import { bytes } from "@/lib/utils";
import { Link } from "@/lib/tenant";

export function NodeOperations({
  node,
  user,
  pools,
  reload,
}: {
  node: Node;
  user: User;
  pools: Pool[];
  reload: () => Promise<unknown>;
}) {
  const { t } = useUI();
  const [editing, setEditing] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error>();
  const content = useRef<HTMLDivElement>(null);
  const version = useRemote<EmissaryVersion>("/emissary-version", 30000);
  const updates = useRemote<EmissaryUpdate[]>("/emissary-updates", 3000);
  const connection = node.diagnostics.connection;
  const connectionState = node.revoked ? "revoked" : !node.online ? "offline"
    : connection?.state === "connecting" || connection?.state === "reconnecting" || connection?.state === "connected"
      ? connection.state : "online";
  const disconnectReason = connection?.last_disconnect_reason;
  const reasonKey = `nodes.connectionReasons.${disconnectReason}`;
  async function refresh() {
    await Promise.all([reload(), version.reload(), updates.reload()]);
  }
  async function revoke() {
    setBusy(true);
    setError(undefined);
    try {
      await mutation(
        `/nodes/${node.id}`,
        {
          draining: true,
          revoked: true,
          slots: node.slots,
          pool_id: node.pool_id,
          labels: node.labels,
          signing_profiles: node.signing_profiles,
        },
        "PATCH",
      );
      setRevoking(false);
      notify.success(t("common.operationSucceeded"));
      await refresh();
      content.current?.closest("[data-app-modal]")
        ?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')?.focus();
    } catch (cause) {
      setError(asError(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="node-section-stack node-operations" ref={content}>
      <NodeSection title={t("nodes.controlConnection")}>
        <div data-testid="node-connection-diagnostics">
          <NodeFacts entries={[
            [t("nodes.connectionState"), <Status small value={connectionState} />],
            [t("nodes.connectionLastAck"), <NodeTimestamp value={connection?.last_ack_at} />],
            [t("nodes.connectionRtt"), connection?.rtt_ms == null ? undefined : t("telemetryDelivery.milliseconds", { count: connection.rtt_ms })],
            [t("nodes.connectionReconnectCount"), connection?.reconnect_count],
            [t("nodes.connectionLastDisconnect"), disconnectReason && t.has(reasonKey) ? t(reasonKey) : disconnectReason],
          ]} />
        </div>
      </NodeSection>
      <NodeTelemetryStatus node={node} />
      <FiniteNodeOperations key={node.id} node={node} user={user} />
      {user.role === "admin" && <NodeSection title={t("terminal.title")}>
        <p className="mb-4 text-sm leading-6 text-muted-foreground">
          {!node.capabilities.includes("terminal-v1") ? t("terminal.disabled")
            : !node.online ? t("terminal.offline") : t("terminal.entryHint")}
        </p>
        {node.online && !node.revoked && !node.draining && !node.ota_draining && node.capabilities.includes("terminal-v1") ? (
          <Button variant="secondary" asChild><Link href={`/nodes/${encodeURIComponent(node.id)}/terminal`}>
            <Terminal size={15} />{t("terminal.open")}
          </Link></Button>
        ) : <Button variant="secondary" disabled><Terminal size={15} />{t("terminal.open")}</Button>}
      </NodeSection>}
      <NodeSection title={t("ota.title")}>
        <NodeDataError error={version.error || updates.error} retry={refresh} />
        <NodeOTA
          node={node}
          user={user}
          version={version.data}
          updates={updates.data || []}
          reload={refresh}
          actionsReady={
            !!version.data &&
            !!updates.data &&
            !version.error &&
            !updates.error
          }
        />
      </NodeSection>
      <NodeSection title={t("nodes.configure")}>
        <NodeFacts entries={[
          [t("nodes.pool"), node.pool_name || pools.find(pool => pool.id === node.pool_id)?.name || node.pool_id],
          [t("nodes.concurrency"), node.slots],
          [t("nodes.labels"), <code>{JSON.stringify(node.labels)}</code>],
          [t("projects.signing"), node.signing_profiles.join(", ") || "—"],
          [t("nodes.drainStatus"), t(node.draining ? "buildDetail.enabled" : "buildDetail.disabled")],
        ]} />
        {user.role === "admin" && (
          <Button className="mt-4" variant="secondary" aria-haspopup="dialog" onClick={() => setEditing(true)}>
            <Settings2 aria-hidden="true" size={15} />
            {t("common.settings")}
          </Button>
        )}
        <Modal open={editing && user.role === "admin"}
          onOpenChange={setEditing} dismissible={!savingConfig}
          title={t("nodes.configure")} description={t("nodes.configureHint")}>
          <NodeForm
            node={node}
            pools={pools}
            saving={savingConfig}
            setSaving={setSavingConfig}
            done={() => {
              setEditing(false);
              void refresh();
            }}
          />
        </Modal>
      </NodeSection>
      <NodeDisclosure title={t("nodes.runtime")}>
        <NodeFacts
          entries={[
            [
              t("ota.current"),
              node.emissary_current_version || node.diagnostics.emissary_version,
            ],
            [t("nodes.emissaryCommit"), node.diagnostics.emissary_commit],
            [t("nodes.protocol"), node.diagnostics.protocol_major],
            [
              t("nodes.processMemory"),
              node.diagnostics.metrics?.emissary_rss_bytes == null
                ? t("nodes.unknown")
                : bytes(node.diagnostics.metrics.emissary_rss_bytes),
            ],
            [
              t("nodes.logBuffer"),
              node.diagnostics.buffered_log_bytes == null
                ? t("nodes.unknown")
                : bytes(node.diagnostics.buffered_log_bytes),
            ],
          ]}
        />
        <NodeRawData value={node.diagnostics} label={t("nodes.fullDiagnostics")} />
        {node.emissary_ota_status && (
          <NodeRawData value={node.emissary_ota_status} label={t("nodes.fullOtaStatus")} />
        )}
      </NodeDisclosure>
      {user.role === "admin" && !node.revoked && (
        <div className="node-danger-zone">
          <div>
            <h3>{t("nodes.revokeTitle")}</h3>
            <p>{t("nodes.revokeDescription", { name: node.name })}</p>
          </div>
          <Button
            variant="destructive"
            size="sm"
            onClick={() => {
              setError(undefined);
              setRevoking(true);
            }}
          >
            {t("common.revoke")}
          </Button>
        </div>
      )}
      <Modal
        open={revoking}
        onOpenChange={(open) => {
          if (!busy) setRevoking(open);
        }}
        title={t("nodes.revokeTitle")}
        description={t("nodes.revokeDescription", { name: node.name })}
      >
        <ErrorBox message={error} />
        <div className="form-footer">
          <Button variant="secondary" disabled={busy} onClick={() => setRevoking(false)}>
            {t("nodes.keep")}
          </Button>
          <Button variant="destructive" disabled={busy} onClick={() => void revoke()}>
            {t("nodes.confirmRevoke")}
          </Button>
        </div>
      </Modal>
    </div>
  );
}
