/**
 * [INPUT]: 依赖项目授权设备平台、构建目标合同与共享控件。
 * [OUTPUT]: 提供平台多选、展开后的目标合同和高级文本字段。
 * [POS]: 每个原生目标分组按勾选平台生成独立的执行目标。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useId } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Field } from "@/components/common";
import { useUI } from "@/components/providers";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { defaultBuildPlatform, hasBuildPlatform, type BuildPlatform } from "@/lib/build-platforms";
import type { ApplicationPlatform, BuildTarget } from "@/lib/types";

type NativeTarget = Extract<BuildTarget, { kind: "native" }>;
type ImageTarget = Extract<BuildTarget, { kind: "image" }>;
type HostPlatform = Pick<BuildPlatform, "os" | "arch">;

export type TargetChoice =
  | { id: number; kind: "native"; targets: NativeTarget[] }
  | { id: number; kind: "image"; target: ImageTarget };

const MAX_TARGETS = 32;
const imagePlatforms = ["linux/amd64", "linux/arm64"] as const;
const presets = [
  { os: "linux", arch: "amd64", label: "platformLinuxIntel" },
  { os: "linux", arch: "arm64", label: "platformLinuxArm" },
  { os: "darwin", arch: "arm64", label: "platformMacArm" },
  { os: "darwin", arch: "amd64", label: "platformMacIntel" },
  { os: "windows", arch: "amd64", label: "platformWindows" },
  { os: "windows", arch: "arm64", label: "platformWindowsArm" },
] as const;

const platformKey = ({ os, arch }: HostPlatform) => `${os}-${arch}`;
const applicationPlatforms = {
  darwin: "macos, ios, android",
  linux: "linux, android",
  windows: "windows",
} as const;

export function nativeTarget(platform: HostPlatform, key = platformKey(platform)): NativeTarget {
  return {
    kind: "native", key, os: platform.os, arch: platform.arch,
    application_platform: platform.os === "darwin" ? "macos" : platform.os,
    artifact_key: key, format_suffix: ".tar.gz",
  };
}

export function defaultTargetChoice(platform?: HostPlatform): TargetChoice {
  return platform
    ? { id: 0, kind: "native", targets: [{ ...nativeTarget(platform), artifact_key: "app" }] }
    : { id: 0, kind: "image", target: { kind: "image", key: "image", platforms: [...imagePlatforms] } };
}

export const initialTarget = defaultTargetChoice({ os: "linux", arch: "amd64" });

export function targetsForChoices(choices: TargetChoice[]): BuildTarget[] {
  return choices.flatMap<BuildTarget>(choice => choice.kind === "native" ? choice.targets : [choice.target]);
}

function uniqueKey(base: string, targets: BuildTarget[]) {
  const used = new Set(targets.map(target => target.key));
  let key = base;
  for (let suffix = 2; used.has(key); suffix++) key = `${base}-${suffix}`;
  return key;
}

export function BuildTargetPicker({ choices, onChange, platforms }: {
  choices: TargetChoice[];
  onChange: (value: TargetChoice[]) => void;
  platforms?: BuildPlatform[];
}) {
  const { t } = useUI();
  const fieldId = useId();
  const preferred = defaultBuildPlatform(platforms);
  const targets = targetsForChoices(choices);
  const total = choices.reduce((count, choice) =>
    count + (choice.kind === "native" ? Math.max(1, choice.targets.length) : 1), 0);

  function update(choice: TargetChoice) {
    onChange(choices.map(item => item.id === choice.id ? choice : item));
  }

  function newChoice(id: number, kind: TargetChoice["kind"]) {
    const existing = targetsForChoices(choices.filter(choice => choice.id !== id));
    if (kind === "image") {
      const key = uniqueKey("image", existing);
      return { id, kind, target: { kind, key, platforms: [...imagePlatforms] } } satisfies TargetChoice;
    }
    const selected = preferred ? [nativeTarget(preferred, uniqueKey(platformKey(preferred), existing))] : [];
    return { id, kind, targets: selected } satisfies TargetChoice;
  }

  return <div className="space-y-5">
    {choices.map((choice, index) => {
      const title = t("releaseFlow.targetNumber", { number: index + 1 });
      return <section key={choice.id} className="guide-target" aria-label={title}>
        <div className="mb-4 flex items-center justify-between gap-3">
          <h3 className="text-sm font-medium">{title}</h3>
          <Button type="button" variant="ghost" size="sm" disabled={choices.length === 1}
            onClick={() => onChange(choices.filter(item => item.id !== choice.id))}>
            <Trash2 />{t("releaseFlow.removeTarget")}
          </Button>
        </div>
        <fieldset className="guide-options">
          <legend className="sr-only">{t("releaseFlow.targetKind")}</legend>
          {(["native", "image"] as const).map(kind => {
            const disabled = kind === "native" && !preferred;
            return <label key={kind} className="wizard-choice" data-selected={choice.kind === kind} data-disabled={disabled}>
              <input type="radio" name={`target-${choice.id}-kind`} checked={choice.kind === kind} disabled={disabled}
                onChange={() => update(newChoice(choice.id, kind))} />
              <span>
                <span className="block font-medium">{t(`releaseFlow.${kind}`)}</span>
                <span className="wizard-choice-detail">{t(`buildGuide.${kind}Hint`)}</span>
              </span>
            </label>;
          })}
        </fieldset>
        {choice.kind === "native" ? <>
          <fieldset className="guide-platforms">
            <legend className="mb-3 mt-5 text-xs text-muted-foreground">{t("buildGuide.platform")}</legend>
            {presets.map(preset => {
              const key = platformKey(preset);
              const checked = choice.targets.some(target => platformKey(target) === key);
              const authorized = hasBuildPlatform(platforms, preset.os, preset.arch);
              const disabled = !checked && (!authorized || (total >= MAX_TARGETS && choice.targets.length > 0));
              return <label key={key} className="wizard-choice" data-selected={checked} data-disabled={disabled}
                title={!authorized ? t("buildGuide.devicesMissing") : undefined}>
                <input type="checkbox" checked={checked} disabled={disabled} onChange={event => {
                  const selected = event.target.checked
                    ? [...choice.targets, nativeTarget(preset, uniqueKey(key, targets))]
                    : choice.targets.filter(target => platformKey(target) !== key);
                  update({ ...choice, targets: selected });
                }} />
                <span>{t(`wizard.${preset.label}`)}</span>
              </label>;
            })}
          </fieldset>
          {choice.targets.length > 0 && <details className="wizard-advanced mt-5">
            <summary>{t("buildGuide.targetAdvanced")}</summary>
            {choice.targets.map(target => {
              const id = platformKey(target);
              const preset = presets.find(item => platformKey(item) === id);
              const applicationHintId = `${fieldId}-${choice.id}-${id}-application`;
              const updateTarget = (next: NativeTarget) => {
                update({ ...choice, targets: choice.targets.map(item => platformKey(item) === id ? next : item) });
              };
              return <fieldset key={id} className="mt-4 grid min-w-0 gap-4 sm:grid-cols-2">
                {choice.targets.length > 1 && <legend className="mb-2 text-xs text-muted-foreground">
                  {preset ? t(`wizard.${preset.label}`) : `${target.os}/${target.arch}`}
                </legend>}
                <Field label={t("releaseFlow.targetKey")}>
                  <Input value={target.key} maxLength={63}
                    onChange={event => updateTarget({ ...target, key: event.target.value })} />
                </Field>
                <Field label={t("releaseFlow.application")}>
                  <Input aria-label={t("releaseFlow.application")} aria-describedby={applicationHintId}
                    value={target.application_platform ?? ""} maxLength={7}
                    placeholder={t("builds.nonApplication")}
                    onChange={event => updateTarget({ ...target, application_platform: (event.target.value.toLowerCase() || null) as ApplicationPlatform | null })} />
                  <span id={applicationHintId} className="text-xs text-muted-foreground">
                    {t("buildGuide.applicationHint", { platforms: applicationPlatforms[target.os] })}
                  </span>
                </Field>
                <Field label={t("releaseFlow.artifactKey")}>
                  <Input value={target.artifact_key ?? ""} maxLength={63} placeholder={target.key}
                    onChange={event => updateTarget({ ...target, artifact_key: event.target.value || undefined })} />
                </Field>
                <Field label={t("releaseFlow.suffix")}>
                  <Input value={target.format_suffix ?? ""} maxLength={32} placeholder=".tar.gz"
                    onChange={event => updateTarget({ ...target, format_suffix: event.target.value || undefined })} />
                </Field>
              </fieldset>;
            })}
          </details>}
        </> : <>
          <fieldset className="guide-options mt-5">
            <legend className="mb-3 text-xs text-muted-foreground">{t("buildGuide.imagePlatforms")}</legend>
            {imagePlatforms.map(value => {
              const checked = choice.target.platforms.includes(value);
              return <label key={value} className="wizard-choice" data-selected={checked}>
                <input type="checkbox" checked={checked} onChange={event => {
                  const selected = event.target.checked
                    ? [...choice.target.platforms, value]
                    : choice.target.platforms.filter(item => item !== value);
                  update({ ...choice, target: { ...choice.target, platforms: selected } });
                }} />
                <span>{value}</span>
              </label>;
            })}
          </fieldset>
          <details className="wizard-advanced mt-5">
            <summary>{t("buildGuide.targetAdvanced")}</summary>
            <div className="mt-4">
              <Field label={t("releaseFlow.targetKey")}>
                <Input value={choice.target.key} maxLength={63}
                  onChange={event => update({ ...choice, target: { ...choice.target, key: event.target.value } })} />
              </Field>
            </div>
          </details>
        </>}
      </section>;
    })}
    <Button type="button" variant="secondary" className="w-full" disabled={total >= MAX_TARGETS} onClick={() => {
      const id = Math.max(...choices.map(choice => choice.id)) + 1;
      onChange([...choices, newChoice(id, preferred ? "native" : "image")]);
    }}><Plus aria-hidden="true" />{t("releaseFlow.addTarget")}</Button>
  </div>;
}
