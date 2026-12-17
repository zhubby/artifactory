/**
 * [INPUT]: 依赖独立构建目标摘要与含 Release 归属的构建列表。
 * [OUTPUT]: 首两列提供构建编号、版本与状态。编号和行尾链接进入同一详情。
 * [POS]: 版本工作台与项目聚合共用的构建入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { buildTargetSummary } from "@/lib/build-targets";
import { useUI } from "@/components/providers";

import { Link } from "@/lib/workspace";
import { buildPath } from "@/lib/routes";
import { ArrowUpRight, GitBranch, GitCommitHorizontal } from "lucide-react";
import { Empty, Status, TableSkeleton } from "@/components/common";
import { elapsed, short } from "@/lib/utils";
import type { Build } from "@/lib/types";

export function BuildTable({ builds }: { builds?: Build[] }) {
  const { t, date } = useUI();
  if (builds?.length === 0)
    return <Empty title={t("builds.empty")} detail={t("builds.emptyDetail")} />;
  return (
    <div className="table-scroll record-table delivery-build-table" tabIndex={0} role="region" aria-label={t("releaseFlow.buildHistory")}>
      <table>
        <thead>
          <tr>
            <th>{t("builds.numberVersion")}</th>
            <th>{t("builds.buildStatus")}</th>
            <th>{t("builds.source")}</th>
            <th>{t("releaseFlow.targets")}</th>
            <th>{t("builds.duration")}</th>
            <th>{t("common.createdAt")}</th>
            <th />
          </tr>
        </thead>
        {builds ? <tbody>
          {builds.map((build) => {
            const targets = buildTargetSummary(build);
            return (
            <tr key={build.id}>
              <td>
                <Link
                  href={buildPath(build.project_slug, build.number, build.release_id)}
                  className="record-link build-number-link font-medium hover:text-primary"
                  title={build.project_name}
                >
                  <span className="record-line">#{build.number}</span>
                  {build.release_version && (
                    <span className="record-line font-mono text-code text-muted-foreground" title={build.release_version}>
                      {build.release_version}
                    </span>
                  )}
                </Link>
              </td>
              <td><Status value={build.status} /></td>
              <td>
                <div className="flex items-center gap-1.5 text-xs">
                  <GitBranch size={12} className="shrink-0" aria-hidden="true" />
                  <span className="record-line" title={build.requested_ref}>{build.requested_ref}</span>
                </div>
                <div className="mt-1.5 flex items-center gap-1.5 font-mono text-code text-muted-foreground">
                  <GitCommitHorizontal size={12} className="shrink-0" aria-hidden="true" />
                  <span className="record-line" title={build.commit_sha || undefined}>{short(build.commit_sha)}</span>
                </div>
              </td>
              <td>
                <span className="record-line text-xs" title={targets}>{targets}</span>
              </td>
              <td className="font-mono text-code text-muted-foreground">
                {elapsed(build.created_at, build.finished_at)}
              </td>
              <td className="font-mono text-code text-muted-foreground">
                {date(build.created_at)}
              </td>
              <td>
                <Link
                  className="delivery-row-link inline-flex size-11 items-center justify-center rounded-full text-muted-foreground hover:bg-secondary hover:text-primary"
                  href={buildPath(build.project_slug, build.number, build.release_id)}
                  aria-label={t("builds.view", { id: build.number })}
                >
                  <ArrowUpRight size={16} />
                </Link>
              </td>
            </tr>
            );
          })}
        </tbody> : <TableSkeleton columns={["stacked", "icon", "stacked", "text", "text", "text", "icon"]} />}
      </table>
    </div>
  );
}
