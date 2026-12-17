/**
 * [INPUT]: 依赖工作空间路由、目录筛选栏、工作空间业务、共享顶栏和品牌标志。
 * [OUTPUT]: 提供紧凑标题和概览。交付历史按项目和栏目分页，版本保留本地排序。
 * [POS]: 由工作空间布局持续挂载，按工作空间与项目隔离状态，非法路径让位于 404。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { Select } from "@/components/ui/select";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import {
  ArrowRight,
  Menu,
  Plus,
  X,
  GitBranch,
} from "lucide-react";
import { ProjectNotificationFollow } from "@/components/notification-settings";
import { HeaderTools } from "@/components/header-tools";
import { BrandMark } from "@/components/brand-mark";
import { NotificationBell } from "@/components/notification-center";
import { useUI } from "@/components/providers";
import { useAccount } from "@/components/account";
import { WorkspaceSidebar, WorkspaceBreadcrumb } from "@/components/workspace-navigation";
import { CommandPalette } from "@/components/command-palette";
import { DirectoryToolbar, DirectoryToolbarSkeleton } from "@/components/ui/directory-toolbar";
import { WorkspaceManagement } from "@/components/workspace-management";
import { NodesSkeleton, NodesWorkspace } from "@/components/nodes-workspace";
import { NodePoolsSkeleton, NodePoolsWorkspace } from "@/components/node-pools-workspace";
import { ImageBuildersSkeleton, ImageBuildersWorkspace } from "@/components/image-builders-workspace";
import { TerminalSkeleton, TerminalWorkspace } from "@/components/terminal-workspace";
import { BuildTable } from "@/components/build-table";
import { BuildDetail } from "@/components/build-detail";
import { BuildWizard } from "@/components/build-wizard";
import { ReleaseCreateDialog } from "@/components/release-form";
import { ReleaseTable } from "@/components/release-table";
import { ReleaseDetail } from "@/components/release-detail";
import { ImageCatalog } from "@/components/image-catalog";
import { Dashboard, DashboardSkeleton } from "@/components/dashboard";
import { ProjectsSkeleton, ProjectsWorkspace } from "@/components/projects-workspace";
import { BuildDetailSkeleton, PageTitleSkeleton, ReleaseDetailSkeleton } from "@/components/workspace-skeletons";
import { Button } from "@/components/ui/button";
import {
  ArtifactTable,
  Empty,
  ErrorBox,
  Loading,
  PageTitle,
  SkeletonBlock,
  Status,
} from "@/components/common";
import { useRemote, cancelBusinessRequests } from "@/lib/api";
import { Link } from "@/lib/workspace";
import { projectFromPath, workspaceFromPath, projectPath, validWorkspaceRoute } from "@/lib/routes";
import type {
  WorkspaceContext,
  User,
  Project,
  Build,
  Artifact,
  ImageArtifact,
  Release,
} from "@/lib/types";
import { compareReleaseVersions, releaseDisplayStatus } from "@/lib/releases";

export function Console() {
  const pathname = usePathname();
  const workspace = workspaceFromPath(pathname);
  let path: string[];
  try {
    path = pathname.split("/").slice(3).filter(Boolean).map(decodeURIComponent);
  } catch {
    return null;
  }
  if (!workspace || !validWorkspaceRoute(path)) return null;
  if (path[0] === "projects" && path[2] === "releases" && path[3] === "new") return null;
  const project = projectFromPath(pathname);
  return (
    <Workspace
      key={`${workspace}/${project || ""}`}
      workspace={workspace}
      projectSlug={project}
    />
  );
}
function Workspace({
  workspace,
  projectSlug,
}: {
  workspace: string;
  projectSlug?: string;
}) {
  const { t } = useUI();
  const account = useAccount();
  const pathname = usePathname();
  const relative = pathname.replace(/^\/workspaces\/[^/]+/, "") || "/";
  const pieces = relative.split("/").filter(Boolean);
  const terminalPage = pieces[0] === "nodes" && pieces[2] === "terminal";
  const settingsPage = (projectSlug ? pieces[2] : pieces[0]) === "settings";
  const context = useRemote<WorkspaceContext>(
    account.data ? "/workspace" : null,
    5000,
  );
  const projects = useRemote<Project[]>(
    context.data && !terminalPage ? "/projects" : null,
    10000,
  );
  const detail = useRemote<Project>(
    context.data && projectSlug ? `/projects/by-slug/${projectSlug}` : null,
    5000,
  );
  const [mobile, setMobile] = useState(false);
  const [releaseCreatePath, setReleaseCreatePath] = useState<string>();
  const navigationRef = useRef<HTMLElement>(null);
  const space = `${workspace}/${projectSlug || ""}`;
  useEffect(() => () => cancelBusinessRequests(space), [space]);
  useEffect(() => {
    setMobile(false);
    setReleaseCreatePath(undefined);
  }, [pathname]);
  useLayoutEffect(() => {
    if (!mobile) return;
    const previous = document.activeElement as HTMLElement | null;
    const regions = Array.from(
      document.querySelectorAll<HTMLElement>(".workspace,.account-anchor"),
    );
    const overflow = document.body.style.overflow;
    regions.forEach((element) => (element.inert = true));
    document.body.style.overflow = "hidden";
    navigationRef.current?.querySelector<HTMLElement>("a,button")?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === "Escape") {
        event.preventDefault();
        setMobile(false);
      }
      if (event.key !== "Tab") return;
      const items = Array.from(
        navigationRef.current?.querySelectorAll<HTMLElement>(
          'a[href],button:not(:disabled),summary,input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex="0"]',
        ) || [],
      ).filter((element) => element.getClientRects().length);
      const first = items[0],
        last = items.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    const wide = window.matchMedia("(min-width: 1024px)");
    const resize = () => {
      if (wide.matches) setMobile(false);
    };
    window.addEventListener("keydown", key);
    wide.addEventListener("change", resize);
    return () => {
      regions.forEach((element) => (element.inert = false));
      document.body.style.overflow = overflow;
      window.removeEventListener("keydown", key);
      wide.removeEventListener("change", resize);
      previous?.focus();
    };
  }, [mobile]);
  const user: User | undefined =
    account.data && context.data
      ? {
          ...account.data,
          workspace_role: context.data.workspace.role,
          project_roles: context.data.project_roles,
          role: ["owner", "admin"].includes(context.data.workspace.role)
            ? "admin"
            : Object.values(context.data.project_roles).some(
                  (role) => role !== "viewer",
                )
              ? "operator"
              : "viewer",
        }
      : undefined;
  const project = detail.data;
  const base = projectSlug ? projectPath(projectSlug) : "";
  const readOnly = context.data?.workspace.status !== "active";
  const canCreateRelease = !!project && !!projects.data && !readOnly &&
    project.status === "active" && project.effective_role !== "viewer";
  const openReleaseCreate = canCreateRelease ? () => setReleaseCreatePath(pathname) : undefined;
  const workspaceError = account.error || context.error || projects.error || detail.error;
  const retryWorkspace = () => {
    void account.reload();
    void context.reload();
    void projects.reload();
    if (projectSlug) void detail.reload();
  };
  if (terminalPage) {
    const error = account.error || context.error;
    return <div className="terminal-page">
      <header className="terminal-page-header">
        <Link href="/workspaces" className="brand">
          <span className="brand-mark"><BrandMark /></span><span className="truncate">Artifactory</span>
        </Link>
        <HeaderTools />
      </header>
      <main className="terminal-page-content">
        <ErrorBox message={error} />
        {error && <Button variant="secondary" onClick={retryWorkspace}>{t("common.retry")}</Button>}
        {user ? <TerminalWorkspace key={pieces[1]} nodeId={pieces[1]} user={user} readOnly={readOnly} />
          : !error && <TerminalSkeleton />}
      </main>
    </div>;
  }
  return (
    <div className="app-shell workspace-shell">
      {mobile && (
        <button
          className="workspace-nav-dismiss"
          tabIndex={-1}
          aria-hidden="true"
          aria-label={t("navigation.close")}
          onClick={() => setMobile(false)}
        />
      )}
      <WorkspaceSidebar
        navigationRef={navigationRef}
        workspace={context.data?.workspace}
        project={project}
        workspaceAdmin={user?.role === "admin"}
        relativePath={relative}
        projects={projects.data || []}
        ready={!!user && (!projectSlug || !!project)}
        error={account.error || context.error || detail.error}
        onRetry={retryWorkspace}
        mobile={mobile}
        onClose={() => setMobile(false)}
      />
      <div className={settingsPage ? "workspace workspace-settings" : "workspace"}>
        <header className="workspace-topbar">
          <Button
            variant="ghost"
            size="icon"
            className="mobile-menu"
            aria-label={t("navigation.open")}
            aria-controls="workspace-navigation"
            aria-expanded={mobile}
            onClick={() => setMobile(!mobile)}
          >
            {mobile ? <X /> : <Menu />}
          </Button>
          <WorkspaceBreadcrumb
            workspace={context.data?.workspace}
            project={project}
            workspaceAdmin={user?.role === "admin"}
            relativePath={relative}
          />
          <HeaderTools workspace notification={account.data && <NotificationBell />}>
            {user && <CommandPalette workspaceName={context.data?.workspace.name} projects={projects.data || []} project={project} user={user} onCreateRelease={openReleaseCreate} />}
          </HeaderTools>
        </header>
        <main className={settingsPage ? "main settings-main" : "main"} id="workspace-content">
          <ErrorBox message={workspaceError} />
          {workspaceError && <div className="mb-5">
            <Button variant="secondary" onClick={retryWorkspace}>{t("common.retry")}</Button>
          </div>}
          {!user || !context.data || !projects.data || (projectSlug && !project) ? (
            workspaceError ? null : <WorkspaceContentSkeleton path={projectSlug ? pieces.slice(2) : pieces} project={!!projectSlug} />
          ) : (
            <>
              {(readOnly || (project && project.status !== "active")) && (
                <div className="workspace-state" role="status">
                  <Status
                    value={
                      readOnly ? context.data.workspace.status : project!.status
                    }
                  />
                  <p>{t("workspace.readOnly")}</p>
                  <Link
                    href={
                      project
                        ? `${base}/settings/lifecycle`
                        : "/settings/lifecycle"
                    }
                  >
                    {t("workspace.section_lifecycle")}
                    <ArrowRight size={14} />
                  </Link>
                </div>
              )}
              {project ? (
                <ProjectWorkspace
                  key={`${project.id}:${pieces[2] || "overview"}`}
                  project={project}
                  user={user}
                  context={context.data}
                  projects={projects.data || []}
                  pieces={pieces.slice(2)}
                  readOnly={readOnly || project.status !== "active"}
                  onCreateRelease={openReleaseCreate}
                  reload={async () => {
                    void context.reload();
                    void projects.reload();
                    await detail.reload();
                  }}
                />
              ) : pieces[0] === "nodes" ? (
                <NodesWorkspace user={user} readOnly={readOnly} />
              ) : pieces[0] === "pools" ? (
                <NodePoolsWorkspace user={user} readOnly={readOnly} />
              ) : pieces[0] === "image-builders" ? (
                <ImageBuildersWorkspace />
              ) : pieces[0] === "settings" ? (
                <WorkspaceManagement
                  context={context.data}
                  user={user}
                  projects={projects.data}
                  section={pieces[1]}
                  reload={async () => {
                    await Promise.all([context.reload(), projects.reload()]);
                  }}
                />
              ) : pieces[0] === "projects" ? (
                <ProjectsWorkspace
                  context={context.data}
                  user={user}
                  projects={projects.data}
                  reload={projects.reload}
                />
              ) : (
                <>
                  <PageTitle title={context.data.workspace.name} />
                  <Dashboard />
                </>
              )}
            </>
          )}
        </main>
      </div>
      {project && canCreateRelease && releaseCreatePath === pathname && (
        <ReleaseCreateDialog project={project} onClose={() => setReleaseCreatePath(undefined)} />
      )}
    </div>
  );
}

function WorkspaceContentSkeleton({ path, project }: { path: string[]; project: boolean }) {
  const [section, item, resource] = path;
  if (project && ((section === "builds" && item) || (section === "releases" && resource === "builds"))) {
    return <BuildDetailSkeleton />;
  }
  if (project && section === "releases" && item) return <ReleaseDetailSkeleton />;

  let body;
  switch (section) {
    case "projects": return <div className="projects-directory">
      <PageTitleSkeleton action compact />
      <div className="project-feature" aria-hidden="true">
        <div className="project-feature-link">
          <SkeletonBlock className="w-20" />
          <div className="project-feature-copy">
            <SkeletonBlock className="h-5 w-36" /><SkeletonBlock className="my-1 w-3/5" />
          </div>
          <SkeletonBlock className="h-5 w-40" />
          <span />
        </div>
      </div>
      <div className="project-heading" aria-hidden="true"><SkeletonBlock className="w-20" /><SkeletonBlock className="h-9 w-20" /></div>
      <DirectoryToolbarSkeleton filters={2} views={false} />
      <ProjectsSkeleton />
    </div>;
    case "nodes": body = resource === "terminal" ? <TerminalSkeleton /> : <div className="devices-directory"><NodesSkeleton /></div>; break;
    case "pools": body = <div className="node-pools-directory"><NodePoolsSkeleton /></div>; break;
    case "image-builders": body = <ImageBuildersSkeleton />; break;
    case "releases": body = <section className="panel"><ReleaseTable /></section>; break;
    case "builds": body = <section className="panel"><BuildTable /></section>; break;
    case "artifacts": body = <section className="panel"><ArtifactTable /></section>; break;
    case "images": body = <section className="panel"><ImageCatalog /></section>; break;
    case "settings":
      body = <div className="management-content settings-workspace">
        <section className="panel management-section settings-editor">
          <div className="settings-editor-heading"><SkeletonBlock className="h-4 w-32" /></div>
          <Loading variant={["general", "resources", "lifecycle"].includes(item || "general") ? "form" : "list"} />
        </section>
      </div>;
      break;
    default: body = <div className="dashboard"><DashboardSkeleton /></div>;
  }
  const directory = ["nodes", "pools", "image-builders", "releases", "builds", "artifacts", "images"].includes(section) && resource !== "terminal";
  const views = ["nodes", "pools"].includes(section);
  const filterCounts: Record<string, number> = { nodes: 3, builds: 2, releases: 2, artifacts: 1, images: 1 };
  return <>
    <PageTitleSkeleton action={directory && (!project || section === "releases")} compact={(project && directory) || !section} />
    {directory && <>
      <DirectoryToolbarSkeleton filters={filterCounts[section] ?? 0} views={views} />
      <p className="directory-count" aria-hidden="true" />
    </>}
    {body}
  </>;
}


const historySize = 20;
type HistoryPage = { items: Build[] | Artifact[] | ImageArtifact[]; total: number; statuses: string[] };

function ProjectWorkspace({
  project,
  user,
  context,
  projects,
  pieces,
  readOnly,
  onCreateRelease,
  reload,
}: {
  project: Project;
  user: User;
  context: WorkspaceContext;
  projects: Project[];
  pieces: string[];
  readOnly: boolean;
  onCreateRelease?: () => void;
  reload: () => Promise<void>;
}) {
  const { t, number } = useUI();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [order, setOrder] = useState("newest");
  const [buildReleaseId, setBuildReleaseId] = useState<string>();
  const column = pieces[0] || "overview";
  const releaseList = column === "releases" && !pieces[1];
  const [page, setPage] = useState(0);
  const [search, setSearch] = useState("");
  const [buildStatuses, setBuildStatuses] = useState<string[]>([]);
  const directory = !pieces[1] && ["builds", "artifacts", "images"].includes(column);
  useEffect(() => {
    if (!directory || search === query.trim()) return;
    const timer = window.setTimeout(() => { setSearch(query.trim()); setPage(0); }, 250);
    return () => window.clearTimeout(timer);
  }, [directory, query, search]);
  const params = new URLSearchParams({
    project_id: project.id, limit: String(historySize), offset: String(page * historySize), order,
  });
  if (search) params.set("q", search);
  if (status && column === "builds") params.set("status", status);
  const history = useRemote<HistoryPage>(
    directory ? `/${column}?${params}` : null, column === "builds" ? 5000 : 10000,
  );
  const pages = Math.max(1, Math.ceil((history.data?.total ?? 0) / historySize));
  useEffect(() => {
    if (!history.data) return;
    if (page >= pages) setPage(pages - 1);
    if (column === "builds") setBuildStatuses(history.data.statuses);
  }, [column, history.data, page, pages]);
  const releases = useRemote<Release[]>(
    releaseList ? `/releases?project_id=${project.id}` : null,
    buildReleaseId ? 3000 : 10000,
  );

  useEffect(() => {
    if (!releaseList) setBuildReleaseId(undefined);
  }, [releaseList]);
  if (column === "settings")
    return (
      <WorkspaceManagement
        project={project}
        user={user}
        context={context}
        projects={projects}
        section={pieces[1]}
        reload={reload}
      />
    );
  if (column === "builds" && pieces[1])
    return <BuildDetail key={pieces[1]} projectSlug={project.slug} number={Number(pieces[1])} user={user} readOnly={readOnly} />;
  if (column === "releases" && pieces[1] && pieces[2] === "builds")
    return <BuildDetail key={pieces[3]} projectSlug={project.slug} number={Number(pieces[3])} releaseId={pieces[1]} user={user} readOnly={readOnly} />;
  if (column === "releases" && pieces[1])
    return <ReleaseDetail key={pieces[1]} id={pieces[1]} project={project} readOnly={readOnly} />;
  const matches = (...values: (string | null | undefined)[]) =>
    values.some((value) => value?.toLowerCase().includes(query.toLowerCase()));
  const visibleReleases = releases.data?.filter(release => (!status || releaseDisplayStatus(release.status) === status) && matches(release.version, release.notes)).sort((a,b) => compareReleaseVersions(b.version,a.version) * (order === "newest" ? 1 : -1));
  const statusOptions = releaseList ? ["pre_release", "release"] : Array.from(new Set([...buildStatuses, status].filter(Boolean)));
  const canStartBuild = !readOnly && (project.effective_role === "admin" || project.effective_role === "operator");
  const buildRelease = releases.data?.find(release => release.id === buildReleaseId);
  const listRequest = releaseList ? releases : history;
  const resultCount = releaseList ? visibleReleases?.length : history.data?.total;
  return (
    <>
      <PageTitle
        title={column === "overview" ? project.name : t(`navigation.${column}`)}
        titleAccessory={column === "overview" ? <ProjectNotificationFollow key={project.id} projectId={project.id} /> : undefined}
        description={column === "overview" ? (
          <span className="project-identity-strip">
            <span title={project.repository_url}><GitBranch size={14} aria-hidden="true" />{project.repository_url}</span>
            <span>{project.slug}</span>
            <span>{t("projects.signingCount", { count: project.signing_profiles.length })}</span>
          </span>
        ) : project.name}
      >
        {onCreateRelease && ["overview", "releases"].includes(column) && (
          <Button aria-haspopup="dialog" onClick={onCreateRelease}>
            <Plus aria-hidden="true" />
            {t("releaseFlow.create")}
          </Button>
        )}
      </PageTitle>
      {column === "overview" ? (
        <Dashboard project={project} />
      ) : (
        <>
          <DirectoryToolbar query={query} onQueryChange={setQuery}
            searchLabel={t("search.label")} placeholder={t("search.placeholder")}>
            {["builds","releases"].includes(column) && <Select aria-label={t("redesign.filterStatus")} value={status} onChange={event => { setStatus(event.target.value); setPage(0); }}>
              <option value="">{t("redesign.allStatus")}</option>
              {statusOptions.map(value => <option key={value} value={value}>{t("status." + value)}</option>)}
            </Select>}
            <Select aria-label={t("redesign.order")} value={order} onChange={event => { setOrder(event.target.value); setPage(0); }}>
              <option value="newest">{t(column === "releases" ? "releaseFlow.versionDescending" : "redesign.newest")}</option><option value="oldest">{t(column === "releases" ? "releaseFlow.versionAscending" : "redesign.oldest")}</option>
            </Select>
          </DirectoryToolbar>
          <p className="directory-count" role="status">
            {resultCount !== undefined && t("redesign.results", { count: number(resultCount) })}
          </p>
          <ErrorBox message={listRequest.error} />
          <section className="panel">
            {listRequest.error && !listRequest.data ? <Button variant="secondary" className="m-4" onClick={() => void listRequest.reload()}>{t("common.retry")}</Button> :
              column === "builds" ? <BuildTable builds={history.data?.items as Build[] | undefined} /> :
              column === "artifacts" ? <ArtifactTable artifacts={history.data?.items as Artifact[] | undefined} /> :
              column === "images" ? <ImageCatalog images={history.data?.items as ImageArtifact[] | undefined} /> :
              <ReleaseTable releases={visibleReleases} onStartBuild={canStartBuild ? setBuildReleaseId : undefined} />}
          </section>
          {directory && pages > 1 && <nav className="project-pagination" aria-label={t("redesign.historyPages")}>
            <Button variant="secondary" disabled={page === 0} onClick={() => setPage(page - 1)}>{t("common.previous")}</Button>
            <span>{t("projectDirectory.page", { page: number(page + 1), total: number(pages) })}</span>
            <Button variant="secondary" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>{t("common.next")}</Button>
          </nav>}
          {releaseList && buildRelease && (
            <BuildWizard key={buildRelease.id} release={buildRelease} project={project} canBuild={canStartBuild}
              onClose={() => setBuildReleaseId(undefined)} />
          )}
        </>
      )}
    </>
  );
}
