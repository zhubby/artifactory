/**
 * [INPUT]: 依赖工作空间下载 API、全局通知和带验签证据的制品类型。
 * [OUTPUT]: 提供标题、骨架、共享状态、可指定无障碍名称的复制按钮与制品验签表。
 * [POS]: 业务页面复用的展示与反馈边界。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import { api } from "@/lib/api";

import { useUI } from "@/components/providers";

import { CircleDashed, Copy, Download } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Status } from "@/components/ui/status";
import { cn } from "@/lib/utils";
import type { Artifact, ApplicationPlatform, TargetPlatform } from "@/lib/types";
import { bytes, short } from "@/lib/utils";
import { asError } from "@/lib/errors";
import { notify } from "@/lib/notify";
import { ErrorNotification } from "@/components/notifications";

export function TargetPlatformLabel({ target }: { target: TargetPlatform }) {
  const { t } = useUI();
  const platforms: Record<ApplicationPlatform, string> = {
    macos: "macOS", ios: "iOS", android: "Android", linux: "Linux", windows: "Windows",
  };
  const application = target.application_platform ? platforms[target.application_platform] : t("builds.nonApplication");
  return <span>{application} · {t("builds.hostPlatform", { os: target.os, arch: target.arch })}</span>;
}

export { Status } from "@/components/ui/status";

export function Empty({
  title,
  detail,
  action,
}: {
  title: string;
  detail: string;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <div className="mb-4 flex size-11 items-center justify-center rounded-xl border border-border bg-secondary">
        <CircleDashed size={22} />
      </div>
      <h3 className="font-medium text-foreground">{title}</h3>
      <p className="mt-2 max-w-md text-sm leading-6">{detail}</p>
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}
export function Loading({
  variant = "list",
  children,
}: {
  variant?: "list" | "detail" | "form" | "log";
  children?: ReactNode;
}) {
  if (children) return <LoadingFrame className="skeleton-content">{children}</LoadingFrame>;
  return (
    <LoadingFrame className={`skeleton-${variant}`}>
      <div className="skeleton-layout">
        {Array.from({ length: variant === "log" ? 7 : 3 }, (_, index) => (
          <div className="skeleton-row" key={index}>
            {variant === "list" && <SkeletonBlock className="skeleton-icon" />}
            <div className="skeleton-copy">
              <SkeletonBlock className="skeleton-title" />
              {variant !== "log" && <SkeletonBlock className="skeleton-caption" />}
            </div>
            {variant === "detail" && <SkeletonBlock className="skeleton-value" />}
          </div>
        ))}
      </div>
    </LoadingFrame>
  );
}

export function SkeletonBlock({ className }: { className?: string }) {
  return <span aria-hidden="true" className={cn("skeleton-block", className)} />;
}

function LoadingFrame({ className, children }: {
  className?: string;
  children: ReactNode;
}) {
  const { t } = useUI();
  return (
    <div role="status" aria-busy="true" className={cn("loading-state", className)}>
      <span className="sr-only">{t("common.loading")}</span>
      <div aria-hidden="true">{children}</div>
    </div>
  );
}

export function TableSkeleton({ columns }: { columns: readonly ("text" | "stacked" | "icon")[] }) {
  const { t } = useUI();
  return <tbody className="loading-state skeleton-table-body" aria-busy="true" aria-label={t("common.loading")}>
    {[0, 1, 2].map(row => <tr key={row} aria-hidden="true">
      {columns.map((cell, column) => <td key={column}>
        {cell === "icon" ? <SkeletonBlock className="mx-auto size-4 rounded-full" /> : <>
          <SkeletonBlock className="w-3/4" />
          {cell === "stacked" && <SkeletonBlock className="mt-2 h-2 w-1/2" />}
        </>}
      </td>)}
    </tr>)}
  </tbody>;
}
export function ErrorBox({ message }: { message?: string | Error | null }) {
  return <ErrorNotification message={message} />;
}
export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label className="grid gap-2 text-sm">
      <span className="font-medium">{label}</span>
      {children}
      {hint && (
        <span className="text-xs leading-5 text-muted-foreground">{hint}</span>
      )}
    </label>
  );
}
export function PageTitle({
  eyebrow,
  title,
  description,
  titleAccessory,
  children,
}: {
  eyebrow?: string;
  title: string;
  description?: ReactNode;
  titleAccessory?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className={cn("page-title", !eyebrow && "page-title-compact")}>
      <div>
        {eyebrow && <p className="eyebrow">{eyebrow}</p>}
        <div className="page-title-heading"><h1>{title}</h1>{titleAccessory}</div>
        {description && <p className="mt-2 text-sm leading-6 text-muted-foreground">
          {description}
        </p>}
      </div>
      {children && <div className="page-actions">{children}</div>}
    </div>
  );
}
export function SectionTitle({
  title,
  detail,
  live = false,
  children,
}: {
  title: string;
  detail?: string;
  live?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="section-title">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2>{title}</h2>
        {detail && (
          <span
            className={cn(
              "text-xs text-muted-foreground",
              !live && "hidden sm:block",
            )}
          >
            {detail}
          </span>
        )}
      </div>
      {children}
    </div>
  );
}
export function CopyButton({ value, label }: { value: string; label?: string }) {
  const { t } = useUI();
  return (
    <Button
      variant="ghost"
      size="icon"
      type="button"
      title={label}
      aria-label={label ?? t("common.copy")}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          notify.success(t("common.copied"));
        } catch (error) {
          notify.error(asError(error));
        }
      }}
    >
      <Copy />
    </Button>
  );
}
export function ArtifactTable({ artifacts }: { artifacts?: Artifact[] }) {
  const { t } = useUI();
  const [error, setError] = useState<Error>();
  if (artifacts?.length === 0) return <Empty title={t("builds.noArtifacts")} detail={t("builds.noArtifactsDetail")} />;
  return (
    <div>
      <ErrorBox message={error} />
      <div className="table-scroll record-table delivery-artifact-table" tabIndex={0} role="region" aria-label={t("artifacts.files")}>
        <table>
          <thead>
            <tr>
              <th>{t("artifacts.target")}</th>
              <th>{t("common.size")}</th>
              <th>SHA-256</th>
              <th>{t("signing.status")}</th>
              <th className="text-right">{t("common.download")}</th>
            </tr>
          </thead>
          {artifacts ? <tbody>
            {artifacts.map((artifact) => {
              const filename = (artifact.delivery_filename || artifact.path).split(/[\\/]/).pop() || "—";
              const target = artifact.target + (artifact.release_version ? ` · ${artifact.release_version}` : "");
              return <tr key={artifact.id}>
                <td>
                  <div className="record-line font-medium" title={filename}>{filename}</div>
                  <div className="record-line mt-1 font-mono text-code text-muted-foreground" title={target}>{target}</div>
                </td>
                <td className="font-mono text-code">{bytes(artifact.size)}</td>
                <td>
                  <span
                    title={artifact.sha256}
                    className="font-mono text-code text-muted-foreground"
                  >
                    {short(artifact.sha256)}…{artifact.sha256.slice(-8)}
                  </span>
                </td>
                <td>
                  {artifact.signing ? (
                    <div>
                      <div className="artifact-signature-states">
                        <Status small value="verified" label={t("signing.verified")} />
                        <Status
                          small
                          appearance="text"
                          value={artifact.signing.notarized ? "notarized" : "not_requested"}
                          label={t(artifact.signing.notarized ? "signing.notarized" : "signing.notarizationNotRequired")}
                        />
                      </div>
                      <div className="mt-1 flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                        <span className="record-line" title={artifact.signing.profile}>{artifact.signing.profile}</span>
                        <code className="flex-none font-mono" title={artifact.signing.fingerprint_sha256}>
                          {artifact.signing.fingerprint_sha256.slice(0, 16)}…
                        </code>
                      </div>
                    </div>
                  ) : (
                    <Status small value="unverified" label={t("signing.noEvidence")} />
                  )}
                </td>
                <td className="text-right">
                  <Button variant="ghost" size="icon" asChild>
                    <a
                      href="#"
                      onClick={(event) => {
                        event.preventDefault();
                        setError(undefined);
                        void api<{ url: string }>(
                          `/artifacts/${artifact.id}/download`,
                        )
                          .then((result) => {
                            notify.success(t("common.downloadStarted"));
                            window.location.assign(result.url);
                          })
                          .catch((error) => setError(asError(error)));
                      }}
                      aria-label={t("artifacts.download", {
                        path: filename,
                      })}
                    >
                      <Download />
                    </a>
                  </Button>
                </td>
              </tr>;
            })}
          </tbody> : <TableSkeleton columns={["stacked", "text", "text", "icon", "icon"]} />}
        </table>
      </div>
    </div>
  );
}
