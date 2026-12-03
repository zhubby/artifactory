/**
 * [INPUT]: 依赖原型表单控件与本地授权平台样例。
 * [OUTPUT]: 提供原生和 OCI 平台多选，并生成构建目标快照。
 * [POS]: 构建向导的目标阶段，与确认页共用目标标签。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { esc, field, icon, select } from './ui.js';

const linuxFormats = ['.deb', '.rpm', '.AppImage', '.tar.gz'];
const macFormats = ['.pkg', '.dmg', '.zip'];
const windowsFormats = ['.msi', '.exe', '.zip'];
const nativePlatforms = [
    { key: 'linux-amd64', label: 'Linux x64', archLabel: 'x64', glyph: 'linux', os: 'linux', arch: 'amd64', app: 'linux', formats: linuxFormats },
    { key: 'linux-arm64', label: 'Linux ARM64', archLabel: 'ARM64', glyph: 'linux', os: 'linux', arch: 'arm64', app: 'linux', formats: linuxFormats, unavailable: true },
    { key: 'darwin-arm64', label: 'macOS ARM64', archLabel: 'ARM64', glyph: 'apple', os: 'darwin', arch: 'arm64', app: 'macos', formats: macFormats },
    { key: 'darwin-amd64', label: 'macOS x64', archLabel: 'x64', glyph: 'apple', os: 'darwin', arch: 'amd64', app: 'macos', formats: macFormats },
    { key: 'windows-amd64', label: 'Windows x64', archLabel: 'x64', glyph: 'windows', os: 'windows', arch: 'amd64', app: 'windows', formats: windowsFormats },
    { key: 'windows-arm64', label: 'Windows ARM64', archLabel: 'ARM64', glyph: 'windows', os: 'windows', arch: 'arm64', app: 'windows', formats: windowsFormats, unavailable: true },
    { key: 'android-arm64', label: 'Android arm64-v8a', archLabel: 'arm64-v8a', glyph: 'android', os: 'linux', arch: 'amd64', app: 'android', formats: ['.apk'], abi: 'arm64-v8a' },
    { key: 'android-x86-64', label: 'Android x86_64', archLabel: 'x86_64', glyph: 'android', os: 'linux', arch: 'amd64', app: 'android', formats: ['.apk'], abi: 'x86_64' },
    { key: 'ios', label: 'iOS ARM64', archLabel: 'ARM64', glyph: 'apple', os: 'darwin', arch: 'arm64', app: 'ios', formats: ['.ipa', '.zip'] },
];
const imagePlatforms = ['linux/amd64', 'linux/arm64', 'linux/riscv64', 'linux/arm/v7', 'linux/arm/v6'];
const defaultFormat = '项目默认格式';
const nativeKey = target => target.key.replace(/^macos-/, 'darwin-');

export function defaultTargetChoice() {
    return { native: true, image: true, nativeKeys: ['darwin-arm64'], images: imagePlatforms.slice(0, 2), formats: {} };
}

export function restoreTargetChoice(targets) {
    const native = targets.filter(target => target.kind === 'native');
    const image = targets.find(target => target.kind === 'image');
    return {
        native: native.length > 0,
        image: !!image,
        nativeKeys: native.map(nativeKey),
        images: image?.platforms || [],
        formats: Object.fromEntries(native.filter(target => target.format_suffix).map(target => [nativeKey(target), target.format_suffix])),
    };
}

function formatFor(platform, choice) {
    return choice.formats[platform.key] || (['android', 'ios'].includes(platform.app) ? platform.formats[0] : '');
}

export function targetsForChoice(choice) {
    const targets = [];
    if (choice.native) {
        for (const platform of nativePlatforms.filter(item => !item.unavailable && choice.nativeKeys.includes(item.key))) {
            const format = formatFor(platform, choice);
            targets.push({
                kind: 'native', key: platform.key, os: platform.os, arch: platform.arch,
                application_platform: platform.app, artifact_key: platform.key,
                ...(format && { format_suffix: format }),
                ...(platform.abi && { android_abi: platform.abi }),
            });
        }
    }
    if (choice.image && choice.images.length) {
        targets.push({ kind: 'image', key: 'image', platforms: choice.images });
    }
    return targets;
}

export function targetLabel(target) {
    if (target.kind === 'image') return `OCI 镜像 · ${target.platforms.join('、')}`;
    const name = nativePlatforms.find(platform => platform.key === nativeKey(target))?.label || target.key;
    return [name, target.format_suffix].filter(Boolean).join(' · ');
}

function choiceInput(name, value, label, checked, graphic = '', disabled = false) {
    return `<label class="df-platform-option ${disabled ? 'df-target-disabled' : ''}" title="${esc(disabled ? label + ' · 无授权设备' : label)}">
        <input type="checkbox" name="${name}" value="${value}" aria-label="${esc(label)}" ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''}>
        ${graphic || `<span>${esc(label)}</span>`}
    </label>`;
}

export function renderTargetPicker(choice) {
    return `<fieldset class="df-kind-options"><legend>构建类型</legend>
        ${choiceInput('kind', 'native', '原生构建', choice.native)}
        ${choiceInput('kind', 'image', 'OCI 镜像', choice.image)}
    </fieldset>
    <section class="df-target-row" data-target-section="native" ${choice.native ? '' : 'hidden'}>
        <h4>原生构建</h4>
        <fieldset class="df-platform-options"><legend>运行平台</legend>
            ${nativePlatforms.map(platform => choiceInput('native', platform.key, platform.label, choice.nativeKeys.includes(platform.key),
                `${icon(platform.glyph, 18)}<span aria-hidden="true">${platform.archLabel}</span>`, platform.unavailable)).join('')}
        </fieldset>
        <div class="grid-2">
            ${nativePlatforms.filter(platform => !platform.unavailable).map(platform => {
                const format = formatFor(platform, choice);
                const options = ['android', 'ios'].includes(platform.app) ? platform.formats : [defaultFormat, ...platform.formats];
                const control = options.length === 1
                    ? `<input class="input" name="format-${platform.key}" value="${format}" readonly>`
                    : select(`format-${platform.key}`, format || defaultFormat, options);
                return `<div data-format-for="${platform.key}" ${choice.nativeKeys.includes(platform.key) ? '' : 'hidden'}>
                    ${field(`${platform.label} 制品格式`, control)}
                </div>`;
            }).join('')}
        </div>
    </section>
    <section class="df-target-row" data-target-section="image" ${choice.image ? '' : 'hidden'}>
        <h4>OCI 镜像</h4>
        <fieldset class="df-platform-options"><legend>镜像架构</legend>
            ${imagePlatforms.map(platform => choiceInput('image', platform, platform, choice.images.includes(platform))).join('')}
        </fieldset>
    </section>`;
}

export function captureWizardTargets(form) {
    const data = new FormData(form);
    const kinds = data.getAll('kind');
    const formats = {};
    for (const platform of nativePlatforms) {
        const value = data.get(`format-${platform.key}`);
        if (value && value !== defaultFormat) formats[platform.key] = value;
    }
    return { native: kinds.includes('native'), image: kinds.includes('image'), nativeKeys: data.getAll('native'), images: data.getAll('image'), formats };
}

export function updateTargetVisibility(form) {
    const choice = captureWizardTargets(form);
    form.querySelectorAll('[data-target-section]').forEach(section => {
        section.hidden = !choice[section.dataset.targetSection];
    });
    form.querySelectorAll('[data-format-for]').forEach(field => {
        field.hidden = !choice.nativeKeys.includes(field.dataset.formatFor);
    });
}
