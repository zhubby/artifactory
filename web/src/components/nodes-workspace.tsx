/**
 * [INPUT]: 依赖平台与节点池筛选 URL、节点 API 和共用目录工具。
 * [OUTPUT]: 提供分页筛选、列表与卡片视图、节点详情和安装入口。更新当前设备的 ACP 快照。
 * [POS]: 原生节点目录将筛选条件传给服务端。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Plus } from "lucide-react";
import { useUI } from "@/components/providers";
import { useRemote } from "@/lib/api";
import { notify } from "@/lib/notify";
import type { Node, Pool, User } from "@/lib/types";
import { NodeCard, NodeCardSkeleton } from "@/components/node-card";
import { NodeDetailDialog } from "@/components/node-detail-dialog";
import { NodeEnrollmentDialog } from "@/components/node-enrollment-dialog";
import { Button } from "@/components/ui/button";
import { DirectoryToolbar, PlatformFilters, type DirectoryView } from "@/components/ui/directory-toolbar";
import { Select } from "@/components/ui/select";
import { useRouter } from "@/lib/tenant";
import {
  PageTitle,
  ErrorBox,
  Loading,
  Empty,
} from "@/components/common";

export function NodesSkeleton({ view = "list" }: { view?: DirectoryView }) {
  return <Loading>
    <div className={view === "list" ? "node-grid is-list" : "node-grid"}>
      {[0, 1, 2].map(row => <NodeCardSkeleton key={row} list={view === "list"} />)}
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
  const arch = parameters.get("arch") || "";
  const [query, setQuery] = useState("");
  const [view, setView] = useState<DirectoryView>("list");
  const filterKey = JSON.stringify([query, pool, os, arch]);
  const [page, setPage] = useState({ filterKey, offset: 0 });
  if (page.filterKey !== filterKey) setPage({ filterKey, offset: 0 });
  const offset = page.filterKey === filterKey ? page.offset : 0;
  const [selection, setSelection] = useState<string>();
  const [enroll, setEnroll] = useState(false);
  const nodes = useRemote<Node[]>(
    `/nodes?limit=100&offset=${offset}&q=${encodeURIComponent(query)}${pool ? `&pool_id=${encodeURIComponent(pool)}` : ""}${os ? `&os=${encodeURIComponent(os)}` : ""}${arch ? `&arch=${encodeURIComponent(arch)}` : ""}`,
  );
  const pools = useRemote<Pool[]>("/pools");
  const selected = nodes.data?.find((node) => node.id === selection);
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
    const search = next.toString();
    router.replace(search ? `/nodes?${search}` : "/nodes", { scroll: false });
  }

  function setOffset(offset: number) {
    setPage({ filterKey, offset });
  }

  const filtering = Boolean(query.trim() || pool || os || arch);
  return (
    <section className="devices-directory">
      <PageTitle
        eyebrow={t("workspace.tenant")}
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
      <p className="directory-count" role="status">{nodes.data && t("redesign.results", { count: number(nodes.data.length) })}</p>
      <ErrorBox message={nodes.error || pools.error} />
      {!nodes.data ? (
        !nodes.error && <NodesSkeleton view={view} />
      ) : !nodes.data.length ? (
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
          {nodes.data.map((node) => (
            <NodeCard
              key={node.id}
              node={node}
              iconOnlyDetails={view === "list"}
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
          reload={nodes.reload}
          onAcpChange={(enabled) => nodes.setData((items) => items?.map((node) =>
            node.id === selected.id ? { ...node, acp_enabled: enabled } : node,
          ))}
          pools={pools.data || []}
        />
      )}
      {enroll && <NodeEnrollmentDialog close={() => setEnroll(false)} />}
    </section>
  );
}
