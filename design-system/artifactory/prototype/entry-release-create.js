/**
 * [INPUT]: 依赖项目授权快照、版本草稿与共享弹窗接口。
 * [OUTPUT]: 提供版本创建弹窗、SemVer 校验与未保存保护。
 * [POS]: 项目版本入口；版本和说明归属 Release，构建字段独立。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import * as U from './ui.js';
import { getWorkspaceProjects, getProjectDrafts, saveEntryRelease } from './entry-data.js';
const { esc, icon, btn, field } = U;
const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const getProject = state => getWorkspaceProjects(state).find(project => project.id === state.projectId);
const formDraft = (state, projectId) => state.releaseCreateDrafts?.[projectId] || { version: '', notes: '' };
const writable = (state, project) =>
    (state.demoLifecycle?.[`project:${project.id}`] || 'active') === 'active' &&
    (state.demoLifecycle?.[`workspace:${state.workspaceId || 'orbital'}`] || 'active') === 'active';
export function validateReleaseCreate(state, projectId, version) {
    const project = getWorkspaceProjects(state).find(item => item.id === projectId);
    if (!project) return '此项目不在当前工作空间。';
    const existing = [project.version, ...(projectId === 'orbital' ? ['2.4.0', '2.3.9', '2.3.8', '2.3.1', '2.3.0', '2.3.0-rc.1'] : []), ...getProjectDrafts(state, projectId).map(release => release.version)];
    if (version.length > 100 || !semver.test(version)) return '请输入有效的 SemVer，例如 2.5.0 或 2.5.0-rc.1。';
    if (existing.includes(version)) return '此版本已存在。版本号不能重复使用。';
    return '';
}
function openReleaseCreate(state, api) {
    const project = getProject(state);
    if (!project || !writable(state, project)) {
        api.notify('当前项目不可创建版本。', true);
        return;
    }
    const draft = formDraft(state, project.id);
    const version = field('版本号', `<input class="input mono" name="version" value="${esc(draft.version)}" placeholder="例如 2.5.0 或 2.5.0-rc.1" required maxlength="100" aria-describedby="release-create-error">`);
    const notes = field('版本说明', `<textarea class="input" name="notes" rows="5">${esc(draft.notes)}</textarea>`);
    const footer = btn('取消', 'close-modal', 'ghost') + `<button type="submit" class="btn primary" form="release-create-form">${icon('plus', 16)}创建版本</button>`;
    api.showModal('release-create', '新建版本', `<form id="release-create-form" data-form="release-create">${version}${notes}<p id="release-create-error" class="field-error" role="alert"></p></form>`, footer, { description: esc(state.projectSettings?.[project.id]?.name || project.name) });
    const form = document.getElementById('release-create-form');
    form.addEventListener('input', () => {
        state.releaseCreateDrafts ||= {};
        state.releaseCreateDrafts[project.id] = { version: form.elements.version.value, notes: form.elements.notes.value, dirty: true };
        form.querySelector('#release-create-error').textContent = '';
        api.persist();
    });
    queueMicrotask(() => form.elements.version.focus());
}

export function releaseDraftDirty(state) {
    return !!formDraft(state, state.projectId).dirty;
}

export function handleReleaseCreateClose(modal, state, api) {
    if (modal === 'release-create-discard') {
        openReleaseCreate(state, api);
        return true;
    }
    if (modal !== 'release-create' || !releaseDraftDirty(state)) return false;
    api.showModal('release-create-discard', '放弃版本草稿？', '<p>关闭后将丢弃版本号和版本说明。</p>',
        btn('继续编辑', 'new-release', 'secondary') + btn('放弃草稿', 'release-create-discard', 'danger'));
    return true;
}

export function handleReleaseCreateAction(name, state, api) {
    if (name === 'new-release') {
        openReleaseCreate(state, api);
        return true;
    }
    if (name === 'release-create-discard') {
        delete state.releaseCreateDrafts?.[state.projectId];
        api.persist();
        api.closeModal(true);
        return true;
    }
    return false;
}
export function handleReleaseCreateSubmit(id, values, state, api, form) {
    if (id !== 'release-create') return false;
    const project = getProject(state), version = String(values.get('version') || ''), notes = String(values.get('notes') || '');
    if (!project) return true;
    const error = writable(state, project) ? validateReleaseCreate(state, project.id, version) : '当前范围只读，不能创建版本。';
    if (error) { form.querySelector('#release-create-error').textContent = error; form.elements.version.focus(); return true; }
    saveEntryRelease(state, project.id, version, notes);
    state.releaseVersion = version; state.releaseProjectId = project.id; state.selectedRelease = version; state.releaseNotes = notes;
    if (state.releaseCreateDrafts) delete state.releaseCreateDrafts[project.id];
    api.persist();
    api.go(`release/${version}/${project.id}`);
    api.notify(`演示版本 ${version} 已创建。`);
    return true;
}
