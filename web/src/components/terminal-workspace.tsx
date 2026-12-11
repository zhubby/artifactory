/**
 * [INPUT]: 依赖工作空间权限、设备终端 API、会话传输、终端渲染器和聚光外框。
 * [OUTPUT]: 提供视口内终端、详情入口一次性直连、显式重开、结束与粘贴确认。
 * [POS]: 独立于设备列表和详情挂载；离开页面即结束会话。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Copy, LogOut, ScanLine, Square, Terminal } from "lucide-react";
import { ErrorBox, Loading, SkeletonBlock, Status } from "@/components/common";
import { useUI } from "@/components/providers";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { Modal } from "@/components/ui/dialog";
import { TerminalSpotlight } from "@/components/terminal-spotlight";
import { TerminalView, type TerminalViewHandle } from "@/components/terminal-view";
import { api, useRemote } from "@/lib/api";
import { asError } from "@/lib/errors";
import { createIdempotencyKey } from "@/lib/idempotency";
import { notify } from "@/lib/notify";
import { TerminalConnection, TerminalConnectionError } from "@/lib/terminal";
import { Link } from "@/lib/workspace";
import type { Node, User } from "@/lib/types";
import type { TerminalCapabilities, TerminalSession, TerminalStatus } from "@/lib/terminal-types";

const MAX_PASTE_BYTES = 64 * 1024;

export function TerminalWorkspace({ nodeId, user, readOnly }: { nodeId: string; user: User; readOnly: boolean }) {
  const { t } = useUI();
  const permitted = user.role === "admin" && !readOnly;
  const nodes = useRemote<Node[]>(permitted ? `/nodes?limit=100&offset=0&q=${encodeURIComponent(nodeId)}` : null, false);
  const capabilities = useRemote<TerminalCapabilities>(permitted ? `/nodes/${encodeURIComponent(nodeId)}/terminal-capabilities` : null, 5000);
  const node = nodes.data?.find(value => value.id === nodeId);
  const view = useRef<TerminalViewHandle>(null);
  const release = useRef<HTMLButtonElement>(null);
  const connection = useRef<TerminalConnection | undefined>(undefined);
  const mounted = useRef(true);
  const creating = useRef<AbortController | undefined>(undefined);
  const renderer = useRef("");
  const idempotency = useRef("");
  const autoConnect = useRef(false);
  const autoConnectConsumed = useRef(false);
  const [ready, setReady] = useState(false);
  const [profile, setProfile] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<TerminalStatus>({ phase: "idle" });
  const [error, setError] = useState<Error>();
  const [paste, setPaste] = useState<string>();
  const active = ["connecting", "running", "reconnecting"].includes(status.phase);
  const enabled = permitted && capabilities.data?.enabled && capabilities.data.online && !node?.revoked && !node?.draining && !node?.ota_draining;
  const profiles = capabilities.data?.profiles || [];
  const selectedProfile = profiles.find(value => value.id === profile)?.id
    || ["default", "bash", "sh"].find(id => profiles.some(value => value.id === id))
    || profiles[0]?.id || "";

  useEffect(() => {
    if (window.location.hash === "#connect") {
      autoConnect.current = true;
      // 入口仅用于本次打开，刷新保留手动创建语义。
      window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    }
  }, []);

  function report(cause: Error) {
    if (!mounted.current) return;
    if (cause instanceof TerminalConnectionError) {
      notify.error(t(`terminal.error_${cause.code}`));
      setStatus({ phase: "error", reason: t(`terminal.error_${cause.code}`) });
    } else setError(cause);
  }

  useEffect(() => {
    mounted.current = true;
    const logout = () => { view.current?.clear(); setPaste(undefined); setStatus({ phase: "closed" }); };
    window.addEventListener("artifactory:session-ended", logout);
    return () => {
      mounted.current = false;
      creating.current?.abort();
      connection.current?.close();
      view.current?.clear();
      window.removeEventListener("artifactory:session-ended", logout);
    };
  }, [nodeId]);

  useEffect(() => {
    if (!permitted || (capabilities.data && (!capabilities.data.enabled || !capabilities.data.online))) {
      creating.current?.abort();
      connection.current?.close();
      view.current?.clear();
      setPaste(undefined);
      if (!permitted) setReady(false);
    }
  }, [permitted, capabilities.data]);

  const onReady = useCallback(() => setReady(true), []);
  const input = useCallback((bytes: Uint8Array) => connection.current?.input(bytes), []);
  const resize = useCallback((columns: number, rows: number) => connection.current?.resize(columns, rows), []);

  async function open() {
    if (!enabled || !ready || active || busy || creating.current || !selectedProfile) return;
    setError(undefined);
    setBusy(true);
    if (!idempotency.current) {
      renderer.current = createIdempotencyKey();
      idempotency.current = createIdempotencyKey();
    }
    const controller = new AbortController();
    creating.current = controller;
    try {
      const size = view.current!.size();
      const session = await api<TerminalSession>(`/nodes/${encodeURIComponent(nodeId)}/terminal-sessions`, {
        method: "POST", signal: controller.signal,
        body: JSON.stringify({ idempotency_key: idempotency.current, renderer_id: renderer.current, profile: selectedProfile, ...size, term: "xterm-256color" }),
      });
      if (!mounted.current || controller.signal.aborted) return;
      view.current?.clear();
      setStatus({ phase: "connecting" });
      const client = new TerminalConnection(session.id, renderer.current, {
        status: next => {
          if (!mounted.current) return;
          setStatus(previous => ({ ...previous, ...next }));
          if (next.phase === "running") {
            const currentSize = view.current?.size();
            if (currentSize) connection.current?.resize(currentSize.columns, currentSize.rows);
          }
        },
        output: bytes => view.current?.write(bytes) || Promise.resolve(),
        clear: () => view.current?.clear(),
        failure: report,
      });
      connection.current?.close();
      connection.current = client;
      idempotency.current = "";
      client.start();
      view.current?.focus();
    } catch (cause) {
      if (mounted.current && !controller.signal.aborted) report(asError(cause));
    } finally {
      if (creating.current === controller) creating.current = undefined;
      if (mounted.current) setBusy(false);
    }
  }

  useEffect(() => {
    if (!autoConnect.current || autoConnectConsumed.current || !ready || !capabilities.data) return;
    autoConnectConsumed.current = true;
    if (enabled && selectedProfile) void open();
  });

  function receivePaste(value: string) {
    if (status.phase !== "running") return;
    if (new TextEncoder().encode(value).length > MAX_PASTE_BYTES) {
      notify.error(t("terminal.pasteTooLarge"));
      return;
    }
    if (/[\r\n]/.test(value)) setPaste(value);
    else view.current?.paste(value);
  }

  async function copy() {
    const selection = view.current?.selection();
    if (!selection) { notify.info(t("terminal.selectToCopy")); return; }
    try { await navigator.clipboard.writeText(selection); notify.success(t("terminal.copied")); }
    catch { notify.error(t("terminal.copyFailed")); }
  }

  const unavailable = !permitted ? t("terminal.permissionRequired")
    : !capabilities.data ? undefined
    : !capabilities.data.online ? t("terminal.offline")
    : !capabilities.data.enabled ? t("terminal.disabled")
    : !capabilities.data.profiles.length ? t("terminal.noProfiles")
    : node?.revoked || node?.draining || node?.ota_draining ? t("terminal.unavailable") : undefined;

  const device = node ? `${node.name} · ${node.os}/${node.arch}` : nodeId;
  const canOpen = enabled && ready && !!selectedProfile && !active && !busy;
  const statusHint = status.reason || t("terminal.focusHint");

  return <section className="terminal-workspace" data-testid="terminal-workspace">
    <div className="terminal-heading">
      <Button variant="ghost" size="icon" asChild>
        <Link href="/nodes" aria-label={t("terminal.back")} title={t("terminal.back")}><ArrowLeft size={15} /></Link>
      </Button>
      <div className="min-w-0">
        <h1>{t("terminal.title")}</h1>
        <p title={device}>{device}</p>
      </div>
    </div>
    <ErrorBox message={error || capabilities.error || nodes.error} />
    {!permitted ? <p className="terminal-unavailable" role="status">{unavailable}</p> : !capabilities.data ? (
      capabilities.error ? <Button className="self-start" variant="secondary" onClick={() => void capabilities.reload()}>{t("common.retry")}</Button> : <TerminalSkeleton />
    ) : <>
      {unavailable && <p className="terminal-unavailable" role="status">{unavailable}</p>}
      <TerminalSpotlight>
        <div className="terminal-toolbar">
          <div className="terminal-target">
            <div role="status" data-testid="terminal-state">
              <Status small value={busy ? "connecting" : status.phase === "running" ? "connected" : status.phase} label={t(busy ? "terminal.creating" : `terminal.state_${status.phase}`)} />
            </div>
            <span title={status.account || capabilities.data.account}>{status.account || capabilities.data.account || t("nodes.unknown")}</span>
            {status.cwd && <span title={status.cwd}>{status.cwd}</span>}
            {status.shell && <span title={status.shell}>{status.shell}</span>}
          </div>
          <div className="terminal-toolbar-actions">
            {canOpen && profiles.length > 1 && (
              <Select className="terminal-profile" aria-label={t("terminal.profile")} value={selectedProfile}
                onChange={event => { setProfile(event.target.value); idempotency.current = ""; }}>
                {profiles.map(value => <option value={value.id} key={value.id}>{value.label}</option>)}
              </Select>
            )}
            {canOpen && (
              <Button variant="secondary" size="sm" onClick={() => void open()}>
                <Terminal size={15} />{t("terminal.open")}
              </Button>
            )}
            {active && (
              <Button variant="ghost" size="icon" aria-label={t("terminal.end")} title={t("terminal.end")} onClick={() => {
                release.current?.focus({ preventScroll: true });
                connection.current?.close();
                setPaste(undefined);
              }}><Square size={14} /></Button>
            )}
            <Button variant="ghost" size="icon" onClick={() => void copy()} aria-label={t("terminal.copy")} title={t("terminal.copy")}><Copy size={14} /></Button>
            <Button ref={release} variant="ghost" size="icon" aria-label={t("terminal.leaveFocus")} title={t("terminal.leaveFocus")}>
              <LogOut size={14} />
            </Button>
          </div>
        </div>
        <TerminalView ref={view} active={status.phase === "running"} label={t("terminal.input")}
          onReady={onReady} onInput={input} onResize={resize} onPaste={receivePaste}
          onReleaseFocus={() => {
            release.current?.focus({ preventScroll: true });
          }} onError={report} />
        <div className="terminal-footer">
          <span className="terminal-footer-hint" title={statusHint}>{statusHint}</span>
          {status.code != null && <span>{t("terminal.exitCode", { code: status.code })}</span>}
          {status.signal && <span>{t("terminal.signal", { signal: status.signal })}</span>}
          <Button variant="ghost" size="icon" aria-label={t("terminal.focus")} title={t("terminal.focus")} onClick={() => view.current?.focus()}><ScanLine size={14} /></Button>
        </div>
      </TerminalSpotlight>
    </>}
    <Modal open={paste !== undefined} onOpenChange={value => { if (!value) setPaste(undefined); }}
      title={t("terminal.pasteTitle")} description={t("terminal.pasteDescription")}>
      <pre className="terminal-paste-preview">{paste?.slice(0, 2000)}{paste && paste.length > 2000 ? "…" : ""}</pre>
      <div className="form-footer">
        <Button variant="secondary" onClick={() => setPaste(undefined)}>{t("common.cancel")}</Button>
        <Button disabled={status.phase !== "running"} onClick={() => { if (paste !== undefined) view.current?.paste(paste); setPaste(undefined); }}>{t("terminal.confirmPaste")}</Button>
      </div>
    </Modal>
  </section>;
}

export function TerminalSkeleton() {
  return <Loading>
    <div className="terminal-surface">
      <div className="terminal-toolbar"><SkeletonBlock className="w-28" /><SkeletonBlock className="w-20" /></div>
      <div className="terminal-canvas">
        <div className="grid gap-3">
          {[0, 1, 2, 3].map(line => <SkeletonBlock className="w-1/2" key={line} />)}
        </div>
      </div>
      <div className="terminal-footer"><SkeletonBlock className="w-36" /></div>
    </div>
  </Loading>;
}
