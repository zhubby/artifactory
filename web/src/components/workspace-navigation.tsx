/**
 * [INPUT]: 依赖工作空间与项目权限、账户插槽、统一导航和 Lucide 图标。
 * [OUTPUT]: 提供工作空间标识、分组侧栏和当前页定位。面包屑按路由标记构建路径与栏目。
 * [POS]: 在同一侧栏显示业务与授权设置，账户位于滚动区外。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useLayoutEffect, useRef, type Ref } from "react";
import { ArrowLeft, Building2, ChevronRight, X } from "lucide-react";
import { BrandMark } from "@/components/brand-mark";
import { AccountSlot } from "@/components/account";
import { ProjectSwitcher, WorkspaceSwitcher } from "@/components/space-switcher";
import { Button } from "@/components/ui/button";
import { useUI } from "@/components/providers";
import { Link } from "@/lib/workspace";
import { projectPath } from "@/lib/routes";
import { useRemote } from "@/lib/api";
import type { Project, Release, Workspace } from "@/lib/types";
import { cn } from "@/lib/utils";
import { ErrorBox } from "@/components/common";
import {
  canonicalSettingsSection,
  isNavigationItemActive,
  workspaceNavigation,
  type NavigationItem,
} from "@/lib/workspace-navigation";

type WorkspaceNavigationContext = {
  workspace?: Workspace;
  project?: Project;
  workspaceAdmin: boolean;
  relativePath: string;
};

function navigationState({ project, workspaceAdmin, relativePath }: WorkspaceNavigationContext) {
  const context = { project, workspaceAdmin };
  const base = project ? projectPath(project.slug) : "";
  const settingsBase = `${base}/settings`;
  const settings = relativePath === settingsBase || relativePath.startsWith(`${settingsBase}/`);
  const requested = relativePath.slice(settingsBase.length + 1);
  const section = settings ? canonicalSettingsSection(requested || undefined, context) : undefined;
  const groups = workspaceNavigation(context);
  const current = groups.flatMap(group => group.items).find(item => settings
    ? item.setting && item.id === section
    : !item.setting && isNavigationItemActive(relativePath, item));
  return { base, settings, groups, current };
}

function NavigationLink({ item, active }: { item: NavigationItem; active: boolean }) {
  const { t } = useUI();
  const label = t(item.label);
  return (
    <Link href={item.path} className={cn("nav-item", active && "active")}
      aria-current={active ? "page" : undefined}>
      <item.icon aria-hidden="true" />
      <span className="truncate" title={label}>{label}</span>
    </Link>
  );
}

export function WorkspaceSidebar({
  workspace, project, workspaceAdmin, relativePath, projects, ready, error, onRetry, mobile, onClose, navigationRef,
}: WorkspaceNavigationContext & {
  projects: Project[];
  ready: boolean;
  error?: Error;
  onRetry: () => void;
  mobile: boolean;
  onClose: () => void;
  navigationRef: Ref<HTMLElement>;
}) {
  const { t } = useUI();
  const state = navigationState({ workspace, project, workspaceAdmin, relativePath });
  const projectScope = /^\/projects\/[^/]+(?:\/|$)/.test(relativePath);
  const skeletonType = projectScope ? "project" : "workspace";
  const backLabel = t("workspace.returnWorkspace");
  const scrollRef = useRef<HTMLDivElement>(null);
  const activePath = state.current?.path;
  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    const active = scroll?.querySelector('[aria-current="page"]');
    if (!scroll?.clientHeight || !active) return;
    const viewport = scroll.getBoundingClientRect();
    const row = active.getBoundingClientRect();
    if (row.top < viewport.top) scroll.scrollTop += row.top - viewport.top;
    if (row.bottom > viewport.bottom) scroll.scrollTop += row.bottom - viewport.bottom;
  }, [ready, activePath, mobile]);
  return (
    <aside ref={navigationRef} id="workspace-navigation"
      role={mobile ? "dialog" : undefined} aria-modal={mobile ? true : undefined}
      className={cn("sidebar", mobile && "open")} aria-label={t("navigation.main")}>
      <Button variant="ghost" size="icon" className="mobile-menu sidebar-close"
        aria-label={t("navigation.close")} onClick={onClose}><X /></Button>
      <Link href="/workspaces" className="brand">
        <span className="brand-mark"><BrandMark /></span>Artifactory
      </Link>
      {ready && workspace && (
        <div className="sidebar-context">
          {project && (
            <Link href="/projects" className="sidebar-back">
              <ArrowLeft size={14} aria-hidden="true" />
              <span className="truncate" title={backLabel}>{backLabel}</span>
            </Link>
          )}
          {project ? <ProjectSwitcher project={project} projects={projects} /> : (
            <div className="workspace-current-scope">
              <Building2 size={17} aria-hidden="true" />
              <span>
                <small>{t("workspace.workspaceWorkbench")}</small>
                <strong title={workspace.name}>{workspace.name}</strong>
              </span>
            </div>
          )}
        </div>
      )}
      <div className="sidebar-navigation" ref={scrollRef}>
        {!ready && (error ? (
          <div className="sidebar-load-error"><Button variant="secondary" onClick={onRetry}>{t("common.retry")}</Button></div>
        ) : (
          <div className={`loading-state sidebar-skeleton sidebar-skeleton-${skeletonType}`} role="status" aria-busy="true" data-scope={skeletonType}>
            <span className="sr-only">{t("common.loading")}</span>
            <div aria-hidden="true">
              <div className="sidebar-skeleton-context"><span className="skeleton-block" /><span className="skeleton-block" /></div>
              {[projectScope ? 1 : 2, 3, 2].map((rows, group) => (
                <div className="sidebar-skeleton-group" key={group}>
                  {group > 0 && <span className="skeleton-block sidebar-skeleton-label" />}
                  {Array.from({ length: rows }, (_, row) => (
                    <div className="sidebar-skeleton-link" key={row}><span className="skeleton-block" /><span className="skeleton-block" /></div>
                  ))}
                </div>
              ))}
            </div>
          </div>
        ))}
        {ready && (
          <nav aria-label={t(project ? "workspace.project" : "workspace.workspace")}>
            {state.groups.map(group => {
              const label = group.label ? t(group.label) : undefined;
              return <div className="sidebar-nav-group" key={group.label || "overview"}
                role={label ? "group" : undefined} aria-label={label}>
                {label && <p className="nav-label">{label}</p>}
                {group.items.map(item => <NavigationLink key={item.id} item={item} active={item.path === activePath} />)}
              </div>;
            })}
          </nav>
        )}
      </div>
      <div className="sidebar-bottom">
        <AccountSlot placement="sidebar" />
      </div>
    </aside>
  );
}

export function WorkspaceBreadcrumb(context: WorkspaceNavigationContext) {
  const { t } = useUI();
  const { workspace, project, relativePath } = context;
  const state = navigationState(context);
  const releaseRoute = /\/releases\/([^/]+)(?:\/builds\/([1-9][0-9]*))?$/.exec(relativePath);
  const release = useRemote<Release>(releaseRoute ? `/releases/${releaseRoute[1]}` : null);
  const build = releaseRoute?.[2] || /\/builds\/([1-9][0-9]*)$/.exec(relativePath)?.[1];
  const currentLabel = state.current?.label || (state.settings ? project ? "workspace.manageProject" : "workspace.manageWorkspace" : undefined);
  return (
    <nav className="workspace-breadcrumb" data-build={build} aria-label={t("redesign.navigation")}>
      <ErrorBox message={release.error} />
      {workspace ? <WorkspaceSwitcher workspace={workspace} /> : <span>Artifactory</span>}
      {project && <><ChevronRight aria-hidden="true" /><Link href={state.base} title={project.name}>{project.name}</Link></>}
      {currentLabel && <><ChevronRight aria-hidden="true" /><span className="workspace-section" title={t(currentLabel)}>{t(currentLabel)}</span></>}
      {releaseRoute && <><ChevronRight aria-hidden="true" /><Link href={`${state.base}/releases/${releaseRoute[1]}`}>{release.data?.version || t("releaseFlow.version")}</Link></>}
      {build && <><ChevronRight aria-hidden="true" /><span>#{build}</span></>}
      {/^\/nodes\/[^/]+\/terminal$/.test(relativePath) && <><ChevronRight aria-hidden="true" /><span>{t("terminal.title")}</span></>}
    </nav>
  );
}
