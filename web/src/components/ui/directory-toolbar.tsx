/**
 * [INPUT]: 依赖受控查询、视图状态、平台词条和共享下拉。
 * [OUTPUT]: 提供可原位清空的查询框、目录视图切换和系统架构筛选。
 * [POS]: 资源与交付目录共用搜索和筛选布局。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useRef, type ReactNode } from "react";
import { LayoutGrid, List, Search, X } from "lucide-react";
import { useUI } from "@/components/providers";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { SkeletonBlock } from "@/components/common";

export type DirectoryView = "grid" | "list";

export function DirectoryToolbarSkeleton({ filters, views }: { filters: number; views: boolean }) {
  return <div className="directory-toolbar" aria-hidden="true">
    <SkeletonBlock className="workspace-filter" />
    {Array.from({ length: filters }, (_, index) => <SkeletonBlock className="select-trigger" key={index} />)}
    {views && <div className="directory-view"><SkeletonBlock className="size-10" /><SkeletonBlock className="size-10" /></div>}
  </div>;
}

export function DirectoryToolbar({ query, onQueryChange, searchLabel, placeholder, view, onViewChange, children }: {
  query: string;
  onQueryChange: (value: string) => void;
  searchLabel: string;
  placeholder?: string;
  children?: ReactNode;
} & (
  | { view: DirectoryView; onViewChange: (value: DirectoryView) => void }
  | { view?: never; onViewChange?: never }
)) {
  const { t } = useUI();
  const input = useRef<HTMLInputElement>(null);
  function clearQuery() {
    onQueryChange("");
    input.current?.focus();
  }
  return <div className="directory-toolbar">
    <div className="workspace-filter">
      <label className="directory-query">
        <Search size={18} aria-hidden="true" />
        <input ref={input} value={query} onChange={event => onQueryChange(event.target.value)}
          onKeyDown={event => {
            if (event.key !== "Escape" || !query || event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.stopPropagation();
            clearQuery();
          }}
          aria-label={searchLabel} placeholder={placeholder ?? searchLabel} />
      </label>
      {query && <Button type="button" variant="ghost" size="icon" className="directory-clear"
        aria-label={t("workspace.clearSearch")} onClick={clearQuery}><X aria-hidden="true" /></Button>}
    </div>
    {children}
    {view && <DirectoryViewSwitch view={view} onViewChange={onViewChange} />}
  </div>;
}

export function DirectoryViewSwitch({ view, onViewChange }: {
  view: DirectoryView;
  onViewChange: (value: DirectoryView) => void;
}) {
  const { t } = useUI();
  return <div className="directory-view" role="group" aria-label={t("directory.view")}>
    <Button variant="ghost" size="icon" aria-label={t("directory.grid")} title={t("directory.grid")}
      aria-pressed={view === "grid"} onClick={() => onViewChange("grid")}><LayoutGrid aria-hidden="true" /></Button>
    <Button variant="ghost" size="icon" aria-label={t("directory.list")} title={t("directory.list")}
      aria-pressed={view === "list"} onClick={() => onViewChange("list")}><List aria-hidden="true" /></Button>
  </div>;
}

export function PlatformFilters({ os, arch, onOsChange, onArchChange }: {
  os: string;
  arch: string;
  onOsChange: (value: string) => void;
  onArchChange: (value: string) => void;
}) {
  const { t } = useUI();
  return <>
    <Select value={os} onChange={event => onOsChange(event.target.value)} aria-label={t("directory.os")}>
      <option value="">{t("directory.allOs")}</option>
      <option value="linux">Linux</option>
      <option value="darwin">macOS</option>
      <option value="windows">Windows</option>
      <option value="android">Android</option>
      {os && !["linux", "darwin", "windows", "android"].includes(os) && <option value={os}>{os}</option>}
    </Select>
    <Select value={arch} onChange={event => onArchChange(event.target.value)} aria-label={t("directory.arch")}>
      <option value="">{t("directory.allArch")}</option>
      {os !== "android" && <option value="amd64">AMD64 / x86-64</option>}
      <option value="arm64">ARM64</option>
      {arch && !["amd64", "arm64"].includes(arch) && <option value={arch}>{arch}</option>}
    </Select>
  </>;
}
