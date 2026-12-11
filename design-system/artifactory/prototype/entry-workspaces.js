/**
 * [INPUT]: 依赖 ui.js 的语义组件与 entry-data.js 的空间项目索引。
 * [OUTPUT]: 导出 renderWorkspaces，呈现工作空间检索、创建入口与目录。
 * [POS]: 独立账户大厅；只派发动作，不修改空间或登录状态。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { icon, btn, esc } from './ui.js';
import { getWorkspaces } from './entry-data.js';
import { renderHeaderTools } from './entry-header.js';

const enterWorkspace = (workspace, label = '进入工作空间') => btn(label, 'choose-workspace', 'secondary', 'arrow', `data-name="${esc(workspace.name)}" data-workspace="${esc(workspace.id)}"`);

function workspaceCard(workspace) {
    return `<article class="et-workspace-card content-surface">
        <div class="et-card-top"><div class="et-space-avatar ${esc(workspace.color)}">${esc(workspace.initial)}</div></div>
        <div class="et-card-copy"><h3>${esc(workspace.name)}</h3></div>
        <div class="et-card-domain">${icon('folder', 14)}<span>/workspaces/${esc(workspace.id)}/projects</span></div>
        <div class="et-card-bottom">${enterWorkspace(workspace, '进入空间')}</div>
    </article>`;
}

export function renderWorkspaces(state) {
    const workspaces = getWorkspaces(state);
    const query = (state.workspaceQuery || '').trim().toLowerCase();
    const filtered = workspaces.filter(workspace => `${workspace.name} ${workspace.id}`.toLowerCase().includes(query));
    return `<main id="main" class="et-page" tabindex="-1">
        <header class="et-topbar">
            <a class="et-brand" href="#workspaces" data-route="workspaces" title="工作空间大厅"><img src="assets/brand.svg" alt=""><span>Artifactory</span></a>
            <div class="et-topbar-right">${renderHeaderTools(state)}</div>
        </header>
        <div class="et-body">
            <section class="page-heading" aria-labelledby="et-title"><div><h1 id="et-title">工作空间</h1><p>选择一个工作空间以继续。</p></div><div class="page-actions">${btn('创建工作空间', 'new-workspace', 'primary', 'plus')}</div></section>
            <section class="et-directory" aria-labelledby="et-directory-title"><div class="et-directory-head"><div class="et-directory-title"><h2 id="et-directory-title">你的工作空间</h2><span>${workspaces.length.toString().padStart(2, '0')}</span></div><div class="et-search" role="search">${icon('search', 18)}<label class="sr-only" for="et-workspace-search">搜索工作空间</label><input id="et-workspace-search" type="search" data-entry-workspace-search value="${esc(state.workspaceQuery || '')}" placeholder="查找工作空间" autocomplete="off">${query ? '<button type="button" class="et-clear" data-action="entry-clear-workspaces" aria-label="清除空间搜索">'+icon('close', 16)+'</button>' : ''}</div></div>
                <div class="et-workspace-grid">${filtered.map(workspaceCard).join('')}</div>
                ${!filtered.length ? `<div class="et-empty content-surface"><span class="et-empty-symbol">${icon('search', 26)}</span><h3>没有找到这个工作空间</h3><p>试试团队名称，或清除搜索查看全部空间。</p>${btn('清除搜索', 'entry-clear-workspaces', 'secondary', 'refresh')}</div>` : ''}
            </section>
            <div class="et-join-prompt"><span>${icon('users', 18)}已有团队发来邀请？请打开团队发送的邀请链接。</span></div>
            <footer class="et-footer"><span>ARTIFACTORY / DESIGN PROTOTYPE</span></footer>
        </div>
    </main>`;
}
