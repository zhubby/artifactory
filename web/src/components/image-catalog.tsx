/**
 * [INPUT]: 依赖项目镜像目录 API 和构建路由。
 * [OUTPUT]: 展示固定行高的正式镜像目录，提供完整拉取引用复制。
 * [POS]: 与原生制品共享项目制品仓库页面。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import { useUI } from "@/components/providers";
import { CopyButton, Empty, ErrorBox, SectionTitle, TableSkeleton } from "@/components/common";
import { useRemote } from "@/lib/api";
import { Link } from "@/lib/tenant";
import { buildPath, releasePath } from "@/lib/routes";
import type { ImageArtifact } from "@/lib/types";

export function ImageCatalog({ projectId, query, order }: { projectId: string; query: string; order: string }) {
  const { t, date } = useUI();
  const remote = useRemote<ImageArtifact[]>(`/images?project_id=${projectId}`);
  const images = remote.data?.filter(image => [image.name, image.repository, image.digest, image.target].some(value => value?.toLowerCase().includes(query.toLowerCase())))
    .sort((a, b) => (Date.parse(b.created_at) - Date.parse(a.created_at)) * (order === "newest" ? 1 : -1));
  return <section className="panel mt-5">
    <SectionTitle title={t("images.results")} />
    <ErrorBox message={remote.error} />
    {remote.error && !images ? null : images?.length === 0 ? <Empty title={t("images.empty")} detail={t("images.emptyDetail")} /> : <div className="table-scroll record-table delivery-image-table" tabIndex={0} role="region" aria-label={t("images.results")}><table>
      <thead><tr><th>{t("images.name")}</th><th>{t("images.repository")}</th><th>{t("images.platforms")}</th><th>{t("images.sourceBuild")}</th><th>{t("images.createdAt")}</th></tr></thead>
      {images ? <tbody>{images.map(image => {
        const ref = `${image.registry ? image.registry.replace(/^https?:\/\//, "").replace(/\/$/, "") + "/" : ""}${image.repository}@${image.digest}`;
        return <tr key={image.id}>
          <td><span className="record-line" title={image.name}>{image.name}</span><Link className="record-link mt-1 text-xs" title={image.release_version} href={releasePath(image.project_slug,image.release_id)}><span className="record-line">{image.release_version}</span></Link></td>
          <td>
            <div className="flex items-center gap-2">
              <code className="record-line text-xs" title={ref}>{ref}</code>
              <CopyButton value={ref} />
            </div>
          </td>
          <td title={image.platforms.map(item => item.platform).join(" · ")}>{image.platforms.map(item => item.platform).join(" · ")}</td>
          <td><Link href={buildPath(image.project_slug, image.build_number,image.release_id)}>#{image.build_number}</Link></td><td>{date(image.created_at)}</td>
        </tr>;
      })}</tbody> : <TableSkeleton columns={["stacked", "text", "text", "text", "text"]} />}
    </table></div>}
  </section>;
}
