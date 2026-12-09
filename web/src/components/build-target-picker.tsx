/**
 * [INPUT]: 依赖项目授权设备、构建平台合同与系统标志。
 * [OUTPUT]: 提供原生与 OCI 默认选择、平台多选与制品格式。
 * [POS]: 向导保留两类配置的草稿。Android ABI 独立于执行宿主。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useId, type ReactNode } from "react";
import { Field } from "@/components/common";
import { useUI } from "@/components/providers";
import { BuildPlatformIcon } from "@/components/ui/build-platform-icon";
import { Select } from "@/components/ui/select";
import { defaultBuildPlatform, hasBuildPlatform, type BuildPlatform } from "@/lib/build-platforms";
import { OCI_IMAGE_PLATFORMS, type AndroidAbi, type BuildTarget, type OciImagePlatform } from "@/lib/types";

type NativeTarget = Extract<BuildTarget, { kind: "native" }>;
type HostPlatform = Pick<BuildPlatform, "os" | "arch">;
type MobileApplication = "android" | "ios";

export type TargetChoice = {
  enabled: Record<BuildTarget["kind"], boolean>;
  nativeTargets: NativeTarget[];
  imagePlatforms: OciImagePlatform[];
};

const desktopOptions = [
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
  android: [".apk", ".tar.gz", ".zip"],
} as const;
const mobileFormats = {
  android: [".apk"],
  ios: [".ipa", ".zip"],
} as const;

const platformKey = ({ os, arch }: HostPlatform) => os === "android" ? `android-host-${arch}` : `${os}-${arch}`;

function nativeTarget(platform: HostPlatform, key = platformKey(platform), app?: MobileApplication, abi?: AndroidAbi): NativeTarget {
  return {
    kind: "native", key, os: platform.os, arch: platform.arch,
    application_platform: app ?? (platform.os === "darwin" ? "macos" : platform.os),
    artifact_key: key,
    ...(app ? { format_suffix: mobileFormats[app][0] } : {}),
    ...(abi ? { android_abi: abi } : {}),
  };
}

export function defaultTargetChoice(platform?: HostPlatform): TargetChoice {
  return {
    enabled: { native: !!platform, image: true },
    nativeTargets: platform ? [{ ...nativeTarget(platform), artifact_key: "app" }] : [],
    imagePlatforms: ["linux/amd64", "linux/arm64"],
  };
}

export const initialTarget: TargetChoice = { ...defaultTargetChoice(), enabled: { native: true, image: true } };

export function targetsForChoice(choice: TargetChoice): BuildTarget[] {
  const targets: BuildTarget[] = choice.enabled.native ? [...choice.nativeTargets] : [];
  if (choice.enabled.image && choice.imagePlatforms.length) {
    targets.push({ kind: "image", key: "image", platforms: choice.imagePlatforms });
  }
  return targets;
}

type NativeOption = {
  key: string;
  label: string;
  arch: string;
  icon: HostPlatform["os"] | MobileApplication;
  platform?: HostPlatform;
  app?: MobileApplication;
  abi?: AndroidAbi;
};

export function BuildTargetPicker({ choice, onChange, platforms, managedMacSigning, platformNotice }: {
  choice: TargetChoice;
  onChange: (value: TargetChoice) => void;
  platforms?: BuildPlatform[];
  managedMacSigning: boolean;
  platformNotice?: ReactNode;
}) {
  const { t } = useUI();
  const panelId = useId();
  const preferred = defaultBuildPlatform(platforms);
  const androidHosts = platforms?.filter(platform => platform.os === "linux" || platform.os === "darwin" || platform.os === "android");
  const androidHost = androidHosts?.find(platform =>
    platform.os === "linux" && platform.arch === "amd64" && platform.device_count > 0 && platform.online_count > 0
  ) ?? defaultBuildPlatform(androidHosts);
  const iosHost = defaultBuildPlatform(platforms?.filter(platform => platform.os === "darwin" && platform.arch === "arm64"));
  const nativeOptions: NativeOption[] = [
    ...desktopOptions.map(platform => ({
      key: platformKey(platform), label: t(`wizard.${platform.label}`),
      arch: platform.arch === "amd64" ? "x64" : "ARM64", icon: platform.os, platform,
    })),
    ...(hasBuildPlatform(platforms, "android", "arm64") ? [{ key: "android-host-arm64", label: t("wizard.platformAndroidHost"), arch: "ARM64", icon: "android" as const, platform: { os: "android", arch: "arm64" } as const }] : []),
    { key: "android-arm64", label: "Android · arm64-v8a", arch: "arm64-v8a", icon: "android", platform: androidHost, app: "android", abi: "arm64-v8a" },
    { key: "android-x86-64", label: "Android · x86_64", arch: "x86_64", icon: "android", platform: androidHost, app: "android", abi: "x86_64" },
    { key: "ios", label: "iOS · ARM64", arch: "ARM64", icon: "ios", platform: iosHost, app: "ios" },
  ];

  return <section className="guide-target" aria-label={t("releaseFlow.targets")}>
    <fieldset className="guide-options">
      <legend className="sr-only">{t("releaseFlow.targetKind")}</legend>
      {(["native", "image"] as const).map(kind => {
        const checked = choice.enabled[kind];
        const disabled = kind === "native" && !preferred && !checked;
        return <label key={kind} className="wizard-choice" data-selected={checked} data-disabled={disabled}>
          <input type="checkbox" checked={checked} disabled={disabled} aria-labelledby={`${panelId}-${kind}`}
            aria-describedby={`${panelId}-${kind}-description`}
            onChange={event => onChange({ ...choice, enabled: { ...choice.enabled, [kind]: event.target.checked } })} />
          <span>
            <span id={`${panelId}-${kind}`} className="block font-medium">{t(`releaseFlow.${kind}`)}</span>
            <span id={`${panelId}-${kind}-description`} className="wizard-choice-detail">{t(`buildGuide.${kind}Hint`)}</span>
          </span>
        </label>;
      })}
    </fieldset>
    {platformNotice}
    {choice.enabled.native && <section className="guide-target-platforms" aria-label={t("releaseFlow.native")}>
      <h3 className="text-sm font-medium">{t("releaseFlow.native")}</h3>
      <fieldset className="guide-platforms">
        <legend className="mb-3 text-xs text-muted-foreground">{t("buildGuide.platform")}</legend>
        {nativeOptions.map(({ key, label, arch, icon, platform, app, abi }) => {
          const checked = choice.nativeTargets.some(target => target.key === key);
          const authorized = !!platform && hasBuildPlatform(platforms, platform.os, platform.arch);
          const disabled = !checked && !authorized;
          return <label key={key} className="wizard-choice guide-native-platform" data-selected={checked} data-disabled={disabled}
            title={authorized ? label : `${label} · ${t("buildGuide.devicesMissing")}`}>
            <input type="checkbox" checked={checked} disabled={disabled} aria-label={label} onChange={event => {
              const nativeTargets = event.target.checked && platform
                ? [...choice.nativeTargets, nativeTarget(platform, key, app, abi)]
                : choice.nativeTargets.filter(target => target.key !== key);
              onChange({ ...choice, nativeTargets });
            }} />
            <BuildPlatformIcon platform={icon} />
            <span aria-hidden="true">{arch}</span>
          </label>;
        })}
      </fieldset>
      {!!choice.nativeTargets.length && <div className="grid gap-3 sm:grid-cols-2">
        {choice.nativeTargets.map(target => {
          const option = nativeOptions.find(option => option.key === target.key);
          const app = option?.app;
          const options = app ? mobileFormats[app] : desktopFormats[target.os];
          const label = t("buildGuide.artifactFormat", { target: option?.label ?? target.key });
          const managedMac = managedMacSigning && target.application_platform === "macos";
          return <Field key={target.key} label={label} hint={managedMac ? t("buildGuide.managedMacFormats") : undefined}>
            <Select aria-label={label} value={target.format_suffix ?? ""} disabled={options.length === 1}
              onChange={event => {
                const suffix = event.target.value || undefined;
                onChange({ ...choice, nativeTargets: choice.nativeTargets.map(item => item.key === target.key
                  ? { ...item, format_suffix: suffix }
                  : item) });
              }}>
              {!app && <option value="">{t("buildGuide.projectArtifact")}</option>}
              {options.map(suffix => <option key={suffix} value={suffix} disabled={managedMac && suffix === ".pkg"}>
                {app === "ios" && suffix === ".zip" ? t("buildGuide.iosSimulatorArchive") : suffix}
              </option>)}
            </Select>
          </Field>;
        })}
      </div>}
    </section>}
    {choice.enabled.image && <section className="guide-target-platforms" aria-label={t("releaseFlow.image")}>
      <h3 className="text-sm font-medium">{t("releaseFlow.image")}</h3>
      <fieldset className="guide-options">
        <legend className="mb-3 text-xs text-muted-foreground">{t("buildGuide.imagePlatforms")}</legend>
        {OCI_IMAGE_PLATFORMS.map(value => {
          const checked = choice.imagePlatforms.includes(value);
          return <label key={value} className="wizard-choice" data-selected={checked}>
            <input type="checkbox" checked={checked} onChange={event => {
              const imagePlatforms = event.target.checked
                ? [...choice.imagePlatforms, value]
                : choice.imagePlatforms.filter(platform => platform !== value);
              onChange({ ...choice, imagePlatforms });
            }} />
            <span>{value}</span>
          </label>;
        })}
      </fieldset>
    </section>}
  </section>;
}
