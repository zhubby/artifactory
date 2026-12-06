/**
 * [INPUT]: 依赖工作空间标识、导航边界、项目索引与入口范围数据。
 * [OUTPUT]: 导出业务与设置共用的分组侧栏、范围命令和面包屑。
 * [POS]: 对齐生产工作空间和项目层级；由 app.js 组合导航外壳。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { projects, builds } from './data.js';
import { getWorkspaces, getWorkspaceProjects } from './entry-data.js';
import { icon, esc, pageHeader, panel, empty, btn } from './ui.js';

export function projectContext(route, state) {
    if (!['project', 'project-settings', 'release', 'build'].includes(route)) return null;
    const build = route === 'build' && builds.find(row => row[0] === `#${state.selectedBuild}`);
    const name = build?.[1] || (route === 'build' && state.selectedBuild === '1049' ? state.createdBuild?.project : null);
    const scoped = getWorkspaceProjects(state);
    return scoped.find(project => name ? project.name === name : project.id === state.projectId) || (!state.projectId && !name ? scoped[0] : null);
}

export function entryNavigation(route, state) {
    return navigationGroups(state, projectContext(route, state));
}

const workspaceAdmin = state => ['所有者', '管理员'].includes(getWorkspaces(state).find(item => item.id === state.workspaceId)?.role || '所有者');
function navigationGroups(state, project) {
    const base = project ? `project-settings/${project.id}` : 'settings';
    const rows = values => values.map(([id, glyph, label]) => [`${base}/${id}`, glyph, label]);
    const basics = rows([['general','settings','基本信息'],['members','users','成员与邀请']]);
    const danger = { group: '危险操作', items: rows([['lifecycle','folder','归档与删除']]) };
    if (project) {
        const path = `project/${project.id}`;
        return [
            { group: '项目', items: [[path, 'grid', '项目概览']] },
            { group: '构建与交付', items: [[`${path}/builds`, 'play', '构建'], [`${path}/releases`, 'layers', '版本'], [`${path}/artifacts`, 'box', '制品']] },
            { group: '项目管理', items: basics },
            { group: '配置与集成', items: rows([['resources','monitor','资源'],['credentials','key','凭据'],['signing','shield','签名默认值'],['integrations','external','通知集成']]) },
            danger,
        ];
    }
    const admin = workspaceAdmin(state);
    const groups = [
        { group: '工作空间', items: [['overview', 'grid', '概览'], ['projects', 'folder', '项目']] },
        { group: '构建基础设施', items: [['nodes', 'monitor', '原生节点'], ['pools', 'server', '节点池']] },
    ];
    if (admin) {
        groups[1].items.push(...rows([['ai','spark','智能体供应商'],['emissary','refresh','Emissary']]));
        groups.push(
            { group: '工作空间管理', items: basics },
            { group: '交付与集成', items: rows([['signing','shield','签名管理'],['integrations','external','通知集成']]) },
        );
    }
    const tokens = ['tokens','key','访问令牌'];
    groups.push({ group: '访问与安全', items: rows(admin ? [['credentials','book','Git 凭据'], tokens, ['audit','shield','审计记录']] : [tokens]) });
    if (admin) groups.push(danger);
    return groups;
}

export function settingLabel(state, project, section) {
    const base = project ? `project-settings/${project.id}` : 'settings';
    return navigationGroups(state, project).flatMap(group => group.items).find(([id]) => id === `${base}/${section}`)?.[2];
}

export function settingsSection(state, project = null, requested) {
    return settingLabel(state, project, requested) ? requested : project || workspaceAdmin(state) ? 'general' : 'tokens';
}

export function entryCommands(route, state) {
    if (['tenants','notifications','verify','email-verify','unsubscribe'].includes(route)) return [{id:'tenants',glyph:'grid',label:'所有工作空间',group:'账户'}, {id:'notifications',glyph:'bell',label:'通知中心',group:'账户'}];
    const project = projectContext(route, state), scope = project ? state.projectSettings?.[project.id]?.name || project.name : state.workspace;
    const items = navigationGroups(state, project).flatMap(group => group.items).map(([id, glyph, label]) => ({ id, glyph, label, group: scope }));
    items.push(...getWorkspaceProjects(state).map(item => ({ id: `project/${item.id}`, glyph: 'folder', label: state.projectSettings?.[item.id]?.name || item.name, group: '当前工作空间的项目' })));
    if (project && !['archived','draining','deleting'].includes(state.demoLifecycle?.[`project:${project.id}`])) items.push({ id: `project/${project.id}/releases/new`, glyph: 'plus', label: '新建版本', group: scope });
    items.push({ id: 'projects', glyph: 'arrowLeft', label: '返回项目目录', group: state.workspace }, { id: 'tenants', glyph: 'grid', label: '所有工作空间', group: '账户' }, { id: 'notifications', glyph: 'bell', label: '通知中心', group: '账户' }, { id: 'design', glyph: 'book', label: '设计规范', group: 'Artifactory' });
    return items.filter((item, index) => items.findIndex(other => other.id === item.id) === index);
}

export function entryNavActive(id, value, route, state) {
    const p = projectContext(route, state);
    if (['settings', 'project-settings'].includes(route)) return id === `${route}${p ? `/${p.id}` : ''}/${p ? state.projectSettingsSection : state.managementSection}`;
    if (!p) return route === id || (['node', 'terminal'].includes(route) && id === 'nodes');
    const section = route === 'build' ? 'builds' : route === 'release' ? 'releases' : state.projectTab;
    const active = ['builds', 'releases', 'artifacts'].includes(section) ? `project/${p.id}/${section}` : `project/${p.id}`;
    return id === active;
}

export function entryScope(route, state) {
    const project = projectContext(route, state), workspace = getWorkspaces(state).find(w => state.workspaceId ? w.id === state.workspaceId : w.name === state.workspace);
    const name = (project && state.projectSettings?.[project.id]?.name) || project?.name || state.workspace || 'Orbital';
    const label = project ? '项目' : '工作空间';
    const back = project ? 'projects' : 'tenants', backLabel = project ? '返回工作空间' : '所有工作空间';
    return `<a class="entry-scope-back text-link" href="#${back}" data-route="${back}">${icon('arrowLeft', 14)}${backLabel}</a><button type="button" class="workspace-switch" data-action="${project ? 'entry-switch-project' : 'workspace'}" title="${esc(name)} · 切换${label}"><span class="avatar ${project?.color || workspace?.color || 'blue'}">${esc(project?.initial || workspace?.initial || name[0])}</span><span><strong>${esc(name)}</strong><small>${label}${project ? ` · ${esc(state.workspace)}` : ` · ${esc(workspace?.role || '所有者')}`}</small></span>${icon('down', 15)}</button>`;
}

export function entryBreadcrumb(route, state, title) {
    const p = projectContext(route, state), parts = [`<a href="#tenants" data-route="tenants" class="crumb-tenant">${esc(state.workspace)}</a>`];
    if (p) parts.push(`<a href="#project/${esc(p.id)}" data-route="project/${esc(p.id)}" data-project="${esc(p.id)}">${esc(state.projectSettings?.[p.id]?.name || p.name)}</a>`);
    if (route === 'build') {
        const record = builds.find(row => row[0] === `#${state.selectedBuild}`), version = record?.[2] || state.createdBuild?.version;
        if (version && p) parts.push(`<a href="#release/${esc(version)}/${esc(p.id)}" data-route="release/${esc(version)}/${esc(p.id)}" data-project="${esc(p.id)}" data-release="${esc(version)}">${esc(version)}</a>`);
        parts.push(`<strong>#${esc(state.selectedBuild || '1048')}</strong>`);
    } else if (route === 'release') parts.push(`<strong>${esc(state.selectedRelease || '2.4.0')}</strong>`);
    else if (['settings','project-settings'].includes(route)) { const section = p ? state.projectSettingsSection : state.managementSection; parts.push(`<strong>${esc(settingLabel(state, p, section) || '设置')}</strong>`); }
    else parts.push(`<strong>${esc(route === 'project' ? ({ releases: '版本', builds: '构建记录', artifacts: '制品' }[state.projectTab] || title || '工作台') : title || '工作台')}</strong>`);
    return parts.join(`<span aria-hidden="true">${icon('chevron', 12)}</span>`);
}

export function projectChoices(state) {
    return getWorkspaceProjects(state).map(p => `<button class="workspace-switch" data-action="entry-choose-project" data-project="${esc(p.id)}" style="margin:0"><span class="avatar ${p.color}">${esc(p.initial)}</span><span><strong>${esc(state.projectSettings?.[p.id]?.name || p.name)}</strong><small>${esc(p.repo)}</small></span>${icon('arrow', 17)}</button>`).join('');
}

/* --- 非演示资源范围保留空状态，不借用 Orbital 快照 --- */
export function scopedEmpty(route, state) {
    const scoped = getWorkspaceProjects(state);
    if (['project-settings', 'release', 'build'].includes(route) && !projectContext(route, state)) return pageHeader('PROJECT / UNAVAILABLE', '这个对象不在当前工作空间。', '返回项目目录，选择有权访问的项目。') + panel(empty('对象不可用', '工作空间之间的项目与构建保持隔离。', btn('返回项目目录', '', 'primary', 'folder', 'data-route="projects"')));
    if ((state.workspaceId || getWorkspaces(state).find(w => w.name === state.workspace)?.id) === 'orbital') return '';
    const names = { overview: '工作空间概览', nodes: '共享设备', node: '共享设备', terminal: '设备终端', pools: '构建池', builds: '构建记录', releases: '版本记录', artifacts: '制品', registry: '镜像仓库', observability: '观测' };
    if (!names[route]) return '';
    const label = names[route];
    return pageHeader('WORKSPACE / ' + route.toUpperCase(), route === 'overview' ? esc(state.workspace) : label, route === 'overview' ? `当前工作空间共有 ${scoped.length} 个项目。` : `${esc(state.workspace)} · 当前工作空间`) + panel(empty(route === 'overview' ? '下一次交付，从项目开始。' : `尚无${label}演示记录`, '此工作空间尚未提供此类数据。', btn(scoped.length ? '查看项目' : '连接第一个项目', scoped.length ? '' : 'new-project', 'primary', 'folder', scoped.length ? 'data-route="projects"' : '')));
}
