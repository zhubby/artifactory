/**
 * [INPUT]: 依赖入口、账户、管理、完整窗口视图与组件目录。
 * [OUTPUT]: 导出页面分发、范围概览、真实设置结构与设计系统。
 * [POS]: 产品入口视图；认证提供主地标，业务动作由 app.js 接收。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import * as U from './ui.js';
import { renderCatalog } from './catalog.js';
import { projects, builds } from './data.js';
import { renderAuth } from './entry-auth.js';
import { renderNotificationPage } from './entry-notifications.js';
import { renderEmailConfirmation } from './entry-email.js';
import { renderManagement } from './entry-management.js';
import { renderDashboard } from './entry-dashboard.js';
import { renderInvitation } from './entry-invitation.js';
import { renderWorkspaces } from './entry-workspaces.js';
import { renderProjectList, renderProject } from './entry-projects.js';
const { icon, btn, link, panel, badge, avatar, metric, pageHeader, sectionTitle, table, kv, esc, field, input } = U;
const buildLink = (label, build) => {
    const id = build[0].slice(1), project = projects.find(p => p.name === build[1]);
    return `<a class="text-link" href="#build/${id}" data-route="build/${id}" data-build="${id}" data-project="${project?.id || ''}">${label}</a>`;
};
const releaseLink = (label, project) => `<a class="text-link" href="#release/${project.version}" data-route="release/${project.version}" data-release="${project.version}" data-project="${project.id}">${label}</a>`;
function design() {
    const colors = [['background', '页面'], ['foreground', '正文'], ['card', '卡片'], ['muted', '次级背景'], ['primary', '主操作'], ['border', '边框']];
    return pageHeader('ARTIFACTORY', '设计系统', 'shadcn/ui New York · Neutral · Tailwind CSS 4', btn('切换明暗主题', 'theme', 'secondary', 'sun'))
        + panel(sectionTitle('语义配色') + '<div class="grid grid-cols-2 gap-4 sm:grid-cols-3 xl:grid-cols-6">'
            + colors.map(([token, label]) => '<div><div class="swatch" style="background:var(--' + token + ')"></div><div class="swatch-label">' + label + '<code>--' + token + '</code></div></div>').join('')
            + '</div>', 'mb')
        + renderCatalog();
}
function systemSettings(state) { const values = state.settingsValues || {}; return '<form data-form="settings">' + pageHeader('PLATFORM / SYSTEM', '为整个团队，保持运行。', '系统管理员视图 · 平台运行配置与设备公开入口', btn('保存系统配置', 'save-settings', 'primary', 'check')) + `<div class="stack"><div class="grid-3">${metric('平台版本', '0.2.5', '全部一方组件统一版本', 'neutral')}${metric('服务健康', '正常', '控制、网关与存储可用')}${metric('活动工作空间', '2', '按授权隔离工作空间', 'neutral')}</div><div class="grid-2">${panel(sectionTitle('设备公开入口') + field('连接地址', input('deviceEndpoint', values.deviceEndpoint ?? 'devices.orbital.example:443')) + `<p class="field-help">仅系统管理员修改公开地址。工作空间注册设备时使用此入口。</p>` + kv('连接身份', 'mTLS · 主动出站') + kv('安装版本', '0.2.5 · 固定签名包'))}${panel(sectionTitle('平台策略') + kv('公开注册', badge('已开启', 'success')) + kv('默认外发通知', badge('关闭', 'neutral')) + kv('正式交付', '不可变 SemVer') + kv('原生设备执行', '仅授权的可信项目') + kv('设备终端', '默认关闭 · 显式授权'))}</div>${panel(sectionTitle('运行组件') + table(['组件', '状态', '版本'], [['Control', badge('健康', 'success'), '0.2.5'], ['Gateway', badge('健康', 'success'), '0.2.5'], ['Planning', badge('健康', 'success'), '0.2.5'], ['Image Build', badge('健康', 'success'), '0.2.5'], ['Telemetry', badge('健康', 'success'), '0.2.5']]))}<div class="notice">${icon('shield', 22)}<p>此页为平台管理员的概念视图。实际产品由独立系统权限校验，工作空间管理员不自动获得此范围。</p></div></div></form>`; }
export function renderPage(route, state) { if (route === 'notifications') return renderNotificationPage(state);
    if (['email-verify', 'verify', 'unsubscribe'].includes(route)) return renderEmailConfirmation(route, state); if (route === 'system')
    return systemSettings(state); if (route === 'join')
    return renderInvitation(state); if (route === 'access')
    return pageHeader('403 / ACCESS REQUIRED', '这里需要一份授权。', '你的账户尚未获得此项目的访问权限。') + panel(U.empty('联系项目管理员', '请求访问后，再从原链接返回。现有工作空间仍可使用。', btn('返回工作空间', '', 'primary', 'arrowLeft', 'data-route="overview"'))); if (route === 'overview')
    return pageHeader('WORKSPACE / OVERVIEW', esc(state.workspace), '按授权范围展示完整窗口。项目、版本和构建保留各自身份。') + renderDashboard(state); if (route === 'projects')
    return renderProjectList(state); if (route === 'project')
    return renderProject(state); if (route === 'project-settings')
    return renderManagement(state, (() => { const project = projects.find(project => project.id === state.projectId); return project ? { ...project, name: state.projectSettings?.[project.id]?.name || project.name } : null; })()); if (route === 'design')
    return design(state); if (['login', 'register'].includes(route))
    return renderAuth(route, state); if (route === 'workspaces')
    return renderWorkspaces(state); if (route === 'onboarding')
    return pageHeader('GET STARTED', '你的第一次交付，由此开始。', '完成四个步骤，把想法交给每一个平台。') + panel(`<div class="stack">${[['folder', '连接一个项目', '使用只读 Git 凭据，保持仓库整洁。', 'new-project', '连接项目'], ['monitor', '准备构建资源', '加入原生设备，配置容器构建池。', 'enroll-node', '加入设备'], ['layers', '创建第一个版本', '版本只定义身份，每次构建独立选择源码。', 'new-release', '创建版本'], ['play', '描述目标并构建', 'AI 生成可审阅的执行方案。', 'new-build', '发起构建']].map((x, i) => `<div class="list-row"><div class="row"><div class="step-circle">${i + 1}</div><div><h2>${x[2 - 1]}</h2><p>${x[2]}</p></div></div>${btn(x[4], x[3], 'secondary', x[0])}</div>`).join('')}</div>`); return null; }
