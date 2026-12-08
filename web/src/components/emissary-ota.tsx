/**
 * [INPUT]: 依赖 Emissary API、系统安装配置、设备详情及共享状态。
 * [OUTPUT]: 提供节点手动升级、真实进度、版本目录和节点池策略。
 * [POS]: 在弹窗导入版本和修改策略。轮询保留草稿。节点确认后发起升级。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useRef, useState, type ReactNode } from "react";
import { Pencil, Plus } from "lucide-react";
import { EmissaryUpdateProgress } from "@/components/emissary-update-progress";
import { NodeInstallationSettings } from "@/components/node-installation-settings";
import { useUI } from "@/components/providers";
import { Empty, ErrorBox, Field, SectionTitle, Loading, SkeletonBlock, Status, TableSkeleton } from "@/components/common";
import { SubmitForm } from "@/components/forms";
import { NodeFacts } from "@/components/node-detail-parts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/dialog";
import { Tabs } from "@/components/ui/tabs";
import { mutation, useRemote } from "@/lib/api";
import { asError } from "@/lib/errors";
import { compareEmissaryVersion } from "@/lib/emissary-version";
import { notify } from "@/lib/notify";
import type { EmissaryRelease, EmissaryUpdate, EmissaryVersion, Node, Pool, User } from "@/lib/types";

const retryable = (u: EmissaryUpdate, version?: EmissaryVersion) => version?.release_status === "ready" && u.release_id === version.release_id && ["failed", "rolled_back", "canceled"].includes(u.status);
const cancelable = (u: EmissaryUpdate) => !u.finished_at && ["queued", "offered", "downloading", "draining"].includes(u.status);

function UpdateActions({ update, version, reload, allowRetry = true }: { update: EmissaryUpdate; version?: EmissaryVersion; reload: () => Promise<unknown>; allowRetry?: boolean }) {
  const { t } = useUI();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error>();
  async function act(action: string) {
    setBusy(true); setError(undefined);
    try { await mutation(`/emissary-updates/${update.id}/${action}`, {}); notify.success(t("common.operationSucceeded")); await reload(); }
    catch (e) { setError(asError(e)); } finally { setBusy(false); }
  }
  return <div className="space-y-2"><div className="flex gap-2">
    {allowRetry && retryable(update, version) && <Button size="sm" variant="secondary" disabled={busy} onClick={() => void act("retry")}>{t("ota.retry")}</Button>}
    {cancelable(update) && <Button size="sm" variant="secondary" disabled={busy || update.cancel_requested} onClick={() => void act("cancel")}>{t(update.cancel_requested ? "ota.cancelRequested" : "ota.cancel")}</Button>}
  </div><ErrorBox message={error} /></div>;
}

function ReleaseStatus({ version }: { version: EmissaryVersion }) {
  const { t } = useUI();
  return <span data-testid="emissary-release-status">
    <Status appearance="text" value={version.release_status} label={t(`ota.releaseStatus.${version.release_status}`, { version: version.product_version })} />
  </span>;
}

function RequestUpdate({ node, version, allowed, reload }: { node: Node; version: EmissaryVersion; allowed: boolean; reload: () => Promise<unknown> }) {
  const { t } = useUI();
  const [target, setTarget] = useState<{ product: string; release: string | null }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error>();
  const submitting = useRef(false);
  const unchanged = target?.product === version.product_version && target?.release === version.release_id;
  async function submit() {
    if (!allowed || !unchanged || submitting.current) return;
    submitting.current = true; setBusy(true); setError(undefined);
    try {
      await mutation(`/nodes/${node.id}/emissary-update`, { product_version: target.product, release_id: target.release });
      setTarget(undefined); notify.success(t("ota.requested")); await reload();
    } catch (cause) { setError(asError(cause)); }
    finally { submitting.current = false; setBusy(false); }
  }
  return <>
    <Button variant="secondary" disabled={!allowed || busy} onClick={() => {
      setError(undefined); setTarget({ product: version.product_version, release: version.release_id });
    }}>{t("ota.upgradeTo", { version: version.product_version })}</Button>
    <Modal open={!!target} onOpenChange={open => { if (!open && !submitting.current) setTarget(undefined); }} dismissible={!busy}
      title={t("ota.confirmTitle")} description={t("ota.confirmDescription", { name: node.name, version: target?.product || "" })}>
      <p className="text-sm leading-6 text-muted-foreground">{t("ota.confirmRecovery")}</p>
      {(!allowed || !unchanged) && <p role="status" className="mt-3 text-sm text-warning">{t("ota.conditionsChanged")}</p>}
      <ErrorBox message={error} />
      <div className="form-footer"><Button variant="secondary" disabled={busy} onClick={() => setTarget(undefined)}>{t("common.cancel")}</Button>
        <Button disabled={busy || !allowed || !unchanged} onClick={() => void submit()}>{t(busy ? "common.processing" : "ota.confirmUpgrade")}</Button></div>
    </Modal>
  </>;
}

export function NodeOTA({ node, user, version, updates, reload, actionsReady = true }: { node: Node; user: User; version?: EmissaryVersion; updates: EmissaryUpdate[]; reload: () => Promise<unknown>; actionsReady?: boolean }) {
  const { t } = useUI();
  const history = updates.filter(u => u.node_id === node.id);
  const latest = history[0];
  const active = history.find(u => !u.finished_at);
  const supported = node.capabilities.includes("emissary-ota-v1");
  const current = node.emissary_current_version || node.diagnostics.emissary_version || "";
  const comparison = version ? compareEmissaryVersion(current, version.product_version) : undefined;
  const meetsTarget = comparison !== undefined && comparison >= 0;
  const certificateValid = Date.parse(node.certificate_expires_at) > Date.now();
  const [phase, phaseLabel] = active ? [active.status, `ota.stages.${active.status}`]
    : !supported ? ["needs_input", "ota.bootstrap"]
    : meetsTarget ? (comparison === 0 ? ["succeeded", "ota.aligned"] : ["above_target", "ota.aboveTarget"])
    : node.revoked ? ["revoked", "ota.revoked"]
    : !node.online ? ["offline", "ota.offline"]
    : !certificateValid ? ["expired", "ota.certificateExpired"]
    : node.emissary_pool_paused ? ["paused", "ota.paused"]
    : version?.release_status === "ready" ? ["awaiting_update", "ota.awaitingUpdate"]
    : ["waiting_release", "ota.waitingRelease"];
  const canRequest = actionsReady && user.role === "admin" && supported && node.online && !node.revoked && certificateValid && !meetsTarget && !active && version?.release_status === "ready" && !!version.release_id && !node.emissary_pool_paused;
  return <div className="space-y-4 text-xs" data-testid="node-ota">
    <NodeFacts entries={[
      [t("ota.current"), <span className="font-mono" key="current">{current || "—"}</span>],
      [t("ota.productVersion"), <span className="font-mono" key="target">{version?.product_version || "—"}</span>],
      ...(active ? [[t("ota.activeVersion"), <span className="font-mono" key="active">{active.version}</span>] as [string, ReactNode]] : []),
      [t("ota.launcher"), <span className="font-mono" key="launcher">{node.emissary_launcher_version || "—"}</span>],
      [t("ota.phase"), version || !supported || active ? <Status small value={phase} label={t(phaseLabel)} /> : "—"],
    ]} />
    <EmissaryUpdateProgress node={node} />
    {version && <><p className="text-xs leading-5 text-muted-foreground">{t("ota.followsProduct")}</p><ReleaseStatus version={version} /></>}
    {!supported && <p className="text-xs leading-5 text-muted-foreground">{t("ota.bootstrapHint")}</p>}
    {node.ota_draining && <p className="notice">{t(active?.status === "activating" ? "ota.activatingHint" : "ota.drainHint")}</p>}
    {node.emissary_pool_paused && <p className="text-warning">{t("ota.poolPaused")}</p>}
    {latest?.error && <p className="break-words text-destructive" role="status">{latest.error}</p>}
    {latest?.status === "rolled_back" && <p>{t("ota.restored", { version: node.emissary_current_version || "—" })}</p>}
    {user.role === "admin" && actionsReady && <div className="flex flex-wrap items-start gap-2">
      {version && supported && !meetsTarget && !active && !node.revoked && <RequestUpdate node={node} version={version} allowed={canRequest} reload={reload} />}
      {latest && !node.revoked && <UpdateActions update={latest} version={version} reload={reload} allowRetry={!meetsTarget} />}
    </div>}
  </div>;
}

export function EmissarySettings({ user, readOnly }: { user: User; readOnly: boolean }) {
  const { t, date } = useUI();
  const [tab, setTab] = useState("installation");
  const [action, setAction] = useState<"import" | Pool>();
  const [saving, setSaving] = useState(false);
  const version = useRemote<EmissaryVersion>("/emissary-version", 30000);
  const releases = useRemote<EmissaryRelease[]>("/emissary-releases");
  const pools = useRemote<Pool[]>("/pools");
  const updates = useRemote<EmissaryUpdate[]>("/emissary-updates", 3000);
  const admin = user.role === "admin" && !readOnly;
  async function reload() { await Promise.all([version.reload(), releases.reload(), pools.reload(), updates.reload()]); }
  return <div className="settings-emissary" data-testid="emissary-settings">
    <ErrorBox message={version.error || releases.error || pools.error || updates.error} />
    {((!version.data && version.error) || (!releases.data && releases.error) || (!pools.data && pools.error) || (!updates.data && updates.error)) && <Button variant="secondary" onClick={() => void reload()}>{t("common.retry")}</Button>}
    <Tabs value={tab} onChange={setTab} label={t("ota.settingsTitle")} items={[
      { value: "installation", label: t("installation.settingsTitle") },
      { value: "versions", label: t("ota.versions") },
      { value: "pools", label: t("ota.pools") },
      { value: "history", label: t("ota.history") },
    ]}>
      {selected => <>
        <div data-installation-panel="" hidden={selected !== "installation"}>
          <NodeInstallationSettings readOnly={readOnly} />
        </div>
        <div hidden={selected !== "versions"} className="space-y-6">
          <section className="panel"><SectionTitle title={t("ota.productVersion")} detail={t("ota.followsProduct")} />
            <div className="space-y-3 p-5 md:p-6">{!version.data ? !version.error && <Loading>
              <SkeletonBlock className="mb-3 h-4 w-16" /><SkeletonBlock className="h-5 w-28" />
            </Loading> : <><p className="font-mono text-sm" data-testid="product-version">{version.data.product_version}</p><ReleaseStatus version={version.data} /></>}</div>
          </section>
          <section className="panel"><SectionTitle title={t("ota.releases")} detail={t("ota.importHint")}>
            {admin && <Button size="sm" aria-haspopup="dialog" onClick={() => setAction("import")}><Plus aria-hidden="true" />{t("ota.import")}</Button>}
          </SectionTitle>
            <div className="space-y-4 p-5 md:p-6">
              {!releases.data ? !releases.error && <Loading><div className="flex flex-wrap gap-2">
                {[0, 1, 2].map(tag => <SkeletonBlock className="h-6 w-16" key={tag} />)}
              </div></Loading> : <div className="flex flex-wrap gap-2">{releases.data.map(r => <span className="tag" key={r.id}>{r.version}</span>)}{!releases.data.length && <p className="text-xs text-muted-foreground">{t("ota.noReleases")}</p>}</div>}
            </div>
          </section>
        </div>
        <div hidden={selected !== "pools"}>
          <section className="panel"><SectionTitle title={t("ota.pools")} detail={t("ota.poolHint")} />
            {!pools.data || !version.data ? !(pools.error || version.error) && <Loading variant="form" /> : <div className="grid gap-6 p-5 md:grid-cols-2 md:p-6">{pools.data.map(pool => <div className="space-y-3 rounded-lg border border-border p-4" key={pool.id}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="min-w-0 break-words text-sm font-medium">{pool.name}</h3>
                {admin && <Button size="sm" variant="secondary" aria-haspopup="dialog" onClick={() => setAction(pool)}>
                  <Pencil aria-hidden="true" />{t("ota.editPoolPolicy")}
                </Button>}
              </div>
              <NodeFacts entries={[
                [t("ota.productVersion"), <span key="target" className="font-mono">{version.data?.product_version}</span>],
                [t("ota.concurrency"), pool.emissary_update_concurrency || 1],
                [t("common.status"), <Status key="status" small value={pool.emissary_updates_paused ? "paused" : "idle"} label={t(pool.emissary_updates_paused ? "ota.paused" : "ota.stages.idle")} />],
              ]} />
            </div>)}</div>}
          </section>
        </div>
        <div hidden={selected !== "history"}>
          <section className="panel"><SectionTitle title={t("ota.history")} />
            {!updates.data && updates.error ? null : updates.data?.length === 0 ? <Empty title={t("ota.noUpdates")} detail={t("ota.noUpdatesHint")} /> : <div className="table-scroll record-table ota-history-table" role="region" tabIndex={0} aria-label={t("ota.history")}><table><thead><tr>{[t("common.name"),t("ota.target"),t("ota.phase"),t("common.time"),t("ota.reason"),""].map((s,i)=><th key={i}>{s}</th>)}</tr></thead>
            {updates.data ? <tbody>
              {updates.data.map(u => <tr key={u.id}><td title={u.node_name}>{u.node_name}</td><td className="font-mono" title={`${u.previous_version} → ${u.version}`}>{u.previous_version} → {u.version}</td><td><Status small value={u.status} label={t(`ota.stages.${u.status}`)} /></td><td className="text-xs">{date(u.updated_at)}</td><td className="text-xs" title={u.error || undefined}>{u.error || "—"}</td><td>{admin && <UpdateActions update={u} version={version.data} reload={reload} />}</td></tr>)}
            </tbody> : <TableSkeleton columns={["text", "text", "icon", "text", "text", "icon"]} />}</table></div>}
          </section>
        </div>
      </>}
    </Tabs>
    {admin && action && <Modal open dismissible={!saving} onOpenChange={open => { if (!open) setAction(undefined); }}
      title={t(action === "import" ? "ota.import" : "ota.editPoolPolicy")}
      description={action === "import" ? t("ota.importHint") : action.name}
    >
      <SubmitForm modalCancel disabled={saving} label={action === "import" ? t("ota.import") : undefined}
        onSubmit={async (form, markSaved) => {
          setSaving(true);
          try {
            if (action === "import") {
              await mutation("/emissary-releases", { tag: form.get("tag") });
            } else {
              await mutation(`/pools/${action.id}/emissary-update`, {
                release_id: null,
                concurrency: Number(form.get("concurrency")),
                paused: form.has("paused"),
              }, "PATCH");
            }
            markSaved();
            setAction(undefined);
            await reload();
          } finally {
            setSaving(false);
          }
        }}
      >
        {action === "import" ? (
          <Field label={t("ota.tag")}>
            <Input name="tag" required maxLength={100} placeholder={version.data ? `emissary-v${version.data.product_version}` : "emissary-v0.2.0"} />
          </Field>
        ) : <>
          <Field label={t("ota.concurrency")}>
            <Input name="concurrency" type="number" required min={1} max={32} defaultValue={action.emissary_update_concurrency || 1} />
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="paused" defaultChecked={action.emissary_updates_paused} />
            {t("ota.pause")}
          </label>
        </>}
      </SubmitForm>
    </Modal>}
  </div>;
}
