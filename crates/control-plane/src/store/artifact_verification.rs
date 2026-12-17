//! [INPUT]: 依赖候选构建产物、冻结模型配置、项目 ACP 策略与 Release 锁。
//! [OUTPUT]: 区分本地摘要核验与 Pi 冒烟测试。按当前候选重试并复核发布回执。
//! [POS]: 制品核验状态与同一 Release 的正式发布共用事务围栏。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{
    ControlStore,
    acp::{Task, current_candidate},
};
use anyhow::{Context, Result, ensure};
use artifactory_database::{params, sql};
use artifactory_emissary_protocol::{
    acp::TaskGrant,
    source_trial::{ARTIFACT_CAPABILITY, ARTIFACT_RECIPES_KEY, SourceTrialInput},
};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

pub(crate) const PURPOSE: &str = "artifact_verification";
pub(crate) const RULE: &str = "identity-v1";
pub(crate) const SMOKE_RULE: &str = "native-smoke-v1";
const VERIFICATION_BUDGET_SECONDS: i64 = 180;

pub(crate) fn valid_rule(rule: &str) -> bool {
    matches!(rule, RULE | SMOKE_RULE)
}

const CANDIDATES: &str = "
    SELECT b.id AS build_id, ar.id AS artifact_id, b.release_id, b.project_id, j.target,
           ar.sha256, ar.path, ar.size, ar.object_key, requirements.value->>'os' AS os,
           requirements.value->>'arch' AS arch, b.model_config_snapshot
    FROM builds b JOIN jobs j ON j.build_id=b.id
    JOIN LATERAL (
        SELECT * FROM attempts WHERE job_id=j.id ORDER BY created_at DESC,id DESC LIMIT 1
    ) a ON true
    JOIN artifacts ar ON ar.attempt_id=a.id
    CROSS JOIN LATERAL jsonb_array_elements(b.target_requirements) AS requirements(value)
    WHERE b.status='succeeded' AND NOT b.cancel_requested
      AND j.status='succeeded' AND a.status='succeeded'
      AND b.source_manifest_id IS NOT NULL AND a.source_manifest_id=b.source_manifest_id
      AND a.plan_revision_id IS NOT DISTINCT FROM j.plan_revision_id
      AND requirements.value->>'key'=j.target AND requirements.value->>'kind'='native'
      AND ar.sha256 ~ '^[a-f0-9]{64}$' AND ar.size >= 0";

#[derive(Deserialize)]
pub(crate) struct Artifact {
    pub artifact_id: Uuid,
    pub project_id: Uuid,
    pub target: String,
    pub path: String,
    pub sha256: String,
    pub size: i64,
    pub os: String,
    pub arch: String,
    pub object_key: String,
    pub rule: String,
}

impl Artifact {
    pub fn context(&self) -> Value {
        json!({
            "artifact_id":self.artifact_id,"target":self.target,"sha256":self.sha256,
            "size":self.size,"os":self.os,"arch":self.arch,"rule":self.rule,"path":self.path
        })
    }
}

impl ControlStore {
    pub(crate) async fn queue_artifact_verifications(&self, planning: bool) -> Result<()> {
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        let releases: Vec<Uuid> = sql::scalars(
            &mut tx,
            &format!(
                "WITH candidates AS ({CANDIDATES})
             SELECT r.id FROM releases r WHERE r.status='draft'
             AND NOT EXISTS (
                 SELECT 1 FROM builds b JOIN planning_runs run ON run.build_id=b.id
                 WHERE b.release_id=r.id AND run.purpose='artifact_verification'
                   AND run.state IN ('queued','leased')
             ) AND EXISTS (
                 SELECT 1 FROM candidates c JOIN builds b ON b.id=c.build_id
                 JOIN projects p ON p.id=b.project_id JOIN workspaces t ON t.id=b.workspace_id
                 WHERE c.release_id=r.id
                   AND p.status='active' AND t.status='active'
                   AND (p.acp_policy->>'artifact_verification_rule'=$1 OR
                        (p.acp_policy->>'artifact_verification_rule'=$2 AND $3 AND c.model_config_snapshot IS NOT NULL))
                   AND NOT EXISTS (SELECT 1 FROM artifact_verifications v
                       WHERE v.build_id=c.build_id AND v.target=c.target
                         AND v.artifact_id=c.artifact_id AND v.sha256=c.sha256
                         AND v.rule=p.acp_policy->>'artifact_verification_rule')
             ) ORDER BY r.id LIMIT 10 FOR UPDATE OF r SKIP LOCKED"
            ),
            params![RULE, SMOKE_RULE, planning],
        )
        .await?;
        for release in releases {
            // 先锁定发布，再锁定当前策略与构建，随后重读候选。
            sql::execute(
                &mut tx,
                "SELECT t.id FROM workspaces t JOIN releases r ON r.workspace_id=t.id
                 WHERE r.id=$1 FOR SHARE OF t",
                params![release],
            )
            .await?;
            sql::execute(
                &mut tx,
                "SELECT p.id FROM projects p JOIN releases r ON r.project_id=p.id
                 WHERE r.id=$1 FOR SHARE OF p",
                params![release],
            )
            .await?;
            sql::execute(
                &mut tx,
                "SELECT id FROM builds WHERE release_id=$1 ORDER BY id FOR UPDATE",
                params![release],
            )
            .await?;
            let inputs: Vec<Value> = sql::scalars(
                &mut tx,
                &format!("WITH candidates AS ({CANDIDATES})
                 SELECT (to_jsonb(c)-'object_key')||jsonb_build_object('rule',p.acp_policy->>'artifact_verification_rule')
                 FROM candidates c JOIN releases r ON r.id=c.release_id
                 JOIN projects p ON p.id=r.project_id JOIN workspaces t ON t.id=r.workspace_id
                 WHERE r.id=$1
                   AND p.status='active' AND t.status='active'
                   AND (p.acp_policy->>'artifact_verification_rule'=$2 OR
                        (p.acp_policy->>'artifact_verification_rule'=$3 AND $4 AND c.model_config_snapshot IS NOT NULL))
                   AND NOT EXISTS (SELECT 1 FROM artifact_verifications v
                       WHERE v.build_id=c.build_id AND v.target=c.target
                         AND v.artifact_id=c.artifact_id AND v.sha256=c.sha256
                         AND v.rule=p.acp_policy->>'artifact_verification_rule')
                   AND NOT EXISTS (
                       SELECT 1 FROM builds b JOIN planning_runs run ON run.build_id=b.id
                       WHERE b.release_id=r.id AND run.purpose='artifact_verification'
                         AND run.state IN ('queued','leased')
                   )
                 ORDER BY c.build_id,c.target,c.sha256,c.artifact_id LIMIT 4"),
                params![release,RULE,SMOKE_RULE,planning],
            ).await?;
            for input in inputs {
                let run = queue_run(&mut tx, id(&input, "build_id")?, &input).await?;
                sql::execute(
                    &mut tx,
                    "INSERT INTO artifact_verifications(id,build_id,artifact_id,target,sha256,rule,run_id)
                     VALUES($1,$2,$3,$4,$5,$6,$7)",
                    params![Uuid::new_v4(),id(&input,"build_id")?,id(&input,"artifact_id")?,
                        input["target"].as_str(),input["sha256"].as_str(),input["rule"].as_str(),run],
                ).await?;
                if input["rule"] == SMOKE_RULE {
                    break;
                }
            }
        }
        tx.commit().await?;
        sql::execute(
            &mut self.pool.clone(),
            "UPDATE planning_runs r SET state='canceled',finished_at=clock_timestamp(),
                error=CASE WHEN deadline_at<=clock_timestamp() THEN 'artifact verification deadline reached'
                           ELSE 'artifact verification authorization withdrawn' END
             WHERE purpose='artifact_verification' AND state IN ('queued','leased')
               AND (deadline_at<=clock_timestamp() OR NOT EXISTS (
                   SELECT 1 FROM artifact_verifications v JOIN builds b ON b.id=v.build_id
                   JOIN projects p ON p.id=b.project_id JOIN workspaces t ON t.id=b.workspace_id
                   JOIN releases rel ON rel.id=b.release_id AND rel.status='draft'
                   WHERE v.run_id=r.id AND p.status='active' AND t.status='active'
                     AND NOT b.cancel_requested AND b.status='succeeded'
                     AND p.acp_policy->>'artifact_verification_rule'=v.rule))",
            params![],
        ).await?;
        Ok(())
    }

    pub(crate) async fn verification_artifact(&self, run: Uuid) -> Result<Option<Artifact>> {
        let row: Option<Value> = sql::optional_scalar(
            &mut self.pool.clone(),
            &format!("WITH candidates AS ({CANDIDATES})
             SELECT (to_jsonb(c)-'model_config_snapshot')||jsonb_build_object('rule',v.rule) FROM candidates c
             JOIN artifact_verifications v ON v.artifact_id=c.artifact_id AND v.build_id=c.build_id
               AND v.target=c.target AND v.sha256=c.sha256
             JOIN planning_runs r ON r.id=v.run_id
             JOIN builds b ON b.id=v.build_id
             JOIN projects p ON p.id=b.project_id JOIN workspaces t ON t.id=b.workspace_id
             JOIN releases rel ON rel.id=b.release_id
             WHERE v.run_id=$1 AND r.purpose='artifact_verification'
               AND r.state IN ('queued','leased') AND r.deadline_at>clock_timestamp()
               AND rel.status='draft' AND p.status='active' AND t.status='active'
               AND p.acp_policy->>'artifact_verification_rule'=v.rule"),
            params![run],
        ).await?;
        Ok(row.map(serde_json::from_value).transpose()?)
    }

    pub(crate) async fn artifact_verifications(&self, build: Uuid) -> Result<Vec<Value>> {
        Ok(sql::scalars(
            &mut self.pool.clone(),
            "SELECT jsonb_build_object('id',v.id,'artifact_id',v.artifact_id,
                'target',v.target,'sha256',v.sha256,'rule',v.rule,'run_id',r.id,
                'state',r.state,'error',r.error,'evidence',v.evidence,
                'created_at',r.created_at,'finished_at',r.finished_at)
             FROM artifact_verifications v JOIN planning_runs r ON r.id=v.run_id
             JOIN builds b ON b.id=v.build_id
             WHERE b.id=$1 AND b.workspace_id=$2 ORDER BY v.target,v.artifact_id",
            params![build, self.workspace()?],
        )
        .await?)
    }

    pub(crate) async fn artifact_verification_rule(&self, build: Uuid) -> Result<Option<String>> {
        Ok(sql::optional_scalar(
            &mut self.pool.clone(),
            "SELECT p.acp_policy->>'artifact_verification_rule'
             FROM builds b JOIN projects p ON p.id=b.project_id
             WHERE b.id=$1 AND b.workspace_id=$2
               AND p.acp_policy->>'artifact_verification_rule' IS NOT NULL",
            params![build, self.workspace()?],
        )
        .await?)
    }

    pub(crate) async fn retry_artifact_verification(
        &self,
        build: Uuid,
        verification: Uuid,
    ) -> Result<Uuid> {
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        let release: Uuid = sql::scalar(
            &mut tx,
            "SELECT r.id FROM releases r JOIN builds b ON b.release_id=r.id
             WHERE b.id=$1 AND b.workspace_id=$2 AND r.status='draft' FOR UPDATE OF r",
            params![build, self.workspace()?],
        )
        .await
        .context("verification requires a draft release")?;
        sql::execute(
            &mut tx,
            "SELECT require_active_project(project_id) FROM releases WHERE id=$1",
            params![release],
        )
        .await?;
        sql::execute(
            &mut tx,
            "SELECT id FROM builds WHERE id=$1 FOR UPDATE",
            params![build],
        )
        .await?;
        let input: Option<Value> = sql::optional_scalar(
            &mut tx,
            &format!(
                "WITH candidates AS ({CANDIDATES})
             SELECT jsonb_build_object('rule',v.rule,'model_config_snapshot',c.model_config_snapshot) FROM candidates c
             JOIN artifact_verifications v ON v.artifact_id=c.artifact_id AND v.build_id=c.build_id
               AND v.target=c.target AND v.sha256=c.sha256
             JOIN planning_runs r ON r.id=v.run_id
             JOIN builds b ON b.id=c.build_id
             JOIN projects p ON p.id=b.project_id
             WHERE c.build_id=$1 AND v.id=$2
               AND r.state IN ('failed','canceled','lost') AND (v.rule=$3 OR c.model_config_snapshot IS NOT NULL)
               AND p.acp_policy->>'artifact_verification_rule'=v.rule"
            ),
            params![build, verification, RULE],
        )
        .await?;
        let run = queue_run(
            &mut tx,
            build,
            &input.context("verification cannot be retried")?,
        )
        .await?;
        sql::execute(
            &mut tx,
            "UPDATE artifact_verifications SET run_id=$2,evidence=NULL WHERE id=$1",
            params![verification, run],
        )
        .await?;
        tx.commit().await?;
        Ok(run)
    }

    pub(crate) async fn smoke_material(
        &self,
        task: &Task,
        grant: &TaskGrant,
        authorized_until: i64,
    ) -> Result<(String, i64)> {
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        ensure!(
            super::acp::lock_acp_scope(
                &mut tx,
                task.workspace_id,
                task.build_id,
                task.run_id,
                false
            )
            .await?,
            "artifact trial scope changed"
        );
        sql::execute(
            &mut tx,
            "SELECT id FROM nodes WHERE id=$1 FOR SHARE",
            params![task.node_id],
        )
        .await?;
        let expires: i64 = sql::scalar(&mut tx,
            "SELECT expires_at_ms FROM acp_diagnostic_tasks
             WHERE id=$1 AND grant_id=$2 AND finished_at IS NULL AND slot_released_at IS NULL FOR SHARE",
            params![task.id,grant.grant_id]).await?;
        // 节点在 Agent 调用工具时取票，使用数据库中已续期的设备租约。
        ensure!(
            grant.expires_at_ms <= expires,
            "artifact trial grant changed"
        );
        let deadline = expires.min(authorized_until);
        ensure!(
            deadline > chrono::Utc::now().timestamp_millis()
                && current_candidate(&mut tx, task).await?,
            "artifact trial lease expired"
        );
        let artifact = task
            .source_trial
            .as_ref()
            .and_then(|trial| trial.artifact.as_ref())
            .context("artifact trial binding missing")?;
        let key = sql::scalar(
            &mut tx,
            "SELECT object_key FROM artifacts WHERE id=$1 AND sha256=$2",
            params![artifact.artifact_id, &artifact.sha256],
        )
        .await?;
        tx.commit().await?;
        Ok((key, deadline))
    }
}

pub(super) async fn smoke_candidate(
    tx: &mut dyn toasty::Executor,
    run: Uuid,
    node: Uuid,
    trial: &SourceTrialInput,
) -> Result<Option<Value>> {
    let artifact = trial
        .artifact
        .as_ref()
        .context("artifact trial binding missing")?;
    Ok(sql::optional_scalar(tx, &format!("WITH candidates AS ({CANDIDATES})
        SELECT jsonb_build_object(
            'workspace_id',t.id,'build_id',b.id,'attempt_id',NULL,'target',c.target,
            'node_id',n.id,'startup_id',n.startup_id,'control_session',n.active_session,
            'source_digest',s.digest,'catalog',n.metadata->'emissary.acp',
            'observation',n.diagnostics->'acp','model_origins',t.acp_policy->'model_origins',
            'default_model_url',(SELECT base_url FROM model_profiles WHERE workspace_id=t.id AND is_default AND enabled),
            'preflight_adapters',coalesce(n.metadata->'emissary.acp_preflight_adapters','[]'::jsonb),
            'adapter_priority',p.acp_policy->'adapter_priority','tools','{{}}'::jsonb,
            'trial_recipes',jsonb_build_object($9::text,recipe.value->>'sha256'))
        FROM candidates c JOIN builds b ON b.id=c.build_id
        JOIN artifact_verifications v ON v.artifact_id=c.artifact_id AND v.build_id=b.id
            AND v.target=c.target AND v.sha256=c.sha256
        JOIN planning_runs r ON r.id=v.run_id AND r.build_id=b.id
        JOIN projects p ON p.id=b.project_id JOIN workspaces t ON t.id=b.workspace_id
        JOIN releases rel ON rel.id=b.release_id JOIN source_manifests s ON s.id=b.source_manifest_id
        JOIN nodes n ON n.id=$2 AND n.os=c.os AND n.arch=c.arch
        CROSS JOIN LATERAL (SELECT n.metadata->'{ARTIFACT_RECIPES_KEY}'->($9::text) AS value) recipe
        WHERE r.id=$1 AND r.purpose='artifact_verification' AND r.state IN ('queued','leased')
          AND r.deadline_at>clock_timestamp() AND rel.status='draft' AND v.rule=$6
          AND c.artifact_id=$3 AND c.sha256=$4 AND c.size=$5
          AND p.id=$7 AND c.path=$8
          AND recipe.value#>>'{{scope,project_id}}'=p.id::text AND recipe.value#>>'{{scope,path}}'=c.path
          AND p.status='active' AND t.status='active'
          AND p.acp_policy->>'artifact_verification_rule'=v.rule
          AND n.acp_enabled
          AND build_node_allowed(b.id,n.id)
          AND NOT n.revoked AND NOT n.draining AND NOT n.ota_draining
          AND n.startup_id IS NOT NULL AND n.active_session IS NOT NULL AND n.connection_owner IS NOT NULL
          AND n.last_seen>clock_timestamp()-interval '30 seconds'
          AND n.certificate_expires_at>clock_timestamp()
          AND n.capabilities @> '[\"acp-diagnostics-v1\",\"acp-preflight-v1\",\"{ARTIFACT_CAPABILITY}\"]'"),
        params![run,node,artifact.artifact_id,&artifact.sha256,artifact.size as i64,SMOKE_RULE,
            artifact.scope.project_id,&artifact.scope.path,&trial.recipe]).await?)
}

pub(super) async fn smoke_receipt(
    tx: &mut dyn toasty::Executor,
    run: Uuid,
    generation: i64,
    task_id: Uuid,
    measured: &Value,
) -> Result<Option<Value>> {
    let row: Option<Value> = sql::optional_scalar(
        tx,
        "SELECT to_jsonb(d) FROM acp_diagnostic_tasks d JOIN nodes n ON n.id=d.node_id
         WHERE d.id=$1 AND d.run_id=$2 AND d.generation=$3 AND d.state='succeeded'
           AND d.slot_released_at IS NOT NULL FOR SHARE OF n",
        params![task_id, run, generation],
    )
    .await?;
    let Some(row) = row else { return Ok(None) };
    let task: Task = serde_json::from_value(row)?;
    let Some((trial, artifact)) = task
        .source_trial
        .as_ref()
        .and_then(|trial| trial.artifact.as_ref().map(|artifact| (trial, artifact)))
    else {
        return Ok(None);
    };
    let Some(receipt) = task.source_trial_observation.as_ref() else {
        return Ok(None);
    };
    if measured["artifact_id"] != json!(artifact.artifact_id)
        || measured["sha256"] != artifact.sha256
        || measured["size"] != artifact.size
        || measured["path"] != artifact.scope.path
        || receipt.exit_code != Some(0)
        || !trial.verifies(&task.source_digest, receipt)
        || !current_candidate(tx, &task).await?
    {
        return Ok(None);
    }
    Ok(Some(
        json!({"task_id":task.id,"node_id":task.node_id,"recipe":trial.recipe,
        "recipe_sha256":trial.recipe_sha256,"exit_code":receipt.exit_code,"scope":artifact.scope}),
    ))
}

pub(super) async fn record_verification(
    tx: &mut toasty::db::Transaction<'_>,
    run: Uuid,
    proposal: &Value,
    mut measured: Value,
) -> Result<Value> {
    if measured["rule"] == SMOKE_RULE {
        let task = id(&proposal["payload"], "task_id")?;
        let generation = proposal["generation"]
            .as_i64()
            .context("verification generation missing")?;
        let Some(receipt) = smoke_receipt(tx, run, generation, task, &measured).await? else {
            return Ok(
                json!({"error":"a current native artifact check must succeed before submission"}),
            );
        };
        measured["native"] = receipt;
    }
    let updated = sql::execute(
        tx,
        &format!(
            "WITH candidates AS ({CANDIDATES})
         UPDATE artifact_verifications v SET evidence=$2
         FROM candidates c JOIN builds b ON b.id=c.build_id
         JOIN projects p ON p.id=b.project_id JOIN workspaces t ON t.id=b.workspace_id
         WHERE v.run_id=$1 AND v.build_id=c.build_id AND v.artifact_id=c.artifact_id
           AND v.target=c.target AND v.sha256=c.sha256 AND v.rule=$2::jsonb->>'rule'
           AND c.artifact_id::text=$2::jsonb->>'artifact_id' AND c.sha256=$2::jsonb->>'sha256'
           AND c.size::text=$2::jsonb->>'size' AND c.path=$2::jsonb->>'path'
           AND p.status='active' AND t.status='active'
           AND p.acp_policy->>'artifact_verification_rule'=v.rule"
        ),
        params![run, &measured],
    )
    .await?;
    if updated != 1 {
        return Ok(json!({"error":"artifact verification input or authorization changed"}));
    }
    sql::execute(
        tx,
        "UPDATE planning_runs SET state='succeeded',finished_at=clock_timestamp() WHERE id=$1",
        params![run],
    )
    .await?;
    Ok(json!({"accepted":true,"verification":measured}))
}

async fn queue_run(
    tx: &mut toasty::db::Transaction<'_>,
    build: Uuid,
    input: &Value,
) -> Result<Uuid> {
    let run = Uuid::new_v4();
    if input["rule"] == RULE {
        sql::execute(
            tx,
            "INSERT INTO planning_runs(id,build_id,purpose,model_config,control_verification)
             VALUES($1,$2,$3,'{}',true)",
            params![run, build, PURPOSE],
        )
        .await?;
        return Ok(run);
    }
    let mut model = input["model_config_snapshot"].clone();
    let timeout = model["timeout_seconds"]
        .as_i64()
        .unwrap_or(VERIFICATION_BUDGET_SECONDS)
        .clamp(30, VERIFICATION_BUDGET_SECONDS);
    model["timeout_seconds"] = json!(timeout);
    model["max_calls"] = json!(model["max_calls"].as_u64().unwrap_or(5).clamp(1, 5));
    sql::execute(
        tx,
        "INSERT INTO planning_runs(id,build_id,purpose,model_config,deadline_at)
         VALUES($1,$2,$3,$4,clock_timestamp()+make_interval(secs=>$5))",
        params![run, build, PURPOSE, model, timeout as f64],
    )
    .await?;
    Ok(run)
}

pub(super) async fn require_verified(
    tx: &mut toasty::db::Transaction<'_>,
    build: Uuid,
    target: &str,
    artifact: &Value,
    rule: &str,
) -> Result<()> {
    let hash = artifact["sha256"]
        .as_str()
        .context("artifact digest missing")?;
    let artifact_id = id(artifact, "id")?;
    let state: Option<String> = sql::optional_scalar(
        tx,
        "SELECT CASE WHEN r.state='succeeded' AND (
                         v.evidence->>'artifact_id' IS DISTINCT FROM $5::uuid::text
                         OR v.evidence->>'sha256' IS DISTINCT FROM $3::text
                         OR v.evidence->>'size' IS DISTINCT FROM $6::bigint::text
                         OR (v.rule=$7 AND (
                             v.evidence#>>'{native,exit_code}' IS DISTINCT FROM '0'
                             OR v.evidence#>>'{native,scope,project_id}' IS DISTINCT FROM b.project_id::text
                             OR v.evidence#>>'{native,scope,path}' IS DISTINCT FROM $8::text
                         ))
                     ) THEN 'missing'
                     ELSE r.state END
         FROM artifact_verifications v JOIN planning_runs r ON r.id=v.run_id
         JOIN builds b ON b.id=v.build_id
         WHERE v.build_id=$1 AND v.target=$2 AND v.sha256=$3 AND v.rule=$4 AND v.artifact_id=$5",
        params![build,target,hash,rule,artifact_id,artifact["size"].as_i64().context("artifact size missing")?,SMOKE_RULE,
            artifact["path"].as_str().context("artifact path missing")?],
    ).await?;
    ensure!(
        state.as_deref() == Some("succeeded"),
        "native artifact verification required for {target} ({hash}): {}",
        state.as_deref().unwrap_or("missing")
    );
    Ok(())
}

fn id(input: &Value, field: &str) -> Result<Uuid> {
    Ok(input[field]
        .as_str()
        .context("verification identity missing")?
        .parse()?)
}
