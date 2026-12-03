/**
 * [INPUT]: 依赖租户与项目权限、路由类型、账户插槽和统一导航。
 * [OUTPUT]: 提供首读骨架、重试、单行侧栏链接及面包屑。
 * [POS]: 权限就绪后展示导航，后台失败保留链接；账户位于侧栏底部。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import type { Ref } from "react";
import { ArrowLeft, ChevronRight, X } from "lucide-react";
import { BrandMark } from "@/components/brand-mark";
import { AccountSlot } from "@/components/account";
import { ProjectSwitcher, TenantSwitcher } from "@/components/space-switcher";
import { Button } from "@/components/ui/button";
import { useUI } from "@/components/providers";
import { Link } from "@/lib/tenant";
import { projectPath } from "@/lib/routes";
import { useRemote } from "@/lib/api";
import type { Project, Release, Tenant } from "@/lib/types";
import { cn } from "@/lib/utils";
import { ErrorBox } from "@/components/common";
import {
  canonicalSettingsSection,
  isNavigationItemActive,
  settingsNavigation,
  workspaceNavigation,
  type NavigationItem,
} from "@/lib/workspace-navigation";

type WorkspaceContext = {
  tenant?: Tenant;
  project?: Project;
  tenantAdmin: boolean;
  relativePath: string;
};

function navigationState({ project, tenantAdmin, relativePath }: WorkspaceContext) {
  const context = { project, tenantAdmin };
  const base = project ? projectPath(project.slug) : "";
  const settingsBase = `${base}/settings`;
  const settings = relativePath === settingsBase || relativePath.startsWith(`${settingsBase}/`);
  const section = canonicalSettingsSection(relativePath.slice(settingsBase.length + 1) || undefined, context);
  const groups = settingsNavigation(context);
  const navigation = workspaceNavigation(context);
  const current = navigation.primary.find((item) => isNavigationItemActive(relativePath, item));
  const currentSetting = groups.flatMap((group) => group.items).find((item) => item.id === section);
  return { base, settingsBase, settings, section, groups, navigation, current, currentSetting };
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
  tenant, project, tenantAdmin, relativePath, projects, ready, error, onRetry, mobile, onClose, navigationRef,
}: WorkspaceContext & {
  projects: Project[];
  ready: boolean;
  error?: Error;
  onRetry: () => void;
  mobile: boolean;
  onClose: () => void;
  navigationRef: Ref<HTMLElement>;
}) {
  const { t } = useUI();
  const state = navigationState({ tenant, project, tenantAdmin, relativePath });
  const projectScope = /^\/projects\/[^/]+(?:\/|$)/.test(relativePath);
  const settingsScope = /^\/(?:projects\/[^/]+\/)?settings(?:\/|$)/.test(relativePath);
  const skeletonType = settingsScope ? "settings" : projectScope ? "project" : "tenant";
  const backLabel = t(state.settings && project ? "workspace.returnProject" : "workspace.returnTenant");
  return (
    <aside ref={navigationRef} id="workspace-navigation"
      role={mobile ? "dialog" : undefined} aria-modal={mobile ? true : undefined}
      className={cn("sidebar", mobile && "open")} data-glass="" aria-label={t("navigation.main")}>
      <Button variant="ghost" size="icon" className="mobile-menu sidebar-close"
        aria-label={t("navigation.close")} onClick={onClose}><X /></Button>
      <Link href="/tenants" className="brand">
        <span className="brand-mark"><BrandMark /></span>Artifactory
      </Link>
      {ready && tenant && (
        <div className="sidebar-context">
          {(project || state.settings) && (
            <Link href={state.settings && project ? state.base : "/projects"} className="sidebar-back">
              <ArrowLeft size={14} aria-hidden="true" />
              <span className="truncate" title={backLabel}>{backLabel}</span>
            </Link>
          )}
          {project ? <ProjectSwitcher project={project} projects={projects} /> : (
            <div className="workspace-current-scope">
              <small>{t("workspace.tenantWorkbench")}</small>
              <strong title={tenant.name}>{tenant.name}</strong>
            </div>
          )}
        </div>
      )}
      <div className="sidebar-navigation">
        {!ready && (error ? (
          <div className="sidebar-load-error"><Button variant="secondary" onClick={onRetry}>{t("common.retry")}</Button></div>
        ) : (
          <div className={`loading-state sidebar-skeleton sidebar-skeleton-${skeletonType}`} role="status" aria-busy="true" data-scope={skeletonType}>
            <span className="sr-only">{t("common.loading")}</span>
            <div aria-hidden="true">
              <div className="sidebar-skeleton-context"><span className="skeleton-block" /><span className="skeleton-block" /></div>
              {Array.from({ length: settingsScope ? 3 : 1 }, (_, group) => (
                <div className="sidebar-skeleton-group" key={group}>
                  {settingsScope && <span className="skeleton-block sidebar-skeleton-label" />}
                  {Array.from({ length: settingsScope ? 2 : projectScope ? 4 : state.navigation.primary.length }, (_, row) => (
                    <div className="sidebar-skeleton-link" key={row}><span className="skeleton-block" /><span className="skeleton-block" /></div>
                  ))}
                </div>
              ))}
            </div>
          </div>
        ))}
        {ready && (state.settings ? (
          <nav className="workspace-settings-navigation" aria-label={t("workspace.managementSections")}>
            {state.groups.map((group, index) => (
              <div className="workspace-settings-group" key={group.label || index}>
                {group.label && <p className="nav-label">{t(group.label)}</p>}
                {group.items.map((item) => (
                  <NavigationLink key={item.id} item={item} active={item.id === state.section} />
                ))}
              </div>
            ))}
          </nav>
        ) : (
          <nav aria-label={t(project ? "workspace.project" : "workspace.tenant")}>
            {state.navigation.primary.map((item) => (
              <NavigationLink key={item.id} item={item} active={isNavigationItemActive(relativePath, item)} />
            ))}
          </nav>
        ))}
      </div>
      <div className="sidebar-bottom">
        {ready && !state.settings && state.navigation.settings && (
          <NavigationLink item={state.navigation.settings} active={false} />
        )}
        <AccountSlot placement="sidebar" />
      </div>
    </aside>
  );
}

export function WorkspaceBreadcrumb(context: WorkspaceContext) {
  const { t } = useUI();
  const { tenant, project, relativePath } = context;
  const state = navigationState(context);
  const releaseRoute = /\/releases\/([^/]+)(?:\/builds\/([1-9][0-9]*))?$/.exec(relativePath);
  const release = useRemote<Release>(releaseRoute ? `/releases/${releaseRoute[1]}` : null);
  const build = releaseRoute?.[2] || /\/builds\/([1-9][0-9]*)$/.exec(relativePath)?.[1];
  const settingsLabel = state.navigation.settings?.label || (project ? "workspace.manageProject" : "workspace.manageTenant");
  return (
    <nav className="workspace-breadcrumb" aria-label={t("redesign.navigation")}>
      <ErrorBox message={release.error} />
      {tenant ? <TenantSwitcher tenant={tenant} /> : <span>Artifactory</span>}
      {project && <><ChevronRight aria-hidden="true" /><Link href={state.base} title={project.name}>{project.name}</Link></>}
      {state.settings ? (
        <>
          <ChevronRight aria-hidden="true" />
          {settingsLabel === state.currentSetting?.label ? <span>{t(settingsLabel)}</span> : (
            <>
              <Link href={state.settingsBase} title={t(settingsLabel)}>{t(settingsLabel)}</Link>
              {state.currentSetting && <><ChevronRight aria-hidden="true" /><span title={t(state.currentSetting.label)}>{t(state.currentSetting.label)}</span></>}
            </>
          )}
        </>
      ) : state.current && <><ChevronRight aria-hidden="true" /><span>{t(state.current.label)}</span></>}
      {releaseRoute && <><ChevronRight aria-hidden="true" /><Link href={`${state.base}/releases/${releaseRoute[1]}`}>{release.data?.version || t("releaseFlow.version")}</Link></>}
      {build && <><ChevronRight aria-hidden="true" /><span>#{build}</span></>}
      {/^\/nodes\/[^/]+\/terminal$/.test(relativePath) && <><ChevronRight aria-hidden="true" /><span>{t("terminal.title")}</span></>}
    </nav>
  );
}
