/**
 * [INPUT]: 依赖正式镜像列表与所属版本、来源构建路由。
 * [OUTPUT]: 展示固定行高的正式镜像目录，提供完整拉取引用复制。
 * [POS]: 项目镜像页与首读骨架共用表格。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";
import { useUI } from "@/components/providers";
import { CopyButton, Empty, TableSkeleton } from "@/components/common";
import { Link } from "@/lib/workspace";
import { buildPath, releasePath } from "@/lib/routes";
import type { ImageArtifact } from "@/lib/types";

export function ImageCatalog({ images }: { images?: ImageArtifact[] }) {
  const { t, date } = useUI();
  if (images?.length === 0) return <Empty title={t("images.empty")} detail={t("images.emptyDetail")} />;
  return <div className="table-scroll record-table delivery-image-table" tabIndex={0} role="region" aria-label={t("images.results")}><table>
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
    </table></div>;
}
