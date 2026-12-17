//! [INPUT]: 依赖规划运行时回执、源码清单和任务状态。
//! [OUTPUT]: 检索成功经验，验证提案与 ACP 证据。按运行保存问题和有效候选答案。
//! [POS]: 业务状态与独立 Coordinator 之间的事务边界。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::ControlStore;
use anyhow::{Context, Result};
use artifactory_database::{params, sql};
use serde_json::{Value, json};
use toasty::stmt::Type;

use uuid::Uuid;

// 整组选项无效时仍保留问题，避免遗漏某个答案后改变问题含义。
fn question_choices(value: &Value) -> Option<Vec<&str>> {
    let items = value.as_array()?;
    if !(2..=4).contains(&items.len()) {
        return None;
    }
    let mut choices = Vec::new();
    for item in items {
        let choice = item.as_str()?.trim();
        if choice.is_empty()
            || choice.chars().count() > 48
            || choice.chars().any(|c| {
                c.is_control() || matches!(c, '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
            })
            || choices.contains(&choice)
        {
            return None;
        }
        choices.push(choice);
    }
    Some(choices)
}

pub(crate) struct PlanningReceipt {
    pub input_hash: String,
    pub result: Value,
}
pub(crate) struct PlanningRunSource {
    pub build_id: Uuid,
    pub source_manifest_id: Option<Uuid>,
    pub planning_context: Value,
}
pub(crate) struct PlanningDelivery {
    pub id: i64,
    pub run_id: Uuid,
    pub kind: String,
    pub version: i64,
    pub ciphertext: Option<String>,
}
pub(crate) struct PlanningIntentContext {
    pub workspace_id: Uuid,
    pub build_id: Uuid,
    pub project_id: Uuid,
    pub source_manifest_id: Option<Uuid>,
    pub digest: Option<String>,
    pub source_resolution: Option<artifactory_planning_protocol::SourceResolution>,
    pub model: Value,
    pub context: Value,
}
pub(crate) struct PlanningEventCommit<'a> {
    pub event: Uuid,
    pub run: Uuid,
    pub build: Uuid,
    pub hash: String,
    pub kind: &'a str,
    pub payload: &'a Value,
    pub validation: Option<String>,
    pub artifact_measurement: Option<Value>,
}

fn cumulative_usage(current: Value, incoming: &Value) -> Value {
    let mut usage = current.as_object().cloned().unwrap_or_default();
    for field in ["input", "output", "cacheRead", "cacheWrite", "totalTokens"] {
        if let Some(value) = incoming[field].as_u64()
            && value >= usage.get(field).and_then(Value::as_u64).unwrap_or(0)
        {
            usage.insert(field.into(), json!(value));
        }
    }
    if let Some(cost) = incoming["cost"].as_f64()
        && cost.is_finite()
        && cost >= usage.get("cost").and_then(Value::as_f64).unwrap_or(0.0)
    {
        usage.insert("cost".into(), json!(cost));
    }
    Value::Object(usage)
}

#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct DiagnosticEvidence {
    task_id: Uuid,
    evidence_ids: Vec<String>,
}

async fn validate_diagnostic_evidence(
    tx: &mut toasty::db::Transaction<'_>,
    run: Uuid,
    build: Uuid,
    payload: &Value,
) -> Result<Option<DiagnosticEvidence>> {
    let Some(value) = payload["payload"].get("diagnostic_evidence") else {
        return Ok(None);
    };
    let evidence: DiagnosticEvidence =
        serde_json::from_value(value.clone()).context("invalid diagnostic evidence")?;
    let generation = payload["generation"]
        .as_i64()
        .context("invalid diagnostic evidence")?;
    let ids: Option<Value> = sql::optional_scalar(
        tx,
        "
        SELECT d.result->'evidence_ids' FROM acp_diagnostic_tasks d
        JOIN builds b ON b.id=d.build_id AND b.workspace_id=d.workspace_id
        JOIN source_manifests s ON s.id=b.source_manifest_id AND s.digest=d.source_digest
        JOIN planning_runs r ON r.id=d.run_id AND r.build_id=b.id
        WHERE d.id=$1 AND d.run_id=$2 AND d.build_id=$3 AND d.generation=$4
          AND d.state='succeeded' AND d.source_trial IS NULL AND r.purpose='revision'",
        params![evidence.task_id, run, build, generation],
    )
    .await?;
    let mut unique = std::collections::HashSet::new();
    anyhow::ensure!(
        (1..=64).contains(&evidence.evidence_ids.len())
            && ids.as_ref().and_then(Value::as_array).is_some_and(|ids| {
                evidence.evidence_ids.iter().all(|id| {
                    unique.insert(id) && ids.iter().any(|value| value.as_str() == Some(id))
                })
            }),
        "invalid diagnostic evidence"
    );
    Ok(Some(evidence))
}

async fn validate_preflight_evidence(
    tx: &mut toasty::db::Transaction<'_>,
    run: Uuid,
    build: Uuid,
    payload: &Value,
) -> Result<Vec<Uuid>> {
    let Some(value) = payload["payload"].get("preflight_task_ids") else {
        return Ok(Vec::new());
    };
    let tasks: Vec<Uuid> =
        serde_json::from_value(value.clone()).context("invalid preflight_task_ids")?;
    let generation = payload["generation"]
        .as_i64()
        .context("invalid preflight evidence generation")?;
    let unique: std::collections::HashSet<_> = tasks.iter().collect();
    anyhow::ensure!(
        (1..=4).contains(&tasks.len()) && unique.len() == tasks.len(),
        "invalid preflight_task_ids"
    );
    let candidates: Vec<Value> = sql::scalars(
        tx,
        "SELECT jsonb_build_object('id',d.id,'adapter_id',d.adapter_id,
                 'origins',adapter->'model_origins','allowed',t.acp_policy->'model_origins',
                 'model_url',model.base_url)
         FROM acp_diagnostic_tasks d
         JOIN builds b ON b.id=d.build_id AND b.workspace_id=d.workspace_id
         JOIN source_manifests s ON s.id=b.source_manifest_id AND s.digest=d.source_digest
         JOIN planning_runs r ON r.id=d.run_id AND r.build_id=b.id
         JOIN projects p ON p.id=b.project_id
         JOIN workspaces t ON t.id=b.workspace_id
         JOIN nodes n ON n.id=d.node_id
         CROSS JOIN LATERAL jsonb_array_elements(n.metadata->'emissary.acp'->'adapters') AS adapter
         LEFT JOIN model_profiles model ON model.workspace_id=t.id AND model.is_default AND model.enabled
         WHERE d.id=ANY($1) AND d.run_id=$2 AND d.build_id=$3 AND d.generation=$4
           AND r.purpose='initial' AND d.state='succeeded'
           AND d.preflight_target=ANY(b.selected_targets) AND d.preflight_observation IS NOT NULL
           AND (d.result->'evidence_ids') ? 'preflight-tools'
           AND n.acp_enabled
           AND t.status='active' AND p.status='active'
           AND (coalesce(p.acp_policy->'adapter_priority','[]'::jsonb)='[]'::jsonb
                OR (p.acp_policy->'adapter_priority') ? d.adapter_id)
           AND (n.metadata->'emissary.acp_preflight_adapters') ? d.adapter_id
           AND adapter->>'id'=d.adapter_id
           AND NOT n.revoked AND n.startup_id=d.startup_id AND build_node_allowed(b.id,n.id)
         ORDER BY n.id FOR SHARE OF n",
        params![&tasks, run, build, generation],
    )
    .await?;
    let usable = candidates
        .iter()
        .filter(|candidate| {
            use super::acp_model::model_origin_allowed;
            let Some(id) = candidate["adapter_id"].as_str() else {
                return false;
            };
            let Ok(origins) = serde_json::from_value::<Vec<String>>(candidate["origins"].clone())
            else {
                return false;
            };
            model_origin_allowed(
                id,
                &origins,
                &candidate["allowed"],
                candidate["model_url"].as_str(),
            )
        })
        .count();
    anyhow::ensure!(
        usable == tasks.len(),
        "invalid or expired native preflight evidence"
    );
    Ok(tasks)
}

async fn validate_source_trial_evidence(
    tx: &mut toasty::db::Transaction<'_>,
    run: Uuid,
    build: Uuid,
    payload: &Value,
) -> Result<Vec<Uuid>> {
    let Some(value) = payload["payload"].get("source_trial_task_ids") else {
        return Ok(Vec::new());
    };
    let tasks: Vec<Uuid> = serde_json::from_value(value.clone())?;
    let generation = payload["generation"]
        .as_i64()
        .context("trial evidence generation missing")?;
    anyhow::ensure!(
        (1..=4).contains(&tasks.len())
            && tasks.iter().collect::<std::collections::HashSet<_>>().len() == tasks.len(),
        "invalid source trial task IDs"
    );
    let candidate_digest = crate::crypto::hash(serde_json::to_vec(&payload["payload"]["plan"])?);
    let rows = sql::scalars::<Value>(
        tx,
        "SELECT to_jsonb(d) FROM acp_diagnostic_tasks d
         JOIN nodes n ON n.id=d.node_id
         WHERE d.id=ANY($1) AND d.run_id=$2 AND d.build_id=$3 AND d.generation=$4
           AND d.state='succeeded' AND d.source_trial IS NOT NULL
           AND n.startup_id=d.startup_id AND n.active_session=d.control_session
         ORDER BY n.id FOR SHARE OF n",
        params![&tasks, run, build, generation],
    )
    .await?;
    anyhow::ensure!(
        rows.len() == tasks.len(),
        "invalid or expired source trial evidence"
    );
    for value in rows {
        let task: super::acp::Task = serde_json::from_value(value)?;
        let trial = task
            .source_trial
            .as_ref()
            .context("trial specification missing")?;
        anyhow::ensure!(
            task.source_trial_observation
                .as_ref()
                .is_some_and(|receipt| {
                    receipt.exit_code == Some(0) && trial.verifies(&task.source_digest, receipt)
                })
                && trial
                    .revision
                    .as_ref()
                    .is_none_or(|revision| revision.candidate_plan_sha256 == candidate_digest)
                && super::acp::current_candidate(tx, &task).await?,
            "source trial does not verify this plan"
        );
    }
    Ok(tasks)
}

impl ControlStore {
    pub(crate) async fn planning_tool_build(&self, run: Uuid) -> Result<Uuid> {
        let build:Uuid=sql::scalar(&mut self.pool.clone(), "SELECT b.id FROM builds b JOIN planning_runs r ON r.build_id=b.id WHERE r.id=$1 AND NOT b.cancel_requested AND (b.status IN ('planning','replanning') OR (r.purpose='placement' AND b.status IN ('queued','running')) OR (r.purpose='artifact_verification' AND b.status='succeeded')) AND r.state IN ('queued','leased') AND (r.deadline_at IS NULL OR r.deadline_at>clock_timestamp())", params![run]).await?;
        Ok(build)
    }

    pub(crate) async fn planning_receipt(&self, event: Uuid) -> Result<Option<PlanningReceipt>> {
        let row = sql::optional_record(
            &mut self.pool.clone(),
            "SELECT input_hash,result FROM planning_receipts WHERE event_id=$1",
            params![event],
            &[("input_hash", Type::String), ("result", Type::String)],
        )
        .await?;
        Ok(row
            .map(|row| {
                Ok::<_, artifactory_database::Error>(PlanningReceipt {
                    input_hash: row.decode("input_hash")?,
                    result: row.decode("result")?,
                })
            })
            .transpose()?)
    }

    pub(crate) async fn planning_run_source(&self, run: Uuid) -> Result<PlanningRunSource> {
        let row=sql::record(&mut self.pool.clone(), "SELECT r.build_id,b.source_manifest_id,b.planning_context FROM planning_runs r JOIN builds b ON b.id=r.build_id WHERE r.id=$1", params![run], &[("build_id", Type::Uuid),("source_manifest_id", Type::Uuid),("planning_context", Type::String)]).await?;
        Ok(PlanningRunSource {
            build_id: row.decode("build_id")?,
            source_manifest_id: row.decode("source_manifest_id")?,
            planning_context: row.decode("planning_context")?,
        })
    }

    pub(crate) async fn source_manifest_digest(&self, snapshot: Uuid) -> Result<String> {
        let digest: String = sql::scalar(
            &mut self.pool.clone(),
            "SELECT digest FROM source_manifests WHERE id=$1",
            params![snapshot],
        )
        .await?;
        Ok(digest)
    }

    pub(crate) async fn commit_planning_event<F, Fut>(
        &self,
        input: PlanningEventCommit<'_>,
        prepare: F,
    ) -> Result<Value>
    where
        F: FnOnce(super::planning::SubmissionContext) -> Fut,
        Fut: std::future::Future<Output = Result<crate::execution_plan::ExecutionPlan>>,
    {
        let PlanningEventCommit {
            event,
            run,
            build,
            hash,
            kind,
            payload,
            validation,
            artifact_measurement,
        } = input;
        let mut tx_db = self.pool.clone();
        let mut tx = tx_db.transaction().await?;

        if payload["kind"] == "submit_artifact_verification"
            || payload["kind"] == "submit_plan"
                && (payload["payload"].get("preflight_task_ids").is_some()
                    || payload["payload"].get("source_trial_task_ids").is_some())
        {
            // 与 ACP 准入共用工作空间、项目、构建、运行和设备的加锁顺序。
            sql::execute(
                &mut tx,
                "SELECT t.id FROM workspaces t JOIN builds b ON b.workspace_id=t.id
                 WHERE b.id=$1 FOR SHARE OF t",
                params![build],
            )
            .await?;
            sql::execute(
                &mut tx,
                "SELECT p.id FROM projects p JOIN builds b ON b.project_id=p.id
                 WHERE b.id=$1 FOR SHARE OF p",
                params![build],
            )
            .await?;
        }

        sql::execute(
            &mut tx,
            "SELECT id FROM builds WHERE id=$1 FOR UPDATE",
            params![build],
        )
        .await?;
        let row=sql::record(&mut tx, "SELECT r.id,r.build_id,r.control_verification,r.purpose,r.state,r.failed_targets,r.model_config,r.lease_hash,r.lease_expires_at,r.deadline_at,r.calls,r.usage,r.error,r.created_at,r.finished_at,b.project_id,b.source_manifest_id,b.goal,b.target_requirements,b.planning_context,b.parameters,b.selected_targets,b.current_plan_id,b.revision_count,b.release_version,b.cancel_requested,b.status AS build_status FROM planning_runs r JOIN builds b ON b.id=r.build_id WHERE r.id=$1 FOR UPDATE OF r", params![run], &[("id", Type::Uuid),("build_id", Type::Uuid),("control_verification", Type::Bool),("purpose", Type::String),("state", Type::String),("failed_targets", Type::List(Box::new(Type::String))),("model_config", Type::String),("lease_hash", Type::String),("lease_expires_at", Type::Timestamp),("deadline_at", Type::Timestamp),("calls", Type::I32),("usage", Type::String),("error", Type::String),("created_at", Type::Timestamp),("finished_at", Type::Timestamp),("project_id", Type::Uuid),("source_manifest_id", Type::Uuid),("goal", Type::String),("target_requirements", Type::String),("planning_context", Type::String),("parameters", Type::String),("selected_targets", Type::List(Box::new(Type::String))),("current_plan_id", Type::Uuid),("revision_count", Type::I32),("release_version", Type::String),("cancel_requested", Type::Bool),("build_status", Type::String)]).await?;
        if row.decode::<bool>("control_verification")? {
            return Ok(json!({"error":"local verification does not accept planning events"}));
        }
        if let Some(prior) = sql::optional_scalar::<Value>(
            &mut tx,
            "SELECT result FROM planning_receipts WHERE event_id=$1",
            params![event],
        )
        .await?
        {
            return Ok(prior);
        }
        let existing: Option<Uuid> = sql::optional_scalar(
            &mut tx,
            "SELECT id FROM plan_revisions WHERE run_id=$1",
            params![run],
        )
        .await?;
        let latest_generation: i64 = sql::scalar(
            &mut tx,
            "SELECT coalesce(max(generation),0) FROM planning_receipts WHERE run_id=$1",
            params![run],
        )
        .await?;
        let stale_generation = payload["generation"]
            .as_i64()
            .is_some_and(|generation| generation < latest_generation);
        let purpose = row.decode::<String>("purpose")?;
        let placement = purpose == "placement";
        let verification = purpose == super::artifact_verification::PURPOSE;
        let build_status: String = row.decode("build_status")?;
        let status_matches = if verification {
            build_status == "succeeded"
        } else if placement {
            matches!(build_status.as_str(), "queued" | "running")
        } else {
            matches!(
                build_status.as_str(),
                "planning" | "replanning" | "resolving"
            )
        };
        let active = !row.decode::<bool>("cancel_requested")?
            && ["queued", "leased"].contains(&row.decode::<String>("state")?.as_str())
            && status_matches
            && (!(placement || verification)
                || row
                    .decode::<Option<chrono::DateTime<chrono::Utc>>>("deadline_at")?
                    .is_some_and(|deadline| deadline > chrono::Utc::now()));
        if active
            && !stale_generation
            && matches!(kind, "failed" | "proposal")
            && let Some(calls) = payload["calls"].as_i64()
            && (0..=100).contains(&calls)
            && calls >= i64::from(row.decode::<i32>("calls")?)
        {
            let usage = cumulative_usage(row.decode("usage")?, &payload["usage"]);
            sql::execute(
                &mut tx,
                "UPDATE planning_runs SET calls=$2,usage=$3 WHERE id=$1",
                params![run, i32::try_from(calls)?, usage],
            )
            .await?;
        }
        let mut diagnostic_evidence = None;
        let mut preflight_task_ids = Vec::new();
        let mut source_trial_task_ids = Vec::new();
        let result = if let Some(plan) = existing {
            json!({"accepted":true,"plan_revision_id":plan})
        } else if stale_generation {
            json!({"error":"stale coordinator generation"})
        } else if !active {
            json!({"error":"build canceled or planning superseded"})
        } else if kind == "failed" {
            if let Some(value) = payload.get("diagnostic") {
                let diagnostic: artifactory_source_checkout::SourceDiagnostic =
                    serde_json::from_value(value.clone())?;
                let execution: artifactory_planning_protocol::Execution =
                    serde_json::from_value(payload["execution"].clone())?;
                anyhow::ensure!(
                    execution.run_id == run && execution.generation > 0,
                    "source diagnostic execution mismatch"
                );
                let mut summary: Value = sql::scalar(
                    &mut tx,
                    "SELECT source_preparation FROM planning_runs WHERE id=$1",
                    params![run],
                )
                .await?;
                let generation = summary["generation"].as_i64().unwrap_or(0);
                anyhow::ensure!(execution.generation >= generation, "stale source diagnosis");
                if execution.generation > generation {
                    summary = json!({});
                } else {
                    anyhow::ensure!(
                        summary["pod_uid"].is_null()
                            || (summary["pod_uid"] == execution.uid
                                && summary["pod_name"] == execution.name
                                && (summary["namespace"].is_null()
                                    || summary["namespace"] == execution.namespace)),
                        "source diagnostic Pod changed"
                    );
                }
                for (key, value) in [
                    ("run_id", json!(run)),
                    ("generation", json!(execution.generation)),
                    ("pod_uid", json!(execution.uid)),
                    ("pod_name", json!(execution.name)),
                    ("namespace", json!(execution.namespace)),
                    ("current_stage", json!(diagnostic.stage)),
                    ("diagnostic", json!(diagnostic)),
                ] {
                    summary[key] = value;
                }
                sql::execute(
                    &mut tx,
                    "UPDATE planning_runs SET source_preparation=$2 WHERE id=$1",
                    params![run, summary],
                )
                .await?;
            }
            sql::execute(
                &mut tx,
                "UPDATE planning_runs SET state='failed',error=$2,finished_at=clock_timestamp() WHERE id=$1",
                params![
                    run,
                    payload["error"].as_str().unwrap_or("Pi planning failed")
                ],
            )
            .await?;
            if !placement && !verification {
                sql::execute(
                &mut tx,
                "UPDATE builds SET status='failed',error=$2,finished_at=clock_timestamp() WHERE id=$1",
                params![
                    build,
                    payload["error"].as_str().unwrap_or("Pi planning failed")
                ],
            )
            .await?;
            }
            json!({"ok":true})
        } else if kind != "proposal" {
            json!({"error":"unknown coordinator event"})
        } else if payload["deadline_ms"]
            .as_i64()
            .is_none_or(|d| d <= chrono::Utc::now().timestamp_millis())
        {
            json!({"error":"planning deadline reached"})
        } else if let Some(error) = validation {
            json!({"error":error})
        } else if verification {
            match artifact_measurement {
                Some(measurement) if payload["kind"] == "submit_artifact_verification" => {
                    super::artifact_verification::record_verification(
                        &mut tx,
                        run,
                        payload,
                        measurement,
                    )
                    .await?
                }
                _ => json!({"error":"a measured artifact verification is required"}),
            }
        } else if payload["kind"] == "submit_placements" {
            let mut savepoint = tx.transaction().await?;
            let result =
                super::placements::persist_placements(&mut savepoint, &row, &payload["payload"])
                    .await;
            match result {
                Ok(value) => {
                    savepoint.commit().await?;
                    value
                }
                Err(error) => {
                    savepoint.rollback().await?;
                    json!({"error":error.to_string()})
                }
            }
        } else if payload["kind"] == "request_input"
            && row.decode::<String>("purpose")? != "placement"
        {
            let question = payload["payload"]["question"].as_str().unwrap_or("");
            if question.trim().is_empty() || question.len() > 8000 {
                json!({"error":"a concise question is required"})
            } else {
                let mut clarification = json!({"question":question,"run_id":run});
                if let Some(choices) = question_choices(&payload["payload"]["choices"]) {
                    clarification["choices"] = json!(choices);
                }
                sql::execute(
                    &mut tx,
                    "UPDATE builds SET status='needs_input',clarification=$2 WHERE id=$1",
                    params![build, clarification],
                )
                .await?;
                sql::execute(
                    &mut tx,
                    "UPDATE planning_runs SET state='needs_input',finished_at=clock_timestamp() WHERE id=$1",
                    params![run],
                )
                .await?;
                json!({"accepted":true,"needs_input":true})
            }
        } else if payload["kind"] == "submit_plan" {
            let mut savepoint = tx.transaction().await?;
            let result = async {
                let evidence =
                    validate_diagnostic_evidence(&mut savepoint, run, build, payload).await?;
                let preflight =
                    validate_preflight_evidence(&mut savepoint, run, build, payload).await?;
                let trials =
                    validate_source_trial_evidence(&mut savepoint, run, build, payload).await?;
                let context = super::planning::submission_context(&mut savepoint, &row).await?;
                let plan = prepare(context).await?;
                let value = super::planning::persist_plan(&mut savepoint, &row, plan).await?;
                Ok::<_, anyhow::Error>((value, evidence, preflight, trials))
            }
            .await;
            match result {
                Ok((value, evidence, preflight, trials)) => {
                    savepoint.commit().await?;
                    diagnostic_evidence = evidence;
                    preflight_task_ids = preflight;
                    source_trial_task_ids = trials;
                    value
                }
                Err(error) => {
                    savepoint.rollback().await?;
                    json!({"error":error.to_string()})
                }
            }
        } else {
            json!({"error":"invalid proposal kind"})
        };
        super::models::PlanningReceipt::create()
            .event_id(event)
            .input_hash(hash)
            .result(toasty::Json(result.clone()))
            .run_id(run)
            .generation(payload["generation"].as_i64())
            .exec(&mut tx)
            .await?;
        let mut audit = result.clone();
        if let Some(evidence) = diagnostic_evidence {
            audit["diagnostic_evidence"] = serde_json::to_value(evidence)?;
        }
        if !preflight_task_ids.is_empty() {
            audit["preflight_task_ids"] = json!(preflight_task_ids);
        }
        if !source_trial_task_ids.is_empty() {
            audit["source_trial_task_ids"] = json!(source_trial_task_ids);
        }
        super::models::PlanningEvent::create()
            .run_id(run)
            .kind("planning_result")
            .payload(toasty::Json(audit))
            .exec(&mut tx)
            .await?;
        tx.commit().await?;
        Ok(result)
    }

    pub(crate) async fn planning_deliveries(&self) -> Result<Vec<PlanningDelivery>> {
        let rows = sql::records(
            &mut self.pool.clone(),
            "SELECT * FROM planning_intents WHERE delivered_at IS NULL ORDER BY id LIMIT 64",
            params![],
            &[
                ("id", Type::I64),
                ("run_id", Type::Uuid),
                ("version", Type::I64),
                ("kind", Type::String),
                ("payload_ciphertext", Type::String),
                ("delivered_at", Type::Timestamp),
                ("created_at", Type::Timestamp),
            ],
        )
        .await?;
        Ok(rows
            .into_iter()
            .map(|row| {
                Ok::<_, artifactory_database::Error>(PlanningDelivery {
                    id: row.decode("id")?,
                    run_id: row.decode("run_id")?,
                    kind: row.decode("kind")?,
                    version: row.decode("version")?,
                    ciphertext: row.decode("payload_ciphertext")?,
                })
            })
            .collect::<artifactory_database::Result<_>>()?)
    }

    pub(crate) async fn save_planning_payload(&self, event: i64, sealed: String) -> Result<String> {
        Ok(sql::scalar(&mut self.pool.clone(), "UPDATE planning_intents SET payload_ciphertext=coalesce(payload_ciphertext,$2) WHERE id=$1 RETURNING payload_ciphertext", params![event, sealed]).await?)
    }

    pub(crate) async fn planning_delivered(&self, event: i64) -> Result<()> {
        sql::execute(
            &mut self.pool.clone(),
            "UPDATE planning_intents SET delivered_at=now() WHERE id=$1",
            params![event],
        )
        .await?;
        Ok(())
    }

    pub(crate) async fn planning_intent_context(&self, run: Uuid) -> Result<PlanningIntentContext> {
        let row=sql::record(&mut self.pool.clone(), "SELECT r.id,r.build_id,r.purpose,r.state,r.failed_targets,r.model_config,r.lease_hash,r.lease_expires_at,r.deadline_at,r.calls,r.usage,r.error,r.created_at,r.finished_at,r.workspace_id,b.project_id,b.source_manifest_id,b.goal,b.requested_ref,b.commit_sha,b.parameters,b.target_requirements,b.planning_context,b.revision_count,ss.digest,ss.manifest FROM planning_runs r JOIN builds b ON b.id=r.build_id LEFT JOIN source_manifests ss ON ss.id=b.source_manifest_id WHERE r.id=$1", params![run], &[("id", Type::Uuid),("build_id", Type::Uuid),("purpose", Type::String),("state", Type::String),("failed_targets", Type::List(Box::new(Type::String))),("model_config", Type::String),("lease_hash", Type::String),("lease_expires_at", Type::Timestamp),("deadline_at", Type::Timestamp),("calls", Type::I32),("usage", Type::String),("error", Type::String),("created_at", Type::Timestamp),("finished_at", Type::Timestamp),("workspace_id",Type::Uuid),("project_id", Type::Uuid),("source_manifest_id", Type::Uuid),("goal", Type::String),("requested_ref", Type::String),("commit_sha", Type::String),("parameters", Type::String),("target_requirements", Type::String),("planning_context", Type::String),("revision_count", Type::I32),("digest", Type::String),("manifest", Type::String)]).await?;
        let build: Uuid = row.decode("build_id")?;
        let current:Option<Value>=sql::optional_scalar(&mut self.pool.clone(), "SELECT contents FROM plan_revisions WHERE id=(SELECT current_plan_id FROM builds WHERE id=$1)", params![build]).await?;
        let failed:Vec<Value>=sql::scalars(&mut self.pool.clone(), &format!("WITH failures AS ({}) SELECT jsonb_strip_nulls(jsonb_build_object('target',target,'error',error,'failure_kind',failure_kind,'attempt_id',attempt_id,'image_execution_id',image_execution_id)) FROM failures WHERE build_id=$1 ORDER BY target", super::failures::LATEST_FAILURES), params![build]).await?;
        let purpose: String = row.decode("purpose")?;
        if purpose == super::artifact_verification::PURPOSE {
            let artifact = self.verification_artifact(run).await?;
            return Ok(PlanningIntentContext {
                workspace_id: row.decode("workspace_id")?,
                build_id: build,
                project_id: row.decode("project_id")?,
                source_manifest_id: None,
                digest: None,
                source_resolution: None,
                model: row.decode("model_config")?,
                context: json!({"purpose": purpose, "artifact": artifact.map(|artifact| artifact.context())}),
            });
        }
        let placement = purpose == "placement";
        let source_manifest_id: Option<Uuid> = row.decode("source_manifest_id")?;
        let mut context = json!({"purpose":purpose,"placement_task":self.placement_context(run).await?,"build_id":build,"goal":row.decode::<Option<String>>("goal")?,"ref":row.decode::<String>("requested_ref")?,"commit":row.decode::<Option<String>>("commit_sha")?,"parameters":row.decode::<Value>("parameters")?,"target_requirements":row.decode::<Value>("target_requirements")?,"project_context":row.decode::<Value>("planning_context")?,"source_manifest":if placement{None}else{row.decode::<Option<Value>>("manifest")?},"revision":row.decode::<i32>("revision_count")?,"current_plan":current,"failed_targets":failed,"nodes":self.planning_nodes(build).await?});
        if purpose == "initial" {
            let experience = sql::scalars::<Value>(
                &mut self.pool.clone(),
                include_str!("build_experience.sql"),
                params![build],
            )
            .await;
            match experience {
                Ok(rows) if !rows.is_empty() => context["build_experience"] = Value::Array(rows),
                Ok(_) => {}
                Err(error) => tracing::warn!(%build,%error,"prior build evidence unavailable"),
            }
            let targets = self.acp_preflight_targets(run).await?;
            if !targets.is_empty() {
                context["acp_preflight"] = json!({"targets": targets});
            }
        }
        if purpose == "revision" && source_manifest_id.is_some() {
            let now = chrono::Utc::now().timestamp_millis();
            let diagnostics: Vec<Value> = self
                .acp_candidates(run, None)
                .await?
                .into_iter()
                .filter(|candidate| candidate.ready_adapter(now).is_some())
                .map(|candidate| {
                    let failure = failed.iter().find(|failure| {
                        failure["attempt_id"]
                            .as_str()
                            .and_then(|id| Uuid::parse_str(id).ok())
                            == candidate.attempt_id
                    });
                    let mut diagnostic = json!({
                        "attempt_id": candidate.attempt_id,
                        "target": candidate.target,
                        "summary": failure.and_then(|value| value["error"].as_str())
                            .map(|summary| summary.chars().take(240).collect::<String>()),
                    });
                    if candidate.supports_source_trial() {
                        diagnostic["node_id"] = json!(candidate.node_id);
                        diagnostic["source_trial_supported"] = json!(true);
                    }
                    diagnostic
                })
                .collect();
            if !diagnostics.is_empty() {
                context["acp_diagnostics"] = json!(diagnostics);
            }
        }
        Ok(PlanningIntentContext {
            workspace_id: row.decode("workspace_id")?,
            build_id: build,
            project_id: row.decode("project_id")?,
            source_manifest_id: if placement { None } else { source_manifest_id },
            digest: if placement {
                None
            } else {
                row.decode("digest")?
            },
            source_resolution: if !placement && source_manifest_id.is_none() {
                Some(artifactory_planning_protocol::SourceResolution {
                    source_id: build,
                    repository_url: sql::scalar(
                        &mut self.pool.clone(),
                        "SELECT source_repository_url FROM builds WHERE id=$1",
                        params![build],
                    )
                    .await?,
                    commit_sha: row
                        .decode::<Option<String>>("commit_sha")?
                        .context("commit not pinned")?,
                })
            } else {
                None
            },
            model: row.decode("model_config")?,
            context,
        })
    }
}

#[cfg(test)]
#[path = "planning_bridge_tests.rs"]
mod tests;
