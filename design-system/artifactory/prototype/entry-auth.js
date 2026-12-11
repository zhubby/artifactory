/**
 * [INPUT]: 依赖 ui.js 的图标与转义能力，读取主题与注册开关。
 * [OUTPUT]: 导出登录和注册入口 renderAuth。
 * [POS]: 账户入口的无状态视图；提交与密码显隐由 app.js 接收。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { icon, esc, select } from './ui.js';

const brand = () => `<a class="ea-brand" href="#login" data-route="login"><img src="assets/brand.svg" alt=""><span>Artifactory</span></a>`;
export function renderAuth(route, state = {}) {
  const register = route === 'register';
  const registrationEnabled = state.registrationEnabled !== false;
  const theme = ({system:'跟随系统',light:'浅色',dark:'深色'})[document.documentElement.dataset.themePreference || 'system'];
  const id = register ? 'ea-register' : 'ea-login';
  return `<main id="main" class="ea-page" tabindex="-1">
    <header class="ea-header">${brand()}<div class="ea-header-end"><div class="ea-tools" role="group" aria-label="外观与帮助">${select('authTheme',theme,['跟随系统','浅色','深色'])}<a class="icon-button" href="#design" data-route="design" aria-label="打开设计规范">${icon('help', 19)}</a></div></div></header>
    <div class="ea-layout">
      <section class="ea-account" aria-labelledby="${id}-title">
        <div class="ea-form-card content-surface">
          <div class="ea-form-heading"><h1 id="${id}-title">${register ? '创建账户' : '登录控制台'}</h1></div>
          ${register && !registrationEnabled ? '<p class="ea-registration-note" role="status">当前实例已关闭公开注册。请返回登录，或联系管理员创建账户。</p>' : `<form class="ea-form" data-form="${register ? 'register' : 'login'}">
            <div class="ea-field"><label for="${id}-username">用户名</label><div class="ea-input-wrap">${icon('users', 18)}<input id="${id}-username" class="input" name="username" autocomplete="username" placeholder="输入用户名" required${register ? ` maxlength="100" aria-describedby="${id}-username-help"` : ''}></div>${register ? `<p id="${id}-username-help" class="ea-field-note">使用 1–100 字节的用户名。中文占多个字节。</p>` : ''}</div>
            <div class="ea-field"><label for="${id}-password">密码</label><div class="ea-password-wrap ea-input-wrap">${icon('lock', 18)}<input id="${id}-password" class="input" name="password" type="password" autocomplete="${register ? 'new-password' : 'current-password'}" placeholder="${register ? '创建密码' : '输入密码'}" required${register ? ` maxlength="256" aria-describedby="${id}-password-help"` : ''}><button type="button" class="icon-button ea-password-toggle" data-action="entry-password" aria-label="显示密码" aria-pressed="false" aria-controls="${id}-password">${icon('eye', 18)}</button></div>${register ? `<p id="${id}-password-help" class="ea-field-note">使用 12–256 字节的密码，支持粘贴与密码管理器。</p>` : ''}</div>
            ${register ? `<div class="ea-field"><label for="${id}-confirm-password">确认密码</label><div class="ea-password-wrap ea-input-wrap">${icon('lock', 18)}<input id="${id}-confirm-password" class="input" name="confirmPassword" type="password" autocomplete="new-password" placeholder="再次输入密码" maxlength="256" required><button type="button" class="icon-button ea-password-toggle" data-action="entry-password" aria-label="显示密码" aria-pressed="false" aria-controls="${id}-confirm-password">${icon('eye', 18)}</button></div></div>` : ''}
            <button class="btn primary ea-submit" type="submit"><span>${register ? '创建账户' : '登录工作空间'}</span>${icon('arrow', 18)}</button>
          </form>`}
          ${register || registrationEnabled ? `<p class="ea-switch">${register ? '已有账户？' : '第一次来到这里？'} <a class="text-link" href="#${register ? 'login' : 'register'}" data-route="${register ? 'login' : 'register'}">${register ? '登录账户' : '创建账户'}${icon('arrow', 14)}</a></p>` : ''}
        </div>
      </section>
    </div>
    <footer class="ea-footer"><span>© Artifactory</span><span>产品交互原型 · 请使用虚构账户信息</span><a href="#workspaces" data-route="workspaces">浏览工作空间 ${icon('arrow', 14)}</a></footer>
  </main>`;
}
