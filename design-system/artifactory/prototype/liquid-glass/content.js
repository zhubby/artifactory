/**
 * [INPUT]: 依赖项目视图容器、共用图标和原型弹窗。
 * [OUTPUT]: 呈现项目概览、版本、构建与制品及其本地交互。
 * [POS]: Liquid Glass 原型的业务内容层。标记需要 SDK 绘制的表面。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export function mountContent() {

  const content = document.querySelector('#workspace-content');
  const dialog = document.querySelector('#prototype-dialog');
  const dialogBody = document.querySelector('#dialog-body');
  const icon = (name, size = 18) => window.prototypeIcons(name, size);
  const buildStatuses = {
    success: ['成功', 'check'],
    running: ['执行中', 'loader'],
    failed: ['失败', 'x'],
    queued: ['排队中', 'clock'],
    cancelled: ['已取消', 'minus'],
  };
  const builds = [
    { id: 1084, version: '2.8.0', ref: 'main', sha: 'f21c8bd', status: 'running', duration: '2 分 18 秒', time: '今天 14:32' },
    { id: 1083, version: '2.8.0', ref: 'release/2.8.0', sha: '1a9d3e4', status: 'success', duration: '4 分 52 秒', time: '今天 13:08' },
    { id: 1082, version: '2.8.0', ref: 'fix/cache-restore', sha: 'd24e031', status: 'failed', duration: '1 分 16 秒', time: '今天 11:46' },
    { id: 1081, version: '2.7.4', ref: 'main', sha: '68be2a9', status: 'success', duration: '3 分 41 秒', time: '今天 10:21' },
    { id: 1080, version: '2.7.4', ref: 'feature/runner-pool', sha: '762c03a', status: 'queued', duration: '—', time: '今天 09:58' },
    { id: 1079, version: '2.7.3', ref: 'release/2.7.3', sha: '12cf776', status: 'success', duration: '4 分 06 秒', time: '昨天 18:04' },
    { id: 1078, version: '2.7.3', ref: 'main', sha: 'c2ad7b1', status: 'cancelled', duration: '34 秒', time: '昨天 16:57' },
    { id: 1077, version: '2.7.3', ref: 'fix/signing', sha: 'adea940', status: 'running', duration: '5 分 32 秒', time: '昨天 16:08' },
    { id: 1076, version: '2.7.3', ref: 'main', sha: '780b339', status: 'success', duration: '3 分 23 秒', time: '昨天 15:16' },
    { id: 1075, version: '2.7.3', ref: 'main', sha: '57f083d', status: 'success', duration: '3 分 44 秒', time: '昨天 14:31' },
    { id: 1074, version: '2.7.3', ref: 'main', sha: '43d439b', status: 'success', duration: '3 分 51 秒', time: '昨天 12:06' },
    { id: 1073, version: '2.7.3', ref: 'main', sha: '3b72cf0', status: 'success', duration: '4 分 03 秒', time: '昨天 11:25' },
  ];
  const versions = [
    { name: '2.8.0', description: '多架构镜像与原生构建支持', date: '今天 09:12', status: 'success' },
    { name: '2.7.4', description: '改进缓存恢复与签名流程', date: '昨天 14:32', status: 'success' },
    { name: '2.7.3', description: '优化执行节点注册与任务分配', date: '11 月 30 日', status: 'success' },
  ];
  const artifacts = [
    { name: 'pipeline:2.8.0', version: '2.8.0', build: 1083, target: 'linux/amd64, linux/arm64', kind: 'OCI 镜像', size: '62.8 MB' },
    { name: 'pipeline-2.8.0-macos-arm64.dmg', version: '2.8.0', build: 1083, target: 'macOS / arm64', kind: '原生文件', size: '28.4 MB' },
    { name: 'pipeline-2.7.4-linux-amd64.deb', version: '2.7.4', build: 1081, target: 'Linux / amd64', kind: '原生文件', size: '12.1 MB' },
    { name: 'pipeline-2.7.3-windows-amd64.msi', version: '2.7.3', build: 1079, target: 'Windows / amd64', kind: '原生文件', size: '18.6 MB' },
  ];
  const nativePlatforms = ['macOS / arm64', 'Linux / amd64', 'Windows / amd64'];
  const imagePlatforms = ['linux/amd64', 'linux/arm64', 'linux/riscv64', 'linux/arm/v7', 'linux/arm/v6'];
  const availableRefs = ['main', 'release/2.8.0', 'fix/cache-restore'];
  const viewNames = { overview: '概览', versions: '版本', builds: '构建', artifacts: '制品' };
  const escape = (input) => String(input).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);

  let view = 'builds';
  let statusFilter = '';
  let query = '';
  let visibleCount = 8;
  let dialogTrigger;
  let draft;
  let buildDetail;
  let checkingRef;

  const plainButton = (text, attributes, appearance = 'secondary-button') =>
    `<button type="button" class="${appearance}" ${attributes}>${text}</button>`;

  function statusIcon(status, label = buildStatuses[status][0]) {
    return `<span class="status-icon" data-status="${status}" role="img" aria-label="${label}" title="${label}">${icon(buildStatuses[status][1], 15)}</span>`;
  }

  function heading(title, subtitle, action = '') {
    return `<header class="page-heading"><div><h1 class="page-title">${title}</h1><p class="page-subtitle">${subtitle}</p></div>${action}</header>`;
  }

  function metric(name, value, caption, glyph) {
    return `<article class="metric-card" data-glass><div class="metric-icon">${icon(glyph)}</div><div class="metric-copy"><p class="metric-label">${name}</p><p class="metric-value">${value}</p><p class="metric-caption">${caption}</p></div></article>`;
  }

  function metrics() {
    return `<section class="metric-grid" aria-label="构建统计">
      ${metric('构建次数', builds.length, '最近 24 小时', 'layers')}
      ${metric('成功构建', builds.filter((build) => build.status === 'success').length, '最近 24 小时', 'check')}
      ${metric('执行中', builds.filter((build) => build.status === 'running').length, '当前运行', 'activity')}
    </section>`;
  }

  function primaryCell(glyph, title, subtitle) {
    return `<div class="primary-cell"><span class="row-icon">${icon(glyph, 17)}</span><span class="primary-text"><strong class="cell-title" title="${escape(title)}">${escape(title)}</strong><small class="cell-subtitle" title="${escape(subtitle)}">${escape(subtitle)}</small></span></div>`;
  }

  function detailButton(build) {
    return `<button type="button" class="row-action icon-button" data-build="${build}" aria-label="查看构建 #${build}" title="查看详情">${icon('arrowUpRight', 17)}</button>`;
  }

  function buildRow(build) {
    return `<tr><td>${primaryCell('layers', `#${build.id}`, `版本 ${build.version}`)}</td><td><div class="primary-text"><span class="cell-title mono" title="${escape(build.ref)}">${escape(build.ref)}</span><small class="cell-subtitle mono">${build.sha}</small></div></td><td>${statusIcon(build.status)}</td><td>${build.duration}</td><td>${build.time}</td><td>${detailButton(build.id)}</td></tr>`;
  }

  function table(columns, markup, label) {
    return `<div class="table-scroll"><table class="data-table" aria-label="${label}"><thead><tr>${columns.map((column) => `<th scope="col">${column || '<span class="sr-only">操作</span>'}</th>`).join('')}</tr></thead><tbody>${markup}</tbody></table></div>`;
  }

  function filteredBuilds() {
    const match = query.trim().toLowerCase();
    return builds.filter((build) => {
      const content = `#${build.id} ${build.version} ${build.ref} ${build.sha}`.toLowerCase();
      return (!statusFilter || statusFilter === build.status) && content.includes(match);
    });
  }

  function results() {
    const matching = filteredBuilds();
    if (!matching.length) return '<div class="empty-state"><strong>没有匹配的构建</strong><p>试试其他搜索词或状态。</p></div>';
    return table(['构建', '源码引用', '状态', '耗时', '开始时间', ''], matching.slice(0, visibleCount).map(buildRow).join(''), '构建历史');
  }

  function listFooter() {
    const count = filteredBuilds().length;
    return `<span role="status">${Math.min(visibleCount, count)} / ${count} 条构建</span>${count > visibleCount ? plainButton('显示更多', 'data-more-builds') : ''}`;
  }

  function updateBuildResults() {
    content.querySelector('[data-build-results]').innerHTML = results();
    content.querySelector('.list-meta').innerHTML = listFooter();
  }

  function buildFilter() {
    const filters = [['', '全部状态'], ...Object.entries(buildStatuses).map(([key, [name]]) => [key, name])];
    return `<div class="filter-wrap">
      <button type="button" class="filter-button" data-filter-toggle aria-expanded="false" aria-controls="build-filter-menu">${icon('filter', 16)}<span>${statusFilter ? buildStatuses[statusFilter][0] : '全部状态'}</span>${icon('chevronDown', 14)}</button>
      <fieldset class="filter-menu" id="build-filter-menu" hidden><legend class="sr-only">构建状态</legend>${filters.map(([key, name]) => `<button type="button" class="filter-option" data-filter-status="${key}" aria-pressed="${statusFilter === key}">${key ? statusIcon(key) : icon('layers', 15)}<span>${name}</span>${statusFilter === key ? icon('check', 15) : ''}</button>`).join('')}</fieldset>
    </div>`;
  }

  function renderBuilds() {
    return `${heading('构建', '跟踪源码从提交到制品的每一次执行。', plainButton(`${icon('plus', 17)}发起构建`, 'data-start-build', 'primary-button'))}
      ${metrics()}
      <section class="list-panel" data-glass aria-label="构建历史">
        <header class="list-toolbar"><h2 class="list-title">构建历史</h2><div class="filter-controls"><label class="search-field">${icon('search', 17)}<input type="search" data-build-search aria-label="搜索构建" placeholder="搜索编号、引用或提交" value="${escape(query)}"></label>${buildFilter()}</div></header>
        <div data-build-results>${results()}</div><footer class="list-meta">${listFooter()}</footer>
      </section>`;
  }

  function renderOverview() {
    return `${heading('概览', '查看 Pipeline 的构建和交付进展。')}${metrics()}
      <section class="list-panel" data-glass><header class="list-toolbar"><h2 class="list-title">最近构建</h2>${plainButton(`查看构建 ${icon('arrowRight', 15)}`, 'data-show-view="builds"')}</header>
      ${table(['构建', '源码引用', '状态', '耗时', '开始时间', ''], builds.slice(0, 4).map(buildRow).join(''), '最近构建')}</section>`;
  }

  function renderVersions() {
    const rows = versions.map((version) => `<tr><td>${primaryCell('tag', version.name, version.description)}</td><td>${statusIcon(version.status, '已发布')}</td><td>${version.date}</td><td>${builds.filter((build) => build.version === version.name).length} 次</td></tr>`);
    return `${heading('版本', '查看项目发布记录。')}<section class="list-panel" data-glass>${table(['版本', '状态', '创建时间', '构建'], rows.join(''), '版本列表')}</section>`;
  }

  function renderArtifacts() {
    const rows = artifacts.map((artifact) => `<tr><td>${primaryCell('package', artifact.name, `${artifact.kind} · ${artifact.version}`)}</td><td><span class="cell-title mono" title="${artifact.target}">${artifact.target}</span></td><td>${artifact.size}</td><td>${detailButton(artifact.build)}</td></tr>`);
    return `${heading('制品', '查看构建交付的原生文件与 OCI 镜像。')}<section class="list-panel" data-glass>${table(['制品', '目标平台', '大小', ''], rows.join(''), '制品列表')}</section>`;
  }

  const renderViews = { overview: renderOverview, versions: renderVersions, builds: renderBuilds, artifacts: renderArtifacts };

  function showView(next) {
    if (!Object.hasOwn(renderViews, next)) return;
    view = next;
    content.innerHTML = renderViews[view]();
    for (const link of document.querySelectorAll('[data-view]')) {
      if (link.dataset.view === view) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
  }

  function filterExpanded(expanded) {
    const button = content.querySelector('[data-filter-toggle]');
    const menu = content.querySelector('#build-filter-menu');
    if (!button || !menu) return;
    button.setAttribute('aria-expanded', String(expanded));
    menu.hidden = !expanded;
  }

  function dialogHeader(title, subtitle) {
    return `<header class="dialog-header"><div><h2 class="dialog-title" id="preview-dialog-title" tabindex="-1">${title}</h2><p class="page-subtitle">${subtitle}</p></div><button type="button" class="dialog-close icon-button" data-dialog-close aria-label="关闭">${icon('x', 19)}</button></header>`;
  }

  function showDialog(markup, trigger) {
    const opening = !dialog.open;
    dialogBody.innerHTML = markup;
    if (!opening) return;
    dialogTrigger = trigger;
    dialog.setAttribute('aria-labelledby', 'preview-dialog-title');
    dialog.showModal();
    dialogBody.querySelector('.dialog-title').focus({ preventScroll: true });
  }

  function detailRows(build) {
    const phases = [
      ['资源调度', 0, 8],
      ['检出源码', 8, 22],
      ['规划构建', 30, 19],
      ['执行目标', 49, 38],
      ['收集制品', 87, 13],
    ];
    const last = { queued: 0, failed: 1, cancelled: 1, running: 3, success: 4 }[build.status];
    return phases.map(([label, start, length], index) => ({
      label,
      start,
      length,
      status: index < last ? 'success' : (index === last ? build.status : 'queued'),
      started: index <= last && build.status !== 'queued',
    }));
  }

  function durationInSeconds(duration) {
    const [, minutes = '0', seconds] = duration.match(/(?:(\d+) 分 )?(\d+) 秒/) || [];
    return Number(minutes) * 60 + Number(seconds || 0);
  }

  function timeline(build) {
    const phases = detailRows(build);
    const last = phases.findLast((phase) => phase.started);
    const total = durationInSeconds(build.duration);
    const axis = last ? (last.start + last.length) : 100;
    return `<div class="timeline">
      <div class="timeline-ruler" aria-hidden="true"><span></span><div class="timeline-ticks">${[0, 1, 2, 3, 4].map((tick) => `<span>${Math.round(total * tick / 4)} 秒</span>`).join('')}</div><span></span></div>
      ${phases.map(({ label, start, length, status, started }) => {
        const seconds = Math.round(total * length / axis);
        return `<div class="timeline-row" aria-label="${label}，${started ? `${buildStatuses[status][0]}，${seconds} 秒` : '尚未开始'}"><span class="timeline-label">${label}</span><div class="timeline-track">${started ? `<span class="timeline-bar" data-status="${status}" style="--start:${100 * start / axis}%;--length:${100 * length / axis}%"></span>` : ''}</div><span class="timeline-duration">${started ? `${seconds} 秒` : '—'}</span></div>`;
      }).join('')}
    </div>`;
  }

  function detailContent(build, tab) {
    if (tab === 'timeline') return timeline(build);
    return `<dl class="run-summary"><div class="detail-field"><dt>版本</dt><dd>${build.version}</dd></div><div class="detail-field"><dt>源码引用</dt><dd class="mono" title="${escape(build.ref)}">${escape(build.ref)}</dd></div><div class="detail-field"><dt>提交</dt><dd class="mono">${build.sha}</dd></div><div class="detail-field"><dt>耗时</dt><dd>${build.duration}</dd></div></dl>
      ${build.targets ? `<dl class="wizard-review run-summary"><div class="detail-field"><dt>目标平台</dt><dd title="${escape(build.targets.join('、'))}">${escape(build.targets.join('、'))}</dd></div>${build.requirements ? `<div class="detail-field"><dt>构建要求</dt><dd title="${escape(build.requirements)}">${escape(build.requirements)}</dd></div>` : ''}</dl>` : ''}
      <ol class="run-stages">${detailRows(build).map(({ label, status, started }, index) => `<li>${statusIcon(status, !started && (index > 0 || build.status !== 'queued') ? '尚未开始' : undefined)}<span>${label}</span></li>`).join('')}</ol>`;
  }

  function renderDetail(build, tab = 'process') {
    const tabs = [['process', '过程'], ['timeline', '时间线']];
    return `${dialogHeader(`构建 #${build.id} ${statusIcon(build.status)}`, `版本 ${build.version} · ${build.time}`)}
      <div class="dialog-tabs" role="tablist" aria-label="构建详情">${tabs.map(([key, label]) => `<button type="button" id="build-tab-${key}" role="tab" data-detail-tab="${key}" aria-selected="${key === tab}" aria-controls="build-tab-panel" tabindex="${key === tab ? 0 : -1}">${label}</button>`).join('')}</div>
      <section class="dialog-content" id="build-tab-panel" role="tabpanel" aria-labelledby="build-tab-${tab}" tabindex="0">${detailContent(build, tab)}</section>
      <footer class="dialog-footer dialog-actions">${plainButton('关闭', 'data-dialog-close')}</footer>`;
  }

  function wizardRef() {
    return `<label class="wizard-field"><span>分支或提交</span><input id="build-ref" type="text" autocomplete="off" placeholder="输入分支、标签或提交 SHA" value="${escape(draft.ref)}"${draft.checking ? ' readonly' : ''}></label>
      <div class="wizard-refs" aria-label="最近分支">${availableRefs.map((ref) => plainButton(`${icon('branch', 15)}<span>${ref}</span>`, `data-pick-ref="${ref}" aria-pressed="${draft.ref === ref}"${draft.checking ? ' disabled' : ''}`)).join('')}</div>
      ${draft.checking ? `<p class="wizard-check" role="status">${icon('loader', 17)}正在检查源码引用</p>` : ''}`;
  }

  function wizardTargets() {
    return `<div class="wizard-targets">${[['原生构建', nativePlatforms], ['OCI 镜像', imagePlatforms]].map(([name, platforms]) =>
      `<fieldset class="wizard-target-group"><legend>${name}</legend><div>${platforms.map((platform) => `<label><input type="checkbox" name="platform" value="${platform}"${draft.targets.has(platform) ? ' checked' : ''}><span>${platform}</span></label>`).join('')}</div></fieldset>`).join('')}</div>`;
  }

  function wizardReview() {
    return `<dl class="wizard-review run-summary"><div class="detail-field"><dt>源码引用</dt><dd class="mono" title="${escape(draft.ref)}">${escape(draft.ref)}</dd></div><div class="detail-field"><dt>目标平台</dt><dd>${[...draft.targets].join('、')}</dd></div></dl>
      <label class="wizard-field"><span>补充构建要求 <small>选填</small></span><textarea name="requirements" rows="3" placeholder="用自然语言描述构建命令、产物路径或签名要求。">${escape(draft.requirements)}</textarea></label>`;
  }

  function renderWizard() {
    const title = '发起构建';
    const steps = ['源码引用', '构建目标', '确认'];
    const descriptions = ['选择本次构建的源码引用。', '选择本次构建要运行的平台。', '确认源码与构建平台。'];
    const invalid = draft.step === 0 ? !draft.ref.trim() || draft.checking : draft.step === 1 && !draft.targets.size;
    return `${dialogHeader(title, descriptions[draft.step])}
      <ol class="wizard-steps" aria-label="构建步骤">${steps.map((step, index) => `<li${index === draft.step ? ' aria-current="step"' : ''} data-wizard-step="${index}"><span aria-hidden="true">${index < draft.step ? icon('check', 12) : index + 1}</span>${step}</li>`).join('')}</ol>
      <div class="dialog-content">${[wizardRef, wizardTargets, wizardReview][draft.step]()}</div>
      <footer class="dialog-footer dialog-actions">${plainButton(draft.step ? '返回' : '取消', draft.step ? 'data-wizard-back' : 'data-dialog-close')}${plainButton(draft.step === 2 ? '创建演示构建' : '继续', `data-wizard-next${invalid ? ' disabled' : ''}`, 'primary-button')}</footer>`;
  }

  function nextWizardStep() {
    if (draft.step === 0) {
      draft.ref = draft.ref.trim();
      if (!draft.ref || draft.checking) return;
      draft.checking = true;
      showDialog(renderWizard());
      dialogBody.querySelector('.wizard-check').setAttribute('tabindex', '-1');
      dialogBody.querySelector('.wizard-check').focus({ preventScroll: true });
      const checkedDraft = draft;
      checkingRef = window.setTimeout(() => {
        if (draft !== checkedDraft || !dialog.open) return;
        draft.checking = false;
        draft.step = 1;
        showDialog(renderWizard());
        dialogBody.querySelector('input').focus({ preventScroll: true });
      }, 750);
    } else if (draft.step === 1 && draft.targets.size) {
      draft.step = 2;
      showDialog(renderWizard());
      dialogBody.querySelector('textarea').focus({ preventScroll: true });
    } else if (draft.step === 2) {
      const build = {
        id: builds[0].id + 1, version: versions[0].name, ref: draft.ref, sha: '待解析',
        status: 'queued', duration: '—', time: '刚刚', targets: [...draft.targets], requirements: draft.requirements.trim(),
      };
      builds.unshift(build);
      dialog.close();
      query = '';
      statusFilter = '';
      visibleCount = 8;
      showView('builds');
      dialogTrigger = content.querySelector(`[data-build="${build.id}"]`);
    }
  }

  document.addEventListener('click', (event) => {
    const target = event.target.closest('button, [data-view]');
    if (!event.target.closest('.filter-wrap')) filterExpanded(false);
    if (!target) return;
    const { view: navView, showView: nextView, filterStatus, build } = target.dataset;
    if (navView || nextView) {
      event.preventDefault();
      showView(navView || nextView);
      return;
    }
    if (target.hasAttribute('data-filter-toggle')) {
      filterExpanded(target.getAttribute('aria-expanded') !== 'true');
    } else if (filterStatus !== undefined) {
      statusFilter = filterStatus;
      visibleCount = 8;
      content.querySelector('.filter-wrap').outerHTML = buildFilter();
      updateBuildResults();
      content.querySelector('[data-filter-toggle]').focus();
    } else if (target.hasAttribute('data-more-builds')) {
      const firstNewRow = visibleCount + 1;
      visibleCount += 8;
      updateBuildResults();
      content.querySelector(`[data-build-results] tbody tr:nth-child(${firstNewRow}) button`)?.focus();
    } else if (build) {
      buildDetail = builds.find((entry) => entry.id === Number(build));
      if (buildDetail) showDialog(renderDetail(buildDetail), target);
    } else if (target.hasAttribute('data-start-build')) {
      draft = { step: 0, ref: '', targets: new Set(), requirements: '', checking: false };
      showDialog(renderWizard(), target);
    }
  });

  dialog.addEventListener('click', (event) => {
    if (event.target === dialog || event.target.closest('[data-dialog-close]')) {
      dialog.close();
      return;
    }
    const button = event.target.closest('button');
    if (!button) return;
    if (button.dataset.detailTab) {
      const tab = button.dataset.detailTab;
      showDialog(renderDetail(buildDetail, tab));
      dialogBody.querySelector(`[data-detail-tab="${tab}"]`).focus();
    } else if (button.dataset.pickRef && !draft.checking) {
      draft.ref = button.dataset.pickRef;
      const ref = dialogBody.querySelector('#build-ref');
      ref.value = draft.ref;
      ref.dispatchEvent(new Event('input', { bubbles: true }));
      ref.focus();
    } else if (button.hasAttribute('data-wizard-next')) {
      nextWizardStep();
    } else if (button.hasAttribute('data-wizard-back')) {
      draft.step -= 1;
      showDialog(renderWizard());
      dialogBody.querySelector('input').focus({ preventScroll: true });
    }
  });

  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    window.clearTimeout(checkingRef);
    draft = null;
    buildDetail = null;
    dialogTrigger?.focus({ preventScroll: true });
  });

  dialog.addEventListener('keydown', (event) => {
    if (!event.target.matches('[data-detail-tab]') || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const current = event.target.dataset.detailTab;
    const next = event.key === 'Home' || (event.key !== 'End' && current === 'timeline') ? 'process' : 'timeline';
    dialogBody.querySelector(`[data-detail-tab="${next}"]`).click();
  });

  content.addEventListener('keydown', (event) => {
    const button = content.querySelector('[data-filter-toggle][aria-expanded="true"]');
    if (event.key === 'Escape' && button) {
      event.preventDefault();
      filterExpanded(false);
      button.focus();
    }
  });

  content.addEventListener('input', (event) => {
    if (!event.target.matches('[data-build-search]')) return;
    query = event.target.value;
    visibleCount = 8;
    updateBuildResults();
  });

  dialog.addEventListener('input', (event) => {
    if (event.target.id === 'build-ref' && !draft.checking) {
      draft.ref = event.target.value;
      dialogBody.querySelector('[data-wizard-next]').disabled = !draft.ref.trim();
      for (const button of dialogBody.querySelectorAll('[data-pick-ref]')) {
        button.setAttribute('aria-pressed', String(button.dataset.pickRef === draft.ref));
      }
    } else if (event.target.name === 'requirements') {
      draft.requirements = event.target.value;
    } else if (event.target.name === 'platform') {
      if (event.target.checked) draft.targets.add(event.target.value);
      else draft.targets.delete(event.target.value);
      dialogBody.querySelector('[data-wizard-next]').disabled = !draft.targets.size;
    }
  });

  showView('builds');
}
