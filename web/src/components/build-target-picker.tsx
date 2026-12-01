/**
 * [INPUT]: 依赖项目授权设备平台、构建目标合同与共享控件。
 * [OUTPUT]: 提供平台多选、原生制品格式和自然语言要求。
 * [POS]: 按所选平台生成独立目标，分别记录移动应用平台与执行宿主。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { Plus, Trash2 } from "lucide-react";
import { Field } from "@/components/common";
import { useUI } from "@/components/providers";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { defaultBuildPlatform, hasBuildPlatform, type BuildPlatform } from "@/lib/build-platforms";
import type { BuildTarget } from "@/lib/types";

type NativeTarget = Extract<BuildTarget, { kind: "native" }>;
type ImageTarget = Extract<BuildTarget, { kind: "image" }>;
type HostPlatform = Pick<BuildPlatform, "os" | "arch">;
type MobileApplication = "android" | "ios";

export type TargetChoice = { id: number; instructions: string } & (
  | { kind: "native"; targets: NativeTarget[] }
  | { kind: "image"; target: ImageTarget }
);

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
const desktopFormats = {
  linux: [".deb", ".rpm", ".AppImage", ".tar.gz"],
  darwin: [".pkg", ".dmg", ".zip"],
  windows: [".msi", ".exe", ".zip"],
} as const;
const mobileFormats = {
  android: [".apk"],
  ios: [".ipa", ".zip"],
} as const;

const platformKey = ({ os, arch }: HostPlatform) => `${os}-${arch}`;
const targetPreset = (target: NativeTarget) => target.application_platform === "android" || target.application_platform === "ios"
  ? target.application_platform
  : platformKey(target);

function nativeTarget(platform: HostPlatform, key = platformKey(platform), app?: MobileApplication): NativeTarget {
  return {
    kind: "native", key, os: platform.os, arch: platform.arch,
    application_platform: app ?? (platform.os === "darwin" ? "macos" : platform.os),
    artifact_key: key,
    ...(app ? { format_suffix: mobileFormats[app][0] } : {}),
  };
}

export function defaultTargetChoice(platform?: HostPlatform): TargetChoice {
  return platform
    ? { id: 0, instructions: "", kind: "native", targets: [{ ...nativeTarget(platform), artifact_key: "app" }] }
    : { id: 0, instructions: "", kind: "image", target: { kind: "image", key: "image", platforms: [...imagePlatforms] } };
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

export function BuildTargetPicker({ choices, onChange, platforms, managedMacSigning }: {
  choices: TargetChoice[];
  onChange: (value: TargetChoice[]) => void;
  platforms?: BuildPlatform[];
  managedMacSigning: boolean;
}) {
  const { t } = useUI();
  const preferred = defaultBuildPlatform(platforms);
  const targets = targetsForChoices(choices);
  const total = choices.reduce((count, choice) =>
    count + (choice.kind === "native" ? Math.max(1, choice.targets.length) : 1), 0);
  const androidHosts = platforms?.filter(platform => platform.os !== "windows");
  const androidHost = androidHosts?.find(platform =>
    platform.os === "linux" && platform.arch === "amd64" && platform.device_count > 0 && platform.online_count > 0
  ) ?? defaultBuildPlatform(androidHosts);
  const iosHost = defaultBuildPlatform(platforms?.filter(platform => platform.os === "darwin" && platform.arch === "arm64"));
  const nativeOptions: { key: string; label: string; platform?: HostPlatform; app?: MobileApplication }[] = [
    ...presets.map(preset => ({ key: platformKey(preset), label: t(`wizard.${preset.label}`), platform: preset })),
    { key: "android", label: "Android", platform: androidHost, app: "android" },
    { key: "ios", label: "iOS", platform: iosHost, app: "ios" },
  ];

  function update(choice: TargetChoice) {
    onChange(choices.map(item => item.id === choice.id ? choice : item));
  }

  function newChoice(id: number, kind: TargetChoice["kind"], instructions = ""): TargetChoice {
    const existing = targetsForChoices(choices.filter(choice => choice.id !== id));
    if (kind === "image") {
      const key = uniqueKey("image", existing);
      return { id, instructions, kind, target: { kind, key, platforms: [...imagePlatforms] } };
    }
    const selected = preferred ? [nativeTarget(preferred, uniqueKey(platformKey(preferred), existing))] : [];
    return { id, instructions, kind, targets: selected };
  }

  return <div className="space-y-5">
    {choices.map((choice, index) => {
      const title = t("releaseFlow.targetNumber", { number: index + 1 });
      return <section key={choice.id} className="guide-target" aria-label={title}>
        <div className="flex items-center justify-between gap-3">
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
                onChange={() => update(newChoice(choice.id, kind, choice.instructions))} />
              <span>
                <span className="block font-medium">{t(`releaseFlow.${kind}`)}</span>
                <span className="wizard-choice-detail">{t(`buildGuide.${kind}Hint`)}</span>
              </span>
            </label>;
          })}
        </fieldset>
        {choice.kind === "native" ? <>
          <fieldset className="guide-platforms">
            <legend className="mb-3 text-xs text-muted-foreground">{t("buildGuide.platform")}</legend>
            {nativeOptions.map(({ key, label, platform, app }) => {
              const checked = choice.targets.some(target => targetPreset(target) === key);
              const authorized = !!platform && hasBuildPlatform(platforms, platform.os, platform.arch);
              const disabled = !checked && (!authorized || (total >= MAX_TARGETS && choice.targets.length > 0));
              return <label key={key} className="wizard-choice" data-selected={checked} data-disabled={disabled}
                title={!authorized ? t("buildGuide.devicesMissing") : undefined}>
                <input type="checkbox" checked={checked} disabled={disabled} onChange={event => {
                  const selected = event.target.checked && platform
                    ? [...choice.targets, nativeTarget(platform, uniqueKey(key, targets), app)]
                    : choice.targets.filter(target => targetPreset(target) !== key);
                  update({ ...choice, targets: selected });
                }} />
                <span>{label}</span>
              </label>;
            })}
          </fieldset>
          {!!choice.targets.length && <div className="grid gap-3 sm:grid-cols-2">
            {choice.targets.map(target => {
              const preset = targetPreset(target);
              const options = preset === "ios" || preset === "android"
                ? mobileFormats[preset]
                : desktopFormats[target.os];
              const label = t("buildGuide.artifactFormat", { target: nativeOptions.find(option => option.key === preset)?.label ?? target.key });
              const managedMac = managedMacSigning && target.application_platform === "macos";
              return <Field key={target.key} label={label} hint={managedMac ? t("buildGuide.managedMacFormats") : undefined}>
                <Select aria-label={label} value={target.format_suffix ?? ""}
                  onChange={event => {
                    const suffix = event.target.value || undefined;
                    update({ ...choice, targets: choice.targets.map(item => item.key === target.key
                      ? { ...item, format_suffix: suffix }
                      : item) });
                  }}>
                  {preset !== "ios" && preset !== "android" && <option value="">{t("buildGuide.projectArtifact")}</option>}
                  {options.map(suffix => <option key={suffix} value={suffix} disabled={managedMac && suffix === ".pkg"}>
                    {preset === "ios" && suffix === ".zip" ? t("buildGuide.iosSimulatorArchive") : suffix}
                  </option>)}
                </Select>
              </Field>;
            })}
          </div>}
        </> : (
          <fieldset className="guide-options">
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
        )}
        <Field label={t("buildGuide.targetAdvanced")} hint={t("buildGuide.targetAdvancedHint")}>
          <Textarea name="targetInstructions" className="font-sans text-sm" rows={3}
            aria-label={t("buildGuide.targetAdvanced")}
            value={choice.instructions} placeholder={t("buildGuide.targetAdvancedPlaceholder")}
            onChange={event => update({ ...choice, instructions: event.target.value })} />
        </Field>
      </section>;
    })}
    <Button type="button" variant="secondary" className="w-full" disabled={total >= MAX_TARGETS} onClick={() => {
      const id = Math.max(...choices.map(choice => choice.id)) + 1;
      onChange([...choices, newChoice(id, preferred ? "native" : "image")]);
    }}><Plus aria-hidden="true" />{t("releaseFlow.addTarget")}</Button>
  </div>;
}
