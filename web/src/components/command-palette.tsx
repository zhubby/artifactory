/**
 * [INPUT]: 依赖工作区导航图标、授权项目、终端键盘边界与紧凑弹窗。
 * [OUTPUT]: 提供分组搜索、键盘跳转和版本创建动作。
 * [POS]: 按当前作用域搜索业务与设置，保留项目切换。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ArrowDown, ArrowLeft, ArrowUp, BookOpen, CornerDownLeft, FolderGit2, Plus, Search, type LucideIcon } from "lucide-react";
import { usePathname } from "next/navigation";
import { useRouter } from "@/lib/tenant";
import { projectSwitchPath } from "@/lib/routes";
import { settingsNavigation, workspaceNavigation } from "@/lib/workspace-navigation";
import { useUI } from "@/components/providers";
import { Modal } from "@/components/ui/dialog";
import type { Project, User } from "@/lib/types";

type Command = { id: string; path: string | null; label: string; icon: LucideIcon; searchScope?: string };

export function CommandPalette({ projects, project, user, onCreateRelease, tenantName }: {
  projects: Project[]; project?: Project; user: User; onCreateRelease?: () => void; tenantName?: string;
}) {
  const { t } = useUI();
  const router = useRouter();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const resultsRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const createReleaseAfterClose = useRef(false);
  const id = useId();
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.target instanceof Element && event.target.closest("[data-terminal-input]")) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k" && !event.isComposing) {
        event.preventDefault();
        const anotherModal = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]'))
          .some(dialog => dialog.getClientRects().length > 0 && !dialog.contains(searchRef.current));
        if (anotherModal) return;
        setQuery("");
        setActive(0);
        setOpen(previous => !previous);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  const navigationContext = { project, tenantAdmin: user.role === "admin" };
  const navigation = workspaceNavigation(navigationContext);
  const settingsItems = settingsNavigation(navigationContext).flatMap(group => group.items);
  const scope = project?.name || tenantName || t("workspace.tenant");
  const pages: Command[] = navigation.primary.map(item => ({ ...item, label: t(item.label) }));
  if (project && onCreateRelease) pages.push({ id: "new-release", path: null, label: t("releaseFlow.create"), icon: Plus });
  if (project) pages.push({ id: "back", path: "/", label: t("workspace.returnTenant"), icon: ArrowLeft, searchScope: tenantName || t("workspace.tenant") });
  pages.push({ id: "docs", path: "/docs", label: t("navigation.docs"), icon: BookOpen, searchScope: "Artifactory" });

  const settingsEntry = navigation.settings;
  const settings = settingsItems.map(item => ({ ...item, label: t(item.label) }));
  if (settingsEntry && !settingsItems.some(item => item.path === settingsEntry.path)) {
    settings.unshift({ ...settingsEntry, label: t(settingsEntry.label) });
  }
  const needle = query.trim().toLocaleLowerCase();
  const projectLabel = t("workspace.project");
  const groups: { id: string; label: string; items: Command[]; searchScope: string }[] = [
    { id: "pages", label: t("redesign.commandPages"), items: pages, searchScope: scope },
    { id: "projects", label: projectLabel, searchScope: projectLabel, items: projects.map(item => ({
      id: item.id, path: projectSwitchPath(pathname, item.slug), label: item.name, icon: FolderGit2,
    })) },
    { id: "settings", label: t("redesign.commandSettings"), items: settings, searchScope: scope },
  ];
  const items: Command[] = [];
  const matches = groups.map(group => {
    const options = group.items
      .filter(item => `${item.label} ${item.searchScope ?? group.searchScope}`.toLocaleLowerCase().includes(needle))
      .map(item => ({ item, index: items.push(item) - 1 }));
    return { ...group, options };
  });
  const selected = Math.min(active, Math.max(0, items.length - 1));
  function navigate(index: number) {
    const item = items[index];
    if (!item) return;
    setOpen(false);
    if (item.path === null) createReleaseAfterClose.current = true;
    else router.push(item.path);
  }
  return <>
    <button type="button" className="command-trigger" aria-label={t("redesign.command")} aria-haspopup="dialog"
      onClick={() => { setQuery(""); setActive(0); setOpen(true); }}>
      <Search size={14} aria-hidden="true" /><span>{t("redesign.quickFind")}</span><kbd>⌘ K</kbd>
    </button>
    <Modal open={open} onOpenChange={setOpen} size="compact"
      title={<span className="command-heading">
        <span>{t("redesign.command")}</span>
        <span className="command-scope" title={scope} aria-hidden="true">{scope}</span>
      </span>}
      description={t("redesign.commandHint", { scope })} initialFocus={searchRef}
      footer={<div className="command-keys">
        <span><kbd><ArrowUp aria-hidden="true" /><ArrowDown aria-hidden="true" /></kbd>{t("redesign.commandSelect")}</span>
        <span><kbd><CornerDownLeft aria-hidden="true" />Enter</kbd>{t("redesign.commandOpen")}</span>
        <span><kbd>Esc</kbd>{t("redesign.commandClose")}</span>
      </div>}
      onCloseAutoFocus={() => {
        if (!createReleaseAfterClose.current) return;
        createReleaseAfterClose.current = false;
        onCreateRelease?.();
      }}>
      <label className="command-input">
        <Search size={18} aria-hidden="true" />
        <input ref={searchRef} autoComplete="off" role="combobox" aria-label={t("redesign.commandSearch")}
          aria-autocomplete="list" aria-expanded="true" aria-controls={id + "-results"}
          aria-activedescendant={items.length ? id + "-option-" + selected : undefined}
          value={query} placeholder={t("redesign.commandSearch")}
          onChange={event => {
            setQuery(event.target.value);
            setActive(0);
            if (resultsRef.current) resultsRef.current.scrollTop = 0;
          }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter") { event.preventDefault(); navigate(selected); }
            if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) && items.length) {
              event.preventDefault();
              const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
                : (selected + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length;
              setActive(next);
              if (next === 0 && resultsRef.current) resultsRef.current.scrollTop = 0;
              else optionRefs.current[next]?.scrollIntoView({ block: "nearest", inline: "nearest" });
            }
          }} />
      </label>
      <div className="command-list">
        <div ref={resultsRef} id={id + "-results"} className="command-results" role="listbox" aria-label={t("redesign.commandResults")}>
          {matches.filter(group => group.options.length > 0).map(group => (
            <div className="command-group" role="group" aria-labelledby={id + "-" + group.id} key={group.id}>
              <div className="command-group-label" id={id + "-" + group.id}>{group.label}</div>
              {group.options.map(({ item, index }) => (
                <button type="button" role="option" tabIndex={-1} className="command-result"
                  ref={element => { optionRefs.current[index] = element; }} id={id + "-option-" + index}
                  aria-selected={selected === index} key={item.id}
                  onPointerMove={event => { if (event.pointerType === "mouse") setActive(index); }}
                  onClick={() => navigate(index)}>
                  <item.icon size={17} aria-hidden="true" />
                  <span className="record-line" title={item.label}>{item.label}</span>
                  <CornerDownLeft className="command-result-enter" size={15} aria-hidden="true" />
                </button>
              ))}
            </div>
          ))}
        </div>
        {!items.length && <div className="command-empty" role="status">
          <p>{t("workspace.noResults")}</p>
          <p>{t("workspace.trySearch")}</p>
        </div>}
      </div>
    </Modal>
  </>;
}
