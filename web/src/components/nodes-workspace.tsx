/**
 * [INPUT]: 依赖平台与节点池筛选 URL、节点 API 和共用目录工具。
 * [OUTPUT]: 提供未吊销设备的分页目录、节点详情和安装入口。保存并同步智能委派状态。
 * [POS]: 原生节点目录将筛选条件传给服务端。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Plus } from "lucide-react";
import { useUI } from "@/components/providers";
import { mutation, useRemote } from "@/lib/api";
import { asError } from "@/lib/errors";
import { notify } from "@/lib/notify";
import type { Node, Pool, User } from "@/lib/types";
import { NodeCard, NodeCardSkeleton } from "@/components/node-card";
import { NodeDetailDialog } from "@/components/node-detail-dialog";
import { NodeEnrollmentDialog } from "@/components/node-enrollment-dialog";
import { Button } from "@/components/ui/button";
import { DirectoryToolbar, PlatformFilters, type DirectoryView } from "@/components/ui/directory-toolbar";
import { Select } from "@/components/ui/select";
import { useRouter } from "@/lib/workspace";
import {
  PageTitle,
  ErrorBox,
  Loading,
  Empty,
} from "@/components/common";

export function NodesSkeleton({ view = "list" }: { view?: DirectoryView }) {
  return <Loading>
    <div className={view === "list" ? "node-grid is-list" : "node-grid"}>
      {[0, 1, 2].map(row => <NodeCardSkeleton key={row} />)}
    </div>
  </Loading>;
}

export function NodesWorkspace({
  user,
  readOnly,
}: {
  user: User;
  readOnly: boolean;
}) {
  const { t, number } = useUI();
  const parameters = useSearchParams();
  const router = useRouter();
  const pool = parameters.get("pool") || "";
  const os = parameters.get("os") || "";
  const selectedArch = parameters.get("arch") || "";
  const arch = os === "android" && selectedArch === "amd64" ? "" : selectedArch;
  const [query, setQuery] = useState("");
  const [view, setView] = useState<DirectoryView>("list");
  const filterKey = JSON.stringify([query, pool, os, arch]);
  const [page, setPage] = useState({ filterKey, offset: 0 });
  if (page.filterKey !== filterKey) setPage({ filterKey, offset: 0 });
  const offset = page.filterKey === filterKey ? page.offset : 0;
  const [selection, setSelection] = useState<string>();
  const [enroll, setEnroll] = useState(false);
  const [revokedIds, setRevokedIds] = useState<string[]>([]);
  const [savingAcpIds, setSavingAcpIds] = useState<readonly string[]>([]);
  const savingAcp = useRef(new Set<string>());
  const directory = useRef<HTMLElement>(null);
  const nodes = useRemote<Node[]>(
    `/nodes?limit=100&offset=${offset}&q=${encodeURIComponent(query)}&include_revoked=false${pool ? `&pool_id=${encodeURIComponent(pool)}` : ""}${os ? `&os=${encodeURIComponent(os)}` : ""}${arch ? `&arch=${encodeURIComponent(arch)}` : ""}`,
  );
  const setNodes = useRef(nodes.setData);
  setNodes.current = nodes.setData;
  const pools = useRemote<Pool[]>("/pools");
  const visibleNodes = nodes.data?.filter(node => !node.revoked && !revokedIds.includes(node.id));
  const selected = visibleNodes?.find(node => node.id === selection);
  useEffect(() => {
    setSelection(undefined);
  }, [filterKey, offset]);
  useEffect(() => {
    if (selection && nodes.data && !selected) {
      setSelection(undefined);
      notify.info(t("nodes.noLongerListed"));
    }
  }, [selection, nodes.data, selected, t]);

  function changeFilter(name: "pool" | "os" | "arch", value: string) {
    const next = new URLSearchParams(parameters.toString());
    if (value) next.set(name, value);
    else next.delete(name);
    if (next.get("os") === "android" && next.get("arch") === "amd64") next.delete("arch");
    const search = next.toString();
    router.replace(search ? `/nodes?${search}` : "/nodes", { scroll: false });
  }

  function setOffset(offset: number) {
    setPage({ filterKey, offset });
  }

  async function changeAcp(id: string, enabled: boolean) {
    if (savingAcp.current.has(id)) return;
    savingAcp.current.add(id);
    setSavingAcpIds([...savingAcp.current]);
    try {
      const policy = await mutation<{ enabled: boolean }>(
        `/nodes/${id}/acp-policy`, { enabled }, "PATCH",
      );
      setNodes.current(items => items?.map(node =>
        node.id === id ? { ...node, acp_enabled: policy.enabled } : node,
      ));
      notify.success(t(policy.enabled ? "nodes.acpEnabled" : "nodes.acpDisabled"));
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        notify.error(asError(error));
      }
    } finally {
      savingAcp.current.delete(id);
      setSavingAcpIds([...savingAcp.current]);
    }
  }

  const filtering = Boolean(query.trim() || pool || os || arch);
  return (
    <section className="devices-directory" ref={directory}>
      <PageTitle
        eyebrow={t("workspace.workspace")}
        title={t("workspace.sharedDevices")}
        description={t("nodes.description")}
      >
        {user.role === "admin" && !readOnly && (
          <Button onClick={() => setEnroll(true)}>
            <Plus />
            {t("nodes.register")}
          </Button>
        )}
      </PageTitle>
      <DirectoryToolbar query={query} onQueryChange={setQuery} searchLabel={t("search.label")}
        placeholder={t("nodes.searchHint")} view={view} onViewChange={setView}>
        <Select aria-label={t("nodePools.filter")} value={pool}
          onChange={event => changeFilter("pool", event.target.value)}>
          <option value="">{t("nodePools.all")}</option>
          {pool && !pools.data?.some(item => item.id === pool) && <option value={pool}>{pool}</option>}
          {pools.data?.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </Select>
        <PlatformFilters os={os} arch={arch}
          onOsChange={value => changeFilter("os", value)}
          onArchChange={value => changeFilter("arch", value)} />
      </DirectoryToolbar>
      <p className="directory-count" role="status">{visibleNodes && t("redesign.results", { count: number(visibleNodes.length) })}</p>
      <ErrorBox message={nodes.error || pools.error} />
      {!visibleNodes ? (
        !nodes.error && <NodesSkeleton view={view} />
      ) : !visibleNodes.length ? (
        <section className="panel">
          <Empty title={t(filtering ? "workspace.noResults" : "nodes.empty")}
            detail={t(filtering ? "workspace.trySearch" : "nodes.emptyDetail")} />
          {filtering && <div className="directory-empty-action">
            <Button variant="secondary" onClick={() => {
              setQuery("");
              router.replace("/nodes", { scroll: false });
            }}>{t("projectDirectory.clear")}</Button>
          </div>}
        </section>
      ) : (
        <div className={view === "list" ? "node-grid is-list" : "node-grid"}>
          {visibleNodes.map((node) => (
            <NodeCard
              key={node.id}
              node={node}
              onDetails={() => {
                setSelection(node.id);
              }}
            />
          ))}
        </div>
      )}
      <nav
        className="node-pagination flex items-center justify-end gap-3 mt-5"
        aria-label={t("nodes.pages")}
      >
        <Button
          variant="secondary"
          disabled={!nodes.data || offset === 0}
          onClick={() => setOffset(Math.max(0, offset - 100))}
        >
          {t("nodes.previous")}
        </Button>
        <span>{t("nodes.page", { page: offset / 100 + 1 })}</span>
        <Button
          variant="secondary"
          disabled={!nodes.data || nodes.data.length < 100}
          onClick={() => setOffset(offset + 100)}
        >
          {t("nodes.next")}
        </Button>
      </nav>
      {selected && (
        <NodeDetailDialog
          key={selected.id}
          node={selected}
          user={readOnly ? { ...user, role: "viewer" } : user}
          onClose={() => setSelection(undefined)}
          onCloseAutoFocus={() => {
            if (document.activeElement === document.body)
              directory.current?.querySelector<HTMLInputElement>(".workspace-filter input")?.focus();
          }}
          onRevoked={() => {
            setRevokedIds(ids => [...ids, selected.id]);
            nodes.setData(items => items?.filter(node => node.id !== selected.id));
            setSelection(undefined);
            void nodes.reload();
          }}
          reload={nodes.reload}
          onAcpChange={(enabled) => void changeAcp(selected.id, enabled)}
          acpSaving={savingAcpIds.includes(selected.id)}
          pools={pools.data || []}
        />
      )}
      {enroll && <NodeEnrollmentDialog close={() => setEnroll(false)} />}
    </section>
  );
}
