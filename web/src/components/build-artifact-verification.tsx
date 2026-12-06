/**
 * [INPUT]: 依赖构建制品、核验活动、版本状态和项目构建权限。
 * [OUTPUT]: 展示每个候选制品的校验回执并重试失败的核验。
 * [POS]: 构建产出标签中的发布前核验入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { useState } from "react";
import { CopyButton, ErrorBox, SectionTitle, Status } from "@/components/common";
import { useUI } from "@/components/providers";
import { Button } from "@/components/ui/button";
import { mutation } from "@/lib/api";
import type { ArtifactVerification, BuildActivity } from "@/lib/build-activity";
import { asError } from "@/lib/errors";
import { notify } from "@/lib/notify";
import type { Build } from "@/lib/types";
import { bytes, short } from "@/lib/utils";

const retryable = new Set(["failed", "canceled", "lost"]);

export function BuildArtifactVerification({ build, activity, waiting, retryAllowed, refresh }: {
  build: Build;
  activity?: BuildActivity;
  waiting: boolean;
  retryAllowed: boolean;
  refresh: () => Promise<void>;
}) {
  const { t, date } = useUI();
  const [pending, setPending] = useState<string>();
  const [failure, setFailure] = useState<Error>();
  const verifications = activity?.artifact_verifications ?? [];
  const rule = activity?.artifact_verification_rule;
  if (!verifications.length && !waiting) return null;

  async function retry(verification: ArtifactVerification) {
    setPending(verification.id);
    setFailure(undefined);
    try {
      await mutation(`/builds/${build.id}/artifact-verifications/${verification.id}/retry`, {});
      notify.success(t("artifactVerification.queued"));
      await refresh();
    } catch (error) {
      setFailure(asError(error));
    } finally {
      setPending(undefined);
    }
  }

  return <section className="mt-4 min-w-0 border-t border-border" aria-label={t("artifactVerification.title")}>
    <SectionTitle title={t("artifactVerification.title")} detail={t("artifactVerification.description")} />
    <ErrorBox message={failure} />
    {waiting && <p role="status" className="px-4 py-3 text-sm text-muted-foreground">{t("artifactVerification.awaiting")}</p>}
    <ul className="divide-y divide-border">
      {verifications.map(item => {
        const artifact = build.artifacts?.find(artifact => artifact.id === item.artifact_id);
        const filename = artifact && (artifact.delivery_filename || artifact.path).split(/[\\/]/).pop();
        const name = filename || item.artifact_id;
        const timestamp = item.finished_at ?? item.created_at;
        return <li key={item.id} className="min-w-0 space-y-2 px-4 py-3 text-sm">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <strong className="min-w-0 wrap-anywhere font-medium">{name}</strong>
            <Status value={item.state === "leased" ? "running" : item.state} small />
            {retryAllowed && rule === item.rule && retryable.has(item.state) && <Button
              variant="secondary"
              size="sm"
              className="sm:ms-auto max-sm:min-h-11"
              disabled={pending !== undefined}
              aria-label={t("artifactVerification.retryFile", { name })}
              onClick={() => void retry(item)}
            >{pending === item.id ? t("common.processing") : t("common.retry")}</Button>}
          </div>
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span>{item.target}</span>
            <span>{item.rule}</span>
            {item.evidence?.native && <span title={item.evidence.native.node_id}>{item.evidence.native.recipe}</span>}
            {item.evidence && <span>{bytes(item.evidence.size)}</span>}
            <time dateTime={timestamp}>{date(timestamp)}</time>
          </div>
          <div className="flex min-w-0 items-center gap-2 text-xs">
            <code className="min-w-0 wrap-anywhere" title={item.sha256}>{t("artifactVerification.digest")} {short(item.sha256)}…{item.sha256.slice(-8)}</code>
            <CopyButton value={item.sha256} />
          </div>
          {item.error && <p className="wrap-anywhere text-xs text-muted-foreground">{item.error}</p>}
        </li>;
      })}
    </ul>
  </section>;
}
