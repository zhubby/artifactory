/**
 * [INPUT]: 依赖工作空间授权项目快照、项目接入向导和共享控件。
 * [OUTPUT]: 提供搜索、筛选和排序后的项目分页。列表与卡片共用当前页。
 * [POS]: Console 的工作空间入口。最近活动来自授权项目快照。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useRef, useState } from "react";
import { ArrowRight, ArrowUpRight, FolderGit2, GitBranch, Plus, Settings2 } from "lucide-react";
import { useUI } from "@/components/providers";
import { ProjectForm } from "@/components/forms";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { DirectoryToolbar, type DirectoryView } from "@/components/ui/directory-toolbar";
import { Empty, Loading, PageTitle, SkeletonBlock, Status } from "@/components/common";
import { Link } from "@/lib/workspace";
import { projectPath } from "@/lib/routes";
import type { Project, WorkspaceContext, User } from "@/lib/types";

const PAGE_SIZE = 12;

export function ProjectsSkeleton({ view = "list" }: { view?: DirectoryView }) {
  return <Loading>
    <div className={`project-grid ${view === "list" ? "is-list" : ""}`}>
      {[0, 1, 2].map(row => <article key={row} className="project-card">
        <div className="project-card-identity">
          <SkeletonBlock className="project-glyph" />
          <div className="project-card-copy flex-1">
            <SkeletonBlock className="w-20" />
            <SkeletonBlock className="my-1.5 h-4 w-3/5" />
            <SkeletonBlock className="w-4/5" />
          </div>
        </div>
        <div className="project-card-latest">
          <SkeletonBlock className="size-4 rounded-full" />
          <SkeletonBlock className="w-20" />
        </div>
        <footer><SkeletonBlock className="w-16" /><SkeletonBlock className="size-8" /></footer>
      </article>)}
    </div>
  </Loading>;
}

export function ProjectsWorkspace({ context, user, projects, reload }: {
  context: WorkspaceContext; user: User; projects?: Project[]; reload: () => Promise<void>;
}) {
  const { t, date, number } = useUI();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [sort, setSort] = useState("recent");
  const [view, setView] = useState<DirectoryView>("list");
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const listHeading = useRef<HTMLHeadingElement>(null);
  const canCreate = user.role === "admin" && context.workspace.status === "active";
  const needle = query.trim().toLowerCase();
  const filtered = projects?.filter(project =>
    `${project.name} ${project.slug} ${project.repository_url}`.toLowerCase().includes(needle) &&
    (filter === "all" || project.status === filter),
  ).toSorted((a, b) => sort === "name" ? a.name.localeCompare(b.name) :
    (Date.parse(b.last_build?.created_at || "") || 0) - (Date.parse(a.last_build?.created_at || "") || 0));
  const pageCount = Math.max(1, Math.ceil((filtered?.length ?? 0) / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  if (filtered && page !== currentPage) setPage(currentPage);
  const start = (currentPage - 1) * PAGE_SIZE;
  const pageProjects = filtered?.slice(start, start + PAGE_SIZE);
  const resultCount = filtered && (pageCount > 1
    ? t("projectDirectory.resultRange", {
      from: number(start + 1),
      to: number(Math.min(start + PAGE_SIZE, filtered.length)),
      total: number(filtered.length),
    })
    : t("projectDirectory.results", { count: number(filtered.length) }));
  const recent = projects?.filter(project => project.last_build).toSorted((a, b) =>
    Date.parse(b.last_build!.created_at) - Date.parse(a.last_build!.created_at))[0];

  function goToPage(nextPage: number) {
    setPage(nextPage);
    listHeading.current?.scrollIntoView({ block: "start" });
    listHeading.current?.focus({ preventScroll: true });
  }

  return <div className="projects-directory">
    <PageTitle eyebrow={context.workspace.name} title={t("navigation.projects")} description={t("projectDirectory.description")}>
      {canCreate && <Button aria-haspopup="dialog" onClick={() => setCreating(true)}><Plus aria-hidden="true" />{t("projects.add")}</Button>}
    </PageTitle>
    <div className="project-summary">
      <span><strong>{projects ? number(projects.length) : "—"}</strong>{t("projectDirectory.projectCount")}</span>
      <span><strong>{projects ? number(projects.reduce((sum, project) => sum + project.build_count, 0)) : "—"}</strong>{t("projectDirectory.buildCount")}</span>
    </div>
    {recent && <section className="project-feature panel" aria-label={t("projectDirectory.latestActivity")}>
      <div className="project-feature-copy"><p className="eyebrow">{t("projectDirectory.latestActivity")}</p>
        <h2 className="truncate"><Link href={projectPath(recent.slug)} title={recent.name}>{recent.name}</Link></h2>
        <p className="project-feature-repo" title={recent.repository_url}>
          <GitBranch size={16} aria-hidden="true" /><span>{recent.repository_url}</span>
        </p>
        <div className="project-feature-facts"><Status value={recent.last_build!.status} /><span>#{recent.last_build!.number}</span><time>{date(recent.last_build!.created_at)}</time></div>
        <Link className="project-continue" href={projectPath(recent.slug)}>{t("projectDirectory.continue")}<ArrowRight size={16} aria-hidden="true" /></Link>
      </div>
    </section>}
    <div className="workspace-section-heading project-heading"><h2 ref={listHeading} tabIndex={-1}>{t("workspace.allProjects")}</h2></div>
    <DirectoryToolbar query={query} onQueryChange={value => { setQuery(value); setPage(1); }} searchLabel={t("workspace.searchProject")}
      view={view} onViewChange={setView}>
      <Select value={filter} onChange={event => { setFilter(event.target.value); setPage(1); }} aria-label={t("projectDirectory.filter")}><option value="all">{t("projectDirectory.all")}</option><option value="active">{t("lifecycle.active")}</option><option value="archived">{t("lifecycle.archived")}</option><option value="deleting">{t("lifecycle.deleting")}</option></Select>
      <Select value={sort} onChange={event => { setSort(event.target.value); setPage(1); }} aria-label={t("projectDirectory.sort")}><option value="recent">{t("projectDirectory.recent")}</option><option value="name">{t("projectDirectory.name")}</option></Select>
    </DirectoryToolbar>
    <p className="directory-count" role="status">{resultCount}</p>
    {!pageProjects ? <ProjectsSkeleton view={view} /> : !pageProjects.length ? <section className="panel"><Empty title={projects?.length ? t("workspace.noResults") : t(user.role === "admin" ? "projects.first" : "workspaces.noProjects")} detail={projects?.length ? t("workspace.trySearch") : t(user.role === "admin" ? "projects.firstDetail" : "workspaces.requestAccess")} />{(needle || filter !== "all") && <div className="directory-empty-action"><Button variant="secondary" onClick={() => { setQuery(""); setFilter("all"); setPage(1); }}>{t("projectDirectory.clear")}</Button></div>}</section> :
      <div className={`project-grid ${view === "list" ? "is-list" : ""}`}>{pageProjects.map(project => <article className="project-card" key={project.id}>
        <div className="project-card-identity">
          <span className="project-glyph"><FolderGit2 size={24} aria-hidden="true" /></span>
          <div className="project-card-copy">
            <span className="project-slug" title={project.slug}>{project.slug}</span>
            <h2><Link className="project-card-title" href={projectPath(project.slug)} title={project.name}><span className="truncate">{project.name}</span><ArrowUpRight aria-hidden="true" /></Link></h2>
            <p className="project-card-repository" title={project.repository_url}><GitBranch size={15} aria-hidden="true" /><span>{project.repository_url}</span></p>
          </div>
        </div>
        <div className="project-card-latest">
          {project.status !== "active" ? <Status small value={project.status} />
            : project.last_build && <Status small value={project.last_build.status} />}
          <span className="truncate">{project.last_build ? `#${project.last_build.number} · ${date(project.last_build.created_at)}` : t("projects.noBuilds")}</span>
        </div>
        <footer><span className="project-card-count"><span>{t("projectDirectory.buildCount")}</span><strong>{number(project.build_count)}</strong></span>
          <div>{project.effective_role === "admin" && <Link href={projectPath(project.slug) + "/settings"} className="project-settings" aria-label={t("projects.settingsNamed", { name: project.name })}><Settings2 size={18} aria-hidden="true" /></Link>}<Link href={projectPath(project.slug)} className="project-enter" aria-label={t("projectDirectory.enter", { name: project.name })}><ArrowRight size={19} aria-hidden="true" /></Link></div></footer>
      </article>)}</div>}
    {pageCount > 1 && <nav className="project-pagination" aria-label={t("projectDirectory.pagination")}>
      <Button variant="secondary" disabled={currentPage === 1} onClick={() => goToPage(currentPage - 1)}>{t("common.previous")}</Button>
      <span>{t("projectDirectory.page", { page: number(currentPage), total: number(pageCount) })}</span>
      <Button variant="secondary" disabled={currentPage === pageCount} onClick={() => goToPage(currentPage + 1)}>{t("common.next")}</Button>
    </nav>}
    <Link className="project-switch" href="/workspaces">{t("workspace.switchWorkspace")}<ArrowRight size={16} aria-hidden="true" /></Link>
    {creating && <ProjectForm onCancel={() => setCreating(false)} done={() => { setCreating(false); void reload(); }} />}
  </div>;
}
