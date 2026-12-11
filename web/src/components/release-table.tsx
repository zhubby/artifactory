/**
 * [INPUT]: 依赖完整 Release 摘要与版本路由。
 * [OUTPUT]: 提供版本状态、说明展开和按版本发起构建的操作列。
 * [POS]: 项目版本列表与首读骨架共用表格。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import { useUI } from "@/components/providers";
import { Fragment, useId, useState } from "react";
import { ChevronDown, Play } from "lucide-react";
import { Empty, Status, TableSkeleton } from "@/components/common";
import { Button } from "@/components/ui/button";
import { releaseDisplayStatus } from "@/lib/releases";
import { releasePath } from "@/lib/routes";
import { Link } from "@/lib/workspace";
import type { Release } from "@/lib/types";

export function ReleaseTable({ releases, onStartBuild }: { releases?: Release[]; onStartBuild?: (id: string) => void }) {
  const { t } = useUI();
  const tableId = useId();
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  if (releases?.length === 0) return <Empty title={t("releases.empty")} detail={t("releaseFlow.emptyHint")} />;
  return (
    <div className="table-scroll record-table delivery-release-table" tabIndex={0} role="region" aria-label={t("navigation.releases")}>
      <table>
        <thead><tr><th>{t("releaseFlow.version")}</th><th>{t("common.status")}</th><th>{t("releaseFlow.notes")}</th><th>{t("releaseFlow.buildHistory")}</th><th>{t("common.action")}</th></tr></thead>
        {releases ? <tbody>{releases.map(release => {
          const open = !!expanded[release.id];
          const notesId = `${tableId}-${release.id}`;
          const versionId = `${notesId}-version`;
          return <Fragment key={release.id}>
            <tr>
              <td><Link id={versionId} className="record-link font-mono text-primary" href={releasePath(release.project_slug, release.id)} title={release.version}><span className="record-line">{release.version}</span></Link></td>
              <td><Status value={releaseDisplayStatus(release.status)} /></td>
              <td>{release.notes ? (
                <button type="button" className="release-notes-toggle" aria-expanded={open} aria-controls={notesId}
                  onClick={() => setExpanded(previous => ({ ...previous, [release.id]: !previous[release.id] }))}>
                  <span className="record-line release-notes-preview">{release.notes}</span>
                  <span className="release-notes-action">
                    {t(open ? "buildDetail.collapseSummary" : "buildDetail.expandSummary")}
                    <ChevronDown size={14} aria-hidden="true" />
                  </span>
                </button>
              ) : <span className="record-line text-muted-foreground">{t("releaseFlow.noNotes")}</span>}</td>
              <td>{release.build_count}</td>
              <td>{onStartBuild && release.status === "draft" ? (
                <Button type="button" variant="secondary" size="sm" aria-haspopup="dialog" aria-describedby={versionId}
                  className="release-build-action" onClick={() => onStartBuild(release.id)}>
                  <Play aria-hidden="true" />{t("builds.start")}
                </Button>
              ) : <span className="text-muted-foreground">—</span>}</td>
            </tr>
            {release.notes && <tr hidden={!open} id={notesId} className="record-detail">
              <td colSpan={5}><p className="release-notes-body whitespace-pre-wrap text-sm">{release.notes}</p></td>
            </tr>}
          </Fragment>;
        })}</tbody> : <TableSkeleton columns={["text", "icon", "text", "text", "text"]} />}
      </table>
    </div>
  );
}
