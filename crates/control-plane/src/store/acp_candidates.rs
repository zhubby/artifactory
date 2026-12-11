//! [INPUT]: 依赖构建授权、固定源码、设备会话与规划目标。
//! [OUTPUT]: 提供预检目标声明与诊断、预检、试跑和维护的候选查询。
//! [POS]: 区分首次维护准入与已签发工单的持续授权。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{
    ControlStore,
    acp::{Candidate, Task, TaskKind},
};
use anyhow::Result;
use artifactory_database::{params, sql};
use serde_json::Value;
use uuid::Uuid;

pub(super) const DIAGNOSTIC_CANDIDATES: &str = "
    SELECT jsonb_build_object(
        'workspace_id',t.id,'build_id',b.id,'attempt_id',a.id,'target',j.target,
        'node_id',n.id,'startup_id',n.startup_id,'control_session',n.active_session,
        'source_digest',s.digest,'catalog',n.metadata->'emissary.acp',
        'observation',n.diagnostics->'acp','model_origins',t.acp_policy->'model_origins',
        'default_model_url',(SELECT base_url FROM model_profiles WHERE workspace_id=t.id AND is_default AND enabled),
        'adapter_priority',p.acp_policy->'adapter_priority',
        'trial_recipes',CASE WHEN n.capabilities @> '[\"acp-source-trial-v1\"]'
            THEN n.metadata->'emissary.acp.source_trials.v1' END,
        'trial_adapters',n.metadata->'emissary.acp_preflight_adapters',
        'base_plan_sha256',(SELECT sha256 FROM plan_revisions WHERE id=a.plan_revision_id),
        'tools',(SELECT coalesce(jsonb_object_agg(key, value),'{}') FROM jsonb_each(n.metadata)
            WHERE key LIKE 'tools.%' AND jsonb_typeof(value)='object'
              AND octet_length(value::text)<=256)
    )
    FROM planning_runs r JOIN builds b ON b.id=r.build_id
    JOIN projects p ON p.id=b.project_id JOIN workspaces t ON t.id=b.workspace_id
    JOIN jobs j ON j.build_id=b.id
    JOIN LATERAL (SELECT * FROM attempts WHERE job_id=j.id
        ORDER BY created_at DESC,id DESC LIMIT 1) a ON true
    JOIN nodes n ON n.id=a.node_id
    JOIN source_manifests s ON s.id=b.source_manifest_id
    WHERE r.id=$1 AND ($2::uuid IS NULL OR a.id=$2)
      AND r.purpose='revision' AND r.state IN ('queued','leased')
      AND NOT EXISTS (SELECT 1 FROM planning_runs newer WHERE newer.build_id=b.id
          AND newer.purpose<>'artifact_verification'
          AND (newer.created_at,newer.id)>(r.created_at,r.id))
      AND NOT b.cancel_requested AND b.status='replanning'
      AND p.status='active' AND t.status='active'
      AND n.acp_enabled
      AND j.target=ANY(r.failed_targets) AND j.status='failed'
      AND j.target_config->>'executor' IS DISTINCT FROM 'buildkit'
      AND a.status='failed' AND a.failure_kind='execution'
      AND a.source_manifest_id=b.source_manifest_id
      AND a.plan_revision_id IS NOT DISTINCT FROM j.plan_revision_id
      AND build_node_allowed(b.id,n.id)
      AND NOT n.revoked AND NOT n.draining AND NOT n.ota_draining
      AND n.startup_id IS NOT NULL AND n.connection_owner IS NOT NULL AND n.active_session IS NOT NULL
      AND n.last_seen>clock_timestamp()-interval '30 seconds'
      AND n.certificate_expires_at>clock_timestamp()
      AND n.capabilities @> '[\"acp-diagnostics-v1\"]'";

pub(super) const PREFLIGHT_CANDIDATES: &str = "
    SELECT jsonb_build_object(
        'workspace_id',t.id,'build_id',b.id,'attempt_id',NULL,'target',target->>'key',
        'node_id',n.id,'startup_id',n.startup_id,'control_session',n.active_session,
        'source_digest',s.digest,'catalog',n.metadata->'emissary.acp',
        'observation',n.diagnostics->'acp','model_origins',t.acp_policy->'model_origins',
        'default_model_url',(SELECT base_url FROM model_profiles WHERE workspace_id=t.id AND is_default AND enabled),
        'preflight_adapters',coalesce(n.metadata->'emissary.acp_preflight_adapters','[]'::jsonb),
        'adapter_priority',p.acp_policy->'adapter_priority','tools','{}'::jsonb,
        'trial_recipes',CASE WHEN n.capabilities @> '[\"acp-source-trial-v1\"]'
            THEN n.metadata->'emissary.acp.source_trials.v1' END
    )
    FROM planning_runs r JOIN builds b ON b.id=r.build_id
    JOIN projects p ON p.id=b.project_id JOIN workspaces t ON t.id=b.workspace_id
    LEFT JOIN source_manifests s ON s.id=b.source_manifest_id
    CROSS JOIN LATERAL jsonb_array_elements(b.target_requirements) target
    JOIN nodes n ON n.os=target->>'os' AND n.arch=target->>'arch'
    WHERE r.id=$1 AND ($2::uuid IS NULL OR n.id=$2)
      AND ($3::text IS NULL OR target->>'key'=$3)
      AND target->>'kind'='native' AND target->>'key'=ANY(b.selected_targets)
      AND r.purpose='initial' AND r.state IN ('queued','leased')
      AND NOT EXISTS (SELECT 1 FROM planning_runs newer WHERE newer.build_id=b.id
          AND newer.purpose<>'artifact_verification'
          AND (newer.created_at,newer.id)>(r.created_at,r.id))
      AND NOT b.cancel_requested
      AND ((b.status='planning' AND s.id IS NOT NULL)
        OR ($4::boolean AND b.status='resolving' AND b.source_preparation_version=2
            AND b.commit_sha IS NOT NULL AND b.source_manifest_id IS NULL))
      AND p.status='active' AND t.status='active'
      AND n.acp_enabled
      AND build_node_allowed(b.id,n.id)
      AND NOT n.revoked AND NOT n.draining AND NOT n.ota_draining
      AND n.startup_id IS NOT NULL AND n.connection_owner IS NOT NULL AND n.active_session IS NOT NULL
      AND n.last_seen>clock_timestamp()-interval '30 seconds'
      AND n.certificate_expires_at>clock_timestamp()
      AND n.capabilities @> '[\"acp-diagnostics-v1\",\"acp-preflight-v1\"]'";

pub(super) const MAINTENANCE_CANDIDATES: &str = "
    SELECT jsonb_build_object(
        'workspace_id',t.id,'build_id',b.id,'attempt_id',NULL,'target',j.target,
        'node_id',n.id,'startup_id',n.startup_id,'control_session',n.active_session,
        'source_digest',s.digest,'catalog',n.metadata->'emissary.acp',
        'observation',n.diagnostics->'acp','model_origins',t.acp_policy->'model_origins',
        'default_model_url',(SELECT base_url FROM model_profiles WHERE workspace_id=t.id AND is_default AND enabled),
        'preflight_adapters',coalesce(n.metadata->'emissary.acp_preflight_adapters','[]'::jsonb),
        'adapter_priority',p.acp_policy->'adapter_priority','tools','{}'::jsonb,
        'maintenance_actions',n.metadata->'emissary.acp.maintenance.v1','project_id',p.id
    )
    FROM planning_runs r JOIN builds b ON b.id=r.build_id
    JOIN projects p ON p.id=b.project_id JOIN workspaces t ON t.id=b.workspace_id
    JOIN source_manifests s ON s.id=b.source_manifest_id
    JOIN placement_rounds round ON round.run_id=r.id AND round.build_id=b.id
    JOIN jobs j ON j.build_id=b.id AND j.target=$3
    JOIN job_placements placement ON placement.job_id=j.id
    JOIN nodes n ON n.id=$2
    WHERE r.id=$1 AND r.purpose='placement'
      AND round.versions->j.target->>'job_id'=j.id::text
      AND (NOT $4::boolean OR (
          r.state IN ('queued','leased') AND r.deadline_at>clock_timestamp()
          AND round.versions->j.target=jsonb_build_object('job_id',j.id,'version',placement.version)
      ))
      AND j.status='queued' AND j.target_config->>'executor' IS DISTINCT FROM 'buildkit'
      AND j.target_config->>'os'=n.os AND j.target_config->>'arch'=n.arch
      AND b.status IN ('queued','running') AND NOT b.cancel_requested
      AND p.status='active' AND t.status='active'
      AND n.acp_enabled
      AND build_node_allowed(b.id,n.id)
      AND NOT n.revoked AND NOT n.draining AND NOT n.ota_draining
      AND n.startup_id IS NOT NULL AND n.active_session IS NOT NULL AND n.connection_owner IS NOT NULL
      AND n.last_seen>clock_timestamp()-interval '30 seconds'
      AND n.certificate_expires_at>clock_timestamp()
      AND n.capabilities @> '[\"acp-diagnostics-v1\",\"acp-preflight-v1\",\"acp-maintenance-v1\"]'
      AND NOT EXISTS (SELECT 1 FROM attempts active WHERE active.node_id=n.id
          AND active.status IN ('leased','running'))";

// 已派发的缓存回收即使没有成功回执，也可能改变了构建卷。
pub(super) fn native_capacity_available(admitted: &str) -> String {
    format!(
        "NOT EXISTS (
            SELECT 1 FROM acp_diagnostic_tasks d
            WHERE d.node_id=n.id AND d.maintenance IS NOT NULL AND d.slot_released_at IS NULL
         )
         AND ({admitted}::jsonb IS NULL OR EXISTS (
            SELECT 1 FROM jsonb_to_recordset({admitted}) r(
                node_id uuid,digest text,startup_id uuid,sampled_at timestamptz,
                received_at timestamptz,checks_disk boolean
            )
            WHERE r.node_id=n.id AND r.digest=n.metadata_digest AND r.startup_id=n.startup_id
              AND r.sampled_at BETWEEN clock_timestamp()-interval '90 seconds'
                                   AND clock_timestamp()+interval '30 seconds'
              AND r.received_at BETWEEN clock_timestamp()-interval '90 seconds'
                                    AND clock_timestamp()+interval '30 seconds'
              AND (NOT r.checks_disk OR NOT EXISTS (
                  SELECT 1 FROM acp_diagnostic_tasks d
                  WHERE d.node_id=n.id AND d.maintenance->>'kind'='reclaim_cache'
                    AND d.expires_at_ms>0 AND d.slot_released_at>=least(r.sampled_at,r.received_at)
              ))
         ))
         AND n.slots>(SELECT count(*) FROM attempts a
             WHERE a.node_id=n.id AND a.status IN ('leased','running')
               AND a.lease_expires_at>clock_timestamp())"
    )
}

impl ControlStore {
    pub(crate) async fn acp_preflight_targets(&self, run: Uuid) -> Result<Vec<String>> {
        Ok(sql::scalars(
            &mut self.pool.clone(),
            &format!(
                "SELECT DISTINCT candidate->>'target' AS target
                 FROM ({PREFLIGHT_CANDIDATES}) AS candidates(candidate) ORDER BY target"
            ),
            params![run, Option::<Uuid>::None, Option::<String>::None, true],
        )
        .await?)
    }

    pub(crate) async fn trial_base_plan(&self, run: Uuid, attempt: Uuid) -> Result<String> {
        self.acp_candidates(run, Some(attempt))
            .await?
            .pop()
            .and_then(|candidate| candidate.base_plan_sha256)
            .ok_or_else(|| anyhow::anyhow!("failed native attempt has no eligible plan"))
    }

    pub(crate) async fn acp_candidates(
        &self,
        run: Uuid,
        attempt: Option<Uuid>,
    ) -> Result<Vec<Candidate>> {
        let rows: Vec<Value> = sql::scalars(
            &mut self.pool.clone(),
            &format!("{DIAGNOSTIC_CANDIDATES} ORDER BY j.target LIMIT 32"),
            params![run, attempt],
        )
        .await?;
        Ok(rows
            .into_iter()
            .map(serde_json::from_value)
            .collect::<serde_json::Result<_>>()?)
    }

    pub(crate) async fn acp_preflight_candidates(
        &self,
        run: Uuid,
        node: Option<Uuid>,
        target: Option<&str>,
    ) -> Result<Vec<Candidate>> {
        let rows: Vec<Value> = sql::scalars(
            &mut self.pool.clone(),
            &format!("{PREFLIGHT_CANDIDATES} ORDER BY n.id,target->>'key' LIMIT 128"),
            params![run, node, target, false],
        )
        .await?;
        Ok(rows
            .into_iter()
            .map(serde_json::from_value)
            .collect::<serde_json::Result<_>>()?)
    }
}

pub(super) async fn own_candidate(tx: &mut dyn toasty::Executor, task: &Task) -> Result<bool> {
    let candidate = candidate_row(
        tx,
        task.run_id,
        task.node_id,
        task.attempt_id,
        task.preflight_target.as_deref().unwrap_or_default(),
        task.kind(),
        false,
    )
    .await?;
    Ok(candidate.is_some_and(|candidate| candidate.same_task(task)))
}

pub(super) async fn candidate_row(
    tx: &mut dyn toasty::Executor,
    run: Uuid,
    node: Uuid,
    attempt: Option<Uuid>,
    target: &str,
    kind: TaskKind<'_>,
    admitting: bool,
) -> Result<Option<Candidate>> {
    let row: Option<Value> = match kind {
        TaskKind::Trial(trial) if trial.artifact.is_some() => {
            super::artifact_verification::smoke_candidate(tx, run, node, trial).await?
        }
        TaskKind::Maintenance(_) => {
            sql::optional_scalar(
                tx,
                MAINTENANCE_CANDIDATES,
                params![run, node, target, admitting],
            )
            .await?
        }
        _ if attempt.is_some() => {
            sql::optional_scalar(tx, DIAGNOSTIC_CANDIDATES, params![run, attempt]).await?
        }
        _ => {
            sql::optional_scalar(tx, PREFLIGHT_CANDIDATES, params![run, node, target, false])
                .await?
        }
    };
    let mut candidate = row.map(serde_json::from_value::<Candidate>).transpose()?;
    if candidate.as_mut().is_some_and(|candidate| {
        candidate.node_id != node
            || (!target.is_empty() && candidate.target != target)
            || !candidate.scope_task(kind)
    }) {
        candidate = None;
    }
    Ok(candidate)
}
