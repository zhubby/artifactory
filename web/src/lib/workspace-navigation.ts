/**
 * [INPUT]: 依赖项目权限、项目路由和 Lucide 图标。
 * [OUTPUT]: 组合版本、构建、交付及项目触发设置入口。
 * [POS]: 侧栏、面包屑、设置正文和命令面板共用此路由目录。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import {
  Archive, BookOpen, Container, Cpu, Database, FileClock, FolderKanban, Hammer, KeyRound, Layers3,
  LayoutDashboard, Package, ShieldCheck, SlidersHorizontal,
  Sparkles, Users, Workflow, Webhook, type LucideIcon,
} from "lucide-react";
import { projectPath } from "@/lib/routes";
import type { Project } from "@/lib/types";

export type NavigationContext = { project?: Project; tenantAdmin: boolean };
export type NavigationItem = { id: string; path: string; label: string; icon: LucideIcon; setting?: true };
export type NavigationGroup = { label?: string; items: NavigationItem[] };

export function workspaceNavigation(context: NavigationContext): NavigationGroup[] {
  const { project, tenantAdmin } = context;
  const base = project ? projectPath(project.slug) : "";
  const setting = (id: string, label: string, icon: LucideIcon): NavigationItem => ({
    id, path: `${base}/settings/${id}`, label, icon, setting: true,
  });
  const basics = [
    setting("general", "workspace.section_general", SlidersHorizontal),
    setting("members", "workspace.section_members", Users),
  ];
  const lifecycle = { label: "workspace.settingsDanger", items: [setting("lifecycle", "workspace.section_lifecycle", Archive)] };
  const integrations = setting("integrations", "workspace.settingsIntegrations", Webhook);
  if (project) {
    const groups: NavigationGroup[] = [
      { items: [
        { id: "overview", path: base, label: "navigation.overview", icon: LayoutDashboard },
        { id: "releases", path: `${base}/releases`, label: "navigation.releases", icon: Archive },
      ] },
      { label: "workspace.settingsDelivery", items: [
        { id: "builds", path: `${base}/builds`, label: "navigation.builds", icon: Hammer },
        { id: "artifacts", path: `${base}/artifacts`, label: "navigation.artifacts", icon: Package },
        { id: "images", path: `${base}/images`, label: "navigation.images", icon: Container },
      ] },
    ];
    if (project.effective_role === "admin") groups.push(
      { label: "workspace.projectAdministration", items: basics },
      { label: "workspace.projectBuildConfiguration", items: [
        setting("resources", "workspace.settingsProjectResources", Cpu),
        setting("credentials", "workspace.settingsProjectCredentials", KeyRound),
        setting("signing", "workspace.settingsSigningDefaults", ShieldCheck),
        setting("triggers", "workspace.settingsBuildTriggers", Workflow),
        integrations,
      ] },
      lifecycle,
    );
    return groups;
  }
  const infrastructure: NavigationItem[] = [
    { id: "nodes", path: "/nodes", label: "workspace.sharedDevices", icon: Cpu },
    { id: "pools", path: "/pools", label: "nodePools.title", icon: Layers3 },
    { id: "image-builders", path: "/image-builders", label: "imageBuilders.title", icon: Container },
  ];
  const tokens = setting("tokens", "security.tokens", KeyRound);
  const access = [tokens];
  if (tenantAdmin) {
    infrastructure.push(
      setting("ai", "ai.settings", Sparkles),
      setting("emissary", "ota.settingsTitle", Workflow),
    );
    access.unshift(
      setting("credentials", "security.credentials", BookOpen),
      setting("image-credentials", "workspace.settingsImageCredentials", Container),
      setting("storage-credentials", "workspace.settingsStorageCredentials", Database),
    );
    access.push(setting("audit", "security.audit", FileClock));
  }
  const groups: NavigationGroup[] = [
    { items: [
      { id: "overview", path: "/", label: "navigation.tenantOverview", icon: LayoutDashboard },
      { id: "projects", path: "/projects", label: "navigation.projects", icon: FolderKanban },
    ] },
    { label: "workspace.buildInfrastructure", items: infrastructure },
  ];
  if (tenantAdmin) groups.push(
    { label: "workspace.tenantAdministration", items: basics },
    { label: "workspace.deliveryIntegrations", items: [setting("signing", "workspace.settingsSigningManagement", ShieldCheck), integrations] },
  );
  groups.push({ label: "workspace.settingsAccess", items: access });
  if (tenantAdmin) groups.push(lifecycle);
  return groups;
}

export function canonicalSettingsSection(section: string | undefined, context: NavigationContext): string {
  if (!section) return !context.project && !context.tenantAdmin ? "tokens" : "general";
  if (section === "acp") return context.project ? "resources" : "ai";
  if (!context.project && section === "security") return "tokens";
  if (!context.project && section === "resources") return "ai";
  return section;
}

export function isNavigationItemActive(relative: string, item: NavigationItem): boolean {
  const path = relative.replace(/\/+$/, "") || "/";
  if (item.id === "overview" || item.path === "/") return path === item.path;
  return path === item.path || path.startsWith(`${item.path}/`);
}
