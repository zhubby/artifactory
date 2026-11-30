/**
 * [INPUT]: 依赖设备运行版本和统一 SemVer 校验。
 * [OUTPUT]: 比较目标与设备版本优先级，兼容历史标签和构建元数据。
 * [POS]: OTA 展示的纯版本边界；服务端决定目标和升级准入。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { compareReleaseVersions, isReleaseVersion } from "@/lib/releases";

export function emissaryProductVersion(value: string): string | undefined {
  const unprefixed = value.replace(/^(?:emissary-v|v)/, "");
  if (unprefixed.length > 100) return;
  const parts = unprefixed.split("+");
  if (parts.length > 2 || (parts.length === 2 && !/^[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*$/.test(parts[1]))) return;
  return isReleaseVersion(parts[0]) ? parts[0] : undefined;
}

export function compareEmissaryVersion(value: string, target: string): number | undefined {
  const current = emissaryProductVersion(value);
  if (current !== undefined && isReleaseVersion(target)) {
    return compareReleaseVersions(current, target);
  }
}
