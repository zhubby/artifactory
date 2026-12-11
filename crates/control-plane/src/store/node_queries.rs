//! [INPUT]: 依赖项目设备授权、设备平台与构建冻结范围。
//! [OUTPUT]: 查询授权设备及当前候选制品适用的 ACP 配方。
//! [POS]: 设备发现边界；创建前查询当前授权，规划时再相交冻结授权。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::ControlStore;
use crate::node_query::Query;
use anyhow::Result;
use artifactory_database::{params, sql};
use artifactory_emissary_protocol::{
    nodes::NATIVE_PLATFORMS,
    source_trial::{ARTIFACT_CAPABILITY, ARTIFACT_RECIPES_KEY, LEGACY_ARTIFACT_RECIPES_KEY},
};
use serde_json::{Value, json};
use uuid::Uuid;

impl ControlStore {
    pub async fn project_build_platforms(&self, project: Uuid) -> crate::error::Result<Vec<Value>> {
        self.authorize_owned("projects", project).await?;
        let supported = NATIVE_PLATFORMS.map(|(os, arch)| json!({ "os": os, "arch": arch }));
        Ok(sql::scalars(
            &mut self.pool.clone(),
            "SELECT jsonb_build_object(
                'os', n.os, 'arch', n.arch, 'device_count', count(*),
                'online_count', count(*) FILTER (WHERE n.last_seen>clock_timestamp()-interval '30 seconds'
                    AND n.active_session IS NOT NULL AND n.connection_owner IS NOT NULL
                    AND n.certificate_expires_at>clock_timestamp()))
             FROM nodes n JOIN jsonb_to_recordset($2) AS supported(os text, arch text) USING (os, arch)
             WHERE project_node_allowed($1,n.id) AND NOT n.revoked
             GROUP BY n.os,n.arch ORDER BY n.os,n.arch",
            params![project, json!(supported)],
        ).await?)
    }

    pub(crate) async fn query_nodes(
        &self,
        run: Uuid,
        build: Uuid,
        q: &Query,
        kind: &str,
    ) -> Result<Vec<Value>> {
        let mut filter = q.metadata.clone();
        for tool in &q.tools {
            filter.insert(format!("tools.{tool}"), json!({"available":true}));
        }
        let mut nodes: Vec<Value> = sql::scalars(
            &mut self.pool.clone(),
            "SELECT jsonb_build_object(
                'node_id',n.id,'name',n.name,'pool_id',n.pool_id,'os',n.os,'arch',n.arch,
                'labels',n.labels,'capabilities',n.capabilities,
                'signing_profiles',(SELECT coalesce(jsonb_agg(s),'[]')
                    FROM unnest(n.signing_profiles) s
                    WHERE s=ANY(p.signing_profiles) AND b.planning_context->'signing_profiles' ? s),
                'startup_id',n.startup_id,'metadata_digest',n.metadata_digest,
                'metadata_received_at',n.metadata_received_at,'last_seen',n.last_seen,
                'online',coalesce(n.last_seen>clock_timestamp()-interval '30 seconds'
                    AND n.active_session IS NOT NULL AND n.connection_owner IS NOT NULL
                    AND n.certificate_expires_at>clock_timestamp(),false),
                'draining',n.draining OR n.ota_draining,'slots',n.slots,
                'active_tasks',(SELECT count(*) FROM attempts a WHERE a.node_id=n.id
                    AND a.status IN ('leased','running') AND a.lease_expires_at>clock_timestamp())
            ) || CASE WHEN $9='get_node' THEN jsonb_build_object('metadata',n.metadata)
                ELSE '{}'::jsonb END
              || CASE WHEN n.capabilities @> $10 AND n.startup_id IS NOT NULL
                   THEN jsonb_build_object('acp',jsonb_build_object(
                       'catalog',n.metadata->'emissary.acp','observation',n.diagnostics->'acp',
                       'control_session',n.active_session,
                       'preflight_supported',n.capabilities @> $11,
                       'preflight_adapters',n.metadata->'emissary.acp_preflight_adapters',
                       'source_trial_recipes',CASE WHEN n.capabilities @> '[\"acp-source-trial-v1\"]'
                           THEN n.metadata->'emissary.acp.source_trials.v1' END,
                       'artifact_smoke_recipes',CASE WHEN v.rule=$13 AND n.capabilities @> $14 THEN (
                           SELECT coalesce(jsonb_object_agg(recipe.key,recipe.value->>'sha256'),'{}')
                           FROM jsonb_each(coalesce(n.metadata->$15::text,'{}')) recipe
                           WHERE recipe.value#>>'{scope,project_id}'=p.id::text
                             AND recipe.value#>>'{scope,path}'=checked_artifact.path
                       ) END,
                       'maintenance_actions',CASE WHEN n.capabilities @> '[\"acp-maintenance-v1\"]' THEN (
                           SELECT coalesce(jsonb_agg(action.value),'[]')
                           FROM jsonb_array_elements(coalesce(n.metadata->'emissary.acp.maintenance.v1','[]')) action(value)
                           WHERE action.value->>'kind'='reclaim_cache'
                              OR (action.value->>'kind'='prepare_dependency' AND action.value->>'project_id'=p.id::text)
                       ) END,
                       'policy_enabled',n.acp_enabled,
                       'allowed_adapters',p.acp_policy->'adapter_priority',
                       'allowed_origins',t.acp_policy->'model_origins',
                       'default_model_url',(SELECT base_url FROM model_profiles WHERE workspace_id=t.id AND is_default AND enabled),
                       'now_ms',floor(extract(epoch FROM clock_timestamp())*1000)::bigint))
                   ELSE '{}'::jsonb END
            FROM builds b
            JOIN projects p ON p.id=b.project_id
            JOIN workspaces t ON t.id=b.workspace_id
            JOIN nodes n ON build_node_allowed(b.id,n.id)
            LEFT JOIN artifact_verifications v ON v.run_id=$12 AND v.build_id=b.id
            LEFT JOIN artifacts checked_artifact ON checked_artifact.id=v.artifact_id
            WHERE b.id=$1 AND NOT n.revoked AND ($2::text IS NULL OR n.os=$2)
                AND ($3::text IS NULL OR n.arch=$3)
                AND (n.metadata-$15::text-$16::text) @> $4 AND n.capabilities @> $5
                AND ($6::uuid IS NULL OR n.id>$6) AND ($7::uuid IS NULL OR n.id=$7)
            ORDER BY n.id LIMIT $8",
            params![
                build,
                &q.os,
                &q.arch,
                json!(filter),
                json!(q.capabilities),
                q.cursor,
                q.node_id,
                i64::from(q.limit.unwrap_or(50)) + 1,
                kind,
                json!([artifactory_emissary_protocol::acp::CAPABILITY]),
                json!([artifactory_emissary_protocol::acp::PREFLIGHT_CAPABILITY]),
                run,
                super::artifact_verification::SMOKE_RULE,
                json!([ARTIFACT_CAPABILITY]),
                ARTIFACT_RECIPES_KEY,
                LEGACY_ARTIFACT_RECIPES_KEY,
            ],
        )
        .await?;
        for node in &mut nodes {
            crate::node_query::project_acp(node);
            if node.get("acp").is_none() {
                node["execution_path"] = json!("mcp");
            }
        }
        Ok(nodes)
    }
}
