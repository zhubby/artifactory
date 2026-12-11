/**
 * [INPUT]: 依赖项目授权、工作空间设备目录与共享编辑表单。
 * [OUTPUT]: 展示项目设备和签名授权，在弹窗中修改配置。
 * [POS]: 项目资源页的授权摘要与编辑入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useEffect, useState } from "react";
import { Pencil } from "lucide-react";
import { ErrorBox, Loading } from "@/components/common";
import { ProjectForm } from "@/components/forms";
import { useUI } from "@/components/providers";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/dialog";
import { api, useRemote } from "@/lib/api";
import { asError } from "@/lib/errors";
import type { Node, Pool, Project } from "@/lib/types";

export function ProjectResources({ project, editable, reload }: {
  project: Project;
  editable: boolean;
  reload: () => void;
}) {
  const { t } = useUI();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [revision, setRevision] = useState(0);
  const mode = project.node_access?.mode ?? "pools";
  const ids = project.node_access?.ids ?? project.pool_ids;
  const pools = useRemote<Pool[]>((mode === "pools" && ids.length > 0) || open ? "/pools" : null, false);
  const nodeIds = mode === "nodes" ? ids.join(",") : "";
  const [nodeDetails, setNodeDetails] = useState<{
    ids: string;
    names?: Map<string, string>;
    error?: Error;
  }>();
  useEffect(() => {
    if (!nodeIds) return;
    const controller = new AbortController();
    async function loadNames() {
      const wanted = new Set(nodeIds.split(","));
      const names = new Map<string, string>();
      const limit = 500;
      for (let offset = 0; names.size < wanted.size; offset += limit) {
        const nodes = await api<Node[]>(`/nodes?limit=${limit}&offset=${offset}`, { signal: controller.signal });
        for (const node of nodes) {
          if (wanted.has(node.id)) names.set(node.id, node.name);
        }
        if (nodes.length < limit) break;
      }
      if (!controller.signal.aborted) setNodeDetails({ ids: nodeIds, names });
    }
    void loadNames().catch(error => {
      if (!controller.signal.aborted && error?.name !== "AbortError")
        setNodeDetails({ ids: nodeIds, error: asError(error) });
    });
    return () => controller.abort();
  }, [nodeIds, revision]);
  const currentNodes = nodeDetails?.ids === nodeIds ? nodeDetails : undefined;
  const names = mode === "pools"
    ? pools.data && new Map(pools.data.map(pool => [pool.id, pool.name]))
    : currentNodes?.names;
  const lookupError = mode === "pools" ? pools.error : currentNodes?.error;
  const modeLabel = t(mode === "pools" ? "projects.pools" : "navigation.nodes");

  return (
    <section className="panel management-section">
      <div className="settings-editor-heading">
        <h2>{t("workspace.section_resources")}</h2>
        {editable && (
          <Button type="button" variant="secondary" aria-haspopup="dialog" onClick={() => setOpen(true)}>
            <Pencil aria-hidden="true" />{t("workspace.editResources")}
          </Button>
        )}
      </div>
      <dl className="settings-readout">
        <div><dt>{t("workspaces.deviceMode")}</dt><dd>{modeLabel}</dd></div>
        <div>
          <dt>{modeLabel}</dt>
          <dd>
            {ids.length === 0 ? t("common.none") : !names && !lookupError ? t("common.awaitingData") : (
              <ul aria-label={modeLabel}>
                {ids.map(id => <li key={id}>{names?.get(id) ?? id}</li>)}
              </ul>
            )}
          </dd>
        </div>
        <div>
          <dt>{t("projects.signing")}</dt>
          <dd>{project.signing_profiles.length ? (
            <ul aria-label={t("projects.signing")}>
              {project.signing_profiles.map(profile => <li className="font-mono" key={profile}>{profile}</li>)}
            </ul>
          ) : t("common.none")}</dd>
        </div>
      </dl>
      {!names && lookupError && <>
        <ErrorBox message={lookupError} />
        <Button type="button" variant="secondary" onClick={() => {
          if (mode === "pools") void pools.reload();
          else {
            setNodeDetails(undefined);
            setRevision(value => value + 1);
          }
        }}>{t("common.retry")}</Button>
      </>}
      {!editable && project.status === "active" && <p className="mt-4 text-sm text-muted-foreground">{t("workspaces.resourcesAdminOnly")}</p>}
      <Modal
        open={editable && open}
        onOpenChange={setOpen}
        title={t("workspace.editResources")}
        description={t("workspaces.deviceDetail")}
        size="wizard"
        dismissible={!saving}
      >
        {editable && open && (pools.data ? (
          <ProjectForm
            section="resources"
            project={project}
            pools={pools.data}
            modalCancel
            disabled={saving}
            onSubmittingChange={setSaving}
            done={() => { setOpen(false); reload(); }}
          />
        ) : pools.error ? (
          <>
            <ErrorBox message={pools.error} />
            <Button variant="secondary" onClick={() => void pools.reload()}>{t("common.retry")}</Button>
          </>
        ) : <Loading variant="form" />)}
      </Modal>
    </section>
  );
}
