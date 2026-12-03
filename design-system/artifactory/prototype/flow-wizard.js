/**
 * [INPUT]: 依赖构建草稿、共享表单控件与平台多选。
 * [OUTPUT]: 提供源码、目标和确认三步，以及演示构建请求。
 * [POS]: 构建弹窗的内容与校验。版本独立创建。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import * as U from './ui.js';
import { captureWizardTargets, renderTargetPicker, targetLabel, targetsForChoice, updateTargetVisibility } from './flow-targets.js';

export const reviewStep = 3;
const defaultGoal = '构建所选平台，校验并收集产物。';
const bytes = value => new TextEncoder().encode(value).length;
export const validSource = value => !!value && value === value.trim() && !value.startsWith('-') && !/[\0\r\n]/.test(value) && bytes(value) <= 255;
const editable = (label, step) => `<button type="button" class="icon-button" data-wizard-edit="${step}" aria-label="编辑${label}">${U.icon('file', 16)}</button>`;

export function renderBuildWizardBody(wizard) {
    const steps = ['选择源码', '交付目标', '确认发起'];
    const navigation = steps.map((label, index) => {
        const step = index + 1;
        return `<li class="wizard-step ${wizard.step === step ? 'current' : ''} ${wizard.step > step ? 'complete' : ''}" ${wizard.step === step ? 'aria-current="step"' : ''}><span>${wizard.step > step ? U.icon('check', 12) : step}</span>${label}</li>`;
    }).join('');
    const content = wizard.step === 1 ? renderSource(wizard)
        : wizard.step === 2 ? renderTargets(wizard) : renderReview(wizard);
    return `<ol class="wizard-steps" aria-label="构建向导">${navigation}</ol><form id="wizard-form" data-form="wizard" novalidate><p id="wizard-error" class="field-error" role="alert"></p>${content}</form>`;
}

function renderSource(wizard) {
    const refs = [{ label: 'main', ref: 'refs/heads/main' }, { label: 'release/2.4', ref: 'refs/heads/release/2.4' }, { label: 'v2.3.9', ref: 'refs/tags/v2.3.9' }];
    return `<h3 class="wizard-question" tabindex="-1">从哪一份源码开始？</h3>
        <p class="wizard-desc">选择分支、标签，或输入 Git 引用。</p>
        ${U.field('Git 引用', `<input class="input" name="ref" value="${U.esc(wizard.ref)}" placeholder="例如 refs/heads/main" maxlength="255" required>`)}
        <div class="tag-list">${refs.map(({label, ref}) => U.btn(label, '', 'secondary small', 'branch', `data-wizard-ref="${ref}"`)).join('')}</div>`;
}

function renderTargets(wizard) {
    return `<h3 class="wizard-question" tabindex="-1">构建哪些平台？</h3>
        <p class="wizard-desc">原生构建和 OCI 镜像可单独运行，也可在同一次构建中运行。</p>
        ${renderTargetPicker(wizard.choice)}`;
}

function renderReview(wizard) {
    const targets = targetsForChoice(wizard.choice);
    return `<h3 class="wizard-question" tabindex="-1">确认构建</h3>
        <div class="wizard-summary">
            ${U.kv('Git 引用', `<code>${U.esc(wizard.ref)}</code>${editable('源码', 1)}`)}
            ${U.kv('交付目标', `<span>${targets.map(target => `<span class="chip">${U.esc(targetLabel(target))}</span>`).join(' ')}</span>${editable('目标', 2)}`)}
        </div>
        <div class="mt">${U.field('补充构建要求', `<textarea name="instructions" rows="4" maxlength="16000" placeholder="例如 构建 Windows 安装包并保留签名校验报告">${U.esc(wizard.instructions)}</textarea>`)}</div>`;
}

export function captureBuildWizard(form, wizard) {
    if (!form) return;
    if (wizard.step === 1) wizard.ref = form.elements.ref.value;
    if (wizard.step === 2) wizard.choice = captureWizardTargets(form);
    if (wizard.step === reviewStep) wizard.instructions = form.elements.instructions.value;
}

export function validateBuildWizard(wizard, all = false) {
    if ((all || wizard.step === 1) && !validSource(wizard.ref)) return '请输入有效的 Git 引用，长度不超过 255 字节。';
    if ((all || wizard.step === 2) && !targetsForChoice(wizard.choice).length) return '请至少选择一个原生或 OCI 平台。';
    if ((all || wizard.step === reviewStep) && bytes(buildWizardPayload(wizard).goal) > 16000) return '构建要求不能超过 16000 字节。';
    return '';
}

export function buildWizardPayload(wizard) {
    const instructions = wizard.instructions.trim();
    const goal = instructions ? `${defaultGoal}\n\n补充构建要求\n${instructions}` : defaultGoal;
    const target_requirements = targetsForChoice(wizard.choice);
    return { ref: wizard.ref, goal, target_requirements, targets: target_requirements.map(targetLabel), parameters: {} };
}

export function bindBuildWizard(root, wizard, showWizard) {
    const form = root.querySelector('#wizard-form');
    const sync = () => {
        captureBuildWizard(form, wizard);
        wizard.dirty = true;
        form.querySelector('#wizard-error').textContent = '';
        if (wizard.step === 1) root.querySelector('[data-action="wizard-next"]').disabled = !validSource(wizard.ref);
        if (wizard.step === 2) updateTargetVisibility(form);
    };
    form.addEventListener('input', sync);
    form.addEventListener('change', sync);
    form.querySelectorAll('[data-wizard-ref]').forEach(button => button.addEventListener('click', () => {
        form.elements.ref.value = button.dataset.wizardRef;
        sync();
        form.elements.ref.focus();
    }));
    form.querySelectorAll('[data-wizard-edit]').forEach(button => button.addEventListener('click', () => {
        captureBuildWizard(form, wizard);
        wizard.returnToReview = true;
        wizard.step = Number(button.dataset.wizardEdit);
        showWizard();
    }));
}
