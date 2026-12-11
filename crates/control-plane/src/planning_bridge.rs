//! [INPUT]: 依赖 Coordinator 授权、源码清单和持久业务状态。
//! [OUTPUT]: 传递规划意图、材料与提案回执，固定候选制品核验范围。
//! [POS]: Coordinator 的业务授权边界；集群等待不占构建行锁。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::{crypto, state::AppState};
use anyhow::{Context, Result, ensure};
use artifactory_emissary_protocol::acp::{Evidence, StartDiagnostic, StartReply};
use artifactory_planning_protocol::{ModelConfiguration, PlanningGrant, RunIntent};
use artifactory_service_transport::service::{self, Client};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State},
    routing::post,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::time::Duration;
use uuid::Uuid;

pub fn coordinator() -> Result<Client> {
    Client::new(
        service::required("ARTIFACTORY_PLANNING_URL")?,
        service::required("ARTIFACTORY_SERVICE_TOKEN")?,
    )
}
pub fn routes(state: AppState) -> Router {
    let Some(token) = std::env::var("ARTIFACTORY_SERVICE_TOKEN")
        .ok()
        .filter(|v| v.len() >= 32)
    else {
        return Router::new();
    };
    service::protected(
        Router::new()
            .route("/internal/planning/event", post(event))
            .route("/internal/planning/tool", post(tool))
            .route("/internal/planning/source-material", post(source_material))
            .layer(DefaultBodyLimit::max(service::SERVICE_JSON_LIMIT))
            .with_state(state),
        token,
    )
}
async fn source_material(
    State(s): State<AppState>,
    Json(v): Json<Value>,
) -> artifactory_service_transport::error::Result<Json<Value>> {
    Ok(Json(planning_source_material(&s, v).await?))
}
async fn planning_source_material(s: &AppState, v: Value) -> Result<Value> {
    let run = id(&v, "run_id")?;
    ensure!(
        v["service_account"] == "artifactory-planning-worker",
        "wrong planning service account"
    );
    validate_source_execution(&v).await?;
    let build = s.store.preparation_build(run).await?;
    let material = s
        .store
        .build_source_material(&s.settings.master_key, build)
        .await?;
    validate_source_execution(&v).await?;
    Ok(serde_json::to_value(material)?)
}
async fn validate_source_execution(v: &Value) -> Result<()> {
    let current: Value = coordinator()?
        .post("/v1/get", &json!({"run_id":id(v,"run_id")?}))
        .await?;
    ensure!(
        current["status"] == "provisioning"
            && current["lifecycle"]["generation"] == v["generation"]
            && current["execution"]["uid"] == v["pod_uid"]
            && current["execution"]["namespace"] == v["namespace"]
            && current["execution"]["name"] == v["pod_name"]
            && current["lifecycle"]["canceled"] != true
            && current["lifecycle"]["pending"] != true,
        "planning execution changed"
    );
    Ok(())
}
fn id(v: &Value, key: &str) -> Result<Uuid> {
    Ok(Uuid::parse_str(
        v[key].as_str().context("missing identifier")?,
    )?)
}
async fn tool(
    State(s): State<AppState>,
    Json(v): Json<Value>,
) -> artifactory_service_transport::error::Result<Json<Value>> {
    if matches!(
        v["name"].as_str(),
        Some(
            "acp_start_diagnostic"
                | "acp_start_preflight"
                | "acp_start_source_trial"
                | "acp_start_maintenance"
                | "acp_start_artifact_smoke"
                | "acp_get_diagnostic"
        )
    ) {
        return Ok(Json(diagnostic_tool(&s, v).await?));
    }
    let run = id(&v, "run_id")?;
    let build = s.store.planning_tool_build(run).await?;
    Ok(Json(match v["name"].as_str() {
        Some(name @ ("node_capabilities" | "summarize_nodes" | "query_nodes" | "get_node")) => {
            crate::node_query::tool(&s, run, build, name, &v["arguments"]).await?
        }
        Some("read_logs") => crate::planning::read_logs(&s, build, &v["arguments"]).await?,
        _ => json!({"error":"tool not permitted"}),
    }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StartDiagnosticArguments {
    attempt_id: Uuid,
    kind: artifactory_emissary_protocol::acp::DiagnosticKind,
    #[serde(default)]
    source_ranges: Vec<artifactory_emissary_protocol::acp::SourceRange>,
    source_digest: String,
    excerpts: Vec<Evidence>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GetDiagnosticArguments {
    task_id: Uuid,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StartPreflightArguments {
    node_id: Uuid,
    target: String,
    source_digest: String,
    objective: String,
    probes: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TrialArguments {
    node_id: Uuid,
    target: String,
    source_digest: String,
    recipe: String,
    recipe_sha256: String,
    revision: Option<TrialCandidate>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TrialCandidate {
    attempt_id: Uuid,
    candidate_plan: Value,
    step: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MaintenanceArguments {
    node_id: Uuid,
    target: String,
    action: artifactory_emissary_protocol::maintenance::Action,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SmokeArguments {
    artifact_id: Uuid,
    node_id: Uuid,
    recipe: String,
    recipe_sha256: String,
}

async fn diagnostic_tool(s: &AppState, v: Value) -> Result<Value> {
    let grant: PlanningGrant = serde_json::from_value(v["grant"].clone())?;
    ensure!(id(&v, "run_id")? == grant.run_id, "diagnostic run changed");
    let reply = match v["name"].as_str() {
        Some("acp_start_diagnostic") => {
            let request_id = id(&v, "request_id")?;
            let args: StartDiagnosticArguments = serde_json::from_value(v["arguments"].clone())?;
            let request = StartDiagnostic {
                attempt_id: args.attempt_id,
                kind: args.kind,
                source_ranges: args.source_ranges,
            };
            crate::acp::start_diagnostic(
                s,
                &grant,
                request_id,
                &request,
                &args.source_digest,
                &args.excerpts,
            )
            .await?
        }
        Some("acp_start_preflight") => {
            let request_id = id(&v, "request_id")?;
            let args: StartPreflightArguments = serde_json::from_value(v["arguments"].clone())?;
            crate::acp::start_preflight(
                s,
                &grant,
                request_id,
                args.node_id,
                &args.target,
                &args.source_digest,
                artifactory_emissary_protocol::acp::PreflightInput {
                    objective: args.objective,
                    probes: args.probes,
                },
            )
            .await?
        }
        Some("acp_start_source_trial") => {
            let args: TrialArguments = serde_json::from_value(v["arguments"].clone())?;
            let revision = if let Some(revision) = args.revision {
                let source = s.store.planning_run_source(grant.run_id).await?;
                let parsed = crate::planning::parse_plan(
                    &source.planning_context,
                    revision.candidate_plan.clone(),
                )?;
                let target = parsed
                    .recipe
                    .targets
                    .get(&args.target)
                    .context("candidate target missing")?;
                let mut steps = target
                    .steps
                    .iter()
                    .filter(|step| step.name == revision.step && step.phase == "build");
                let step = steps.next().context("candidate build step missing")?;
                ensure!(
                    steps.next().is_none() && target.executor == "native",
                    "ambiguous native candidate step"
                );
                let base = s
                    .store
                    .trial_base_plan(grant.run_id, revision.attempt_id)
                    .await?;
                Some(artifactory_emissary_protocol::source_trial::TrialRevision {
                    attempt_id: revision.attempt_id,
                    base_plan_sha256: base,
                    candidate_plan_sha256: crypto::hash(serde_json::to_vec(
                        &revision.candidate_plan,
                    )?),
                    step_sha256: crypto::hash(&step.run),
                })
            } else {
                None
            };
            crate::acp::start_source_trial(
                s,
                &grant,
                id(&v, "request_id")?,
                args.node_id,
                &args.target,
                &args.source_digest,
                artifactory_emissary_protocol::source_trial::SourceTrialInput {
                    recipe: args.recipe,
                    recipe_sha256: args.recipe_sha256,
                    revision,
                    artifact: None,
                },
            )
            .await?
        }
        Some("acp_start_maintenance") => {
            let args: MaintenanceArguments = serde_json::from_value(v["arguments"].clone())?;
            crate::acp::start_maintenance(
                s,
                &grant,
                id(&v, "request_id")?,
                args.node_id,
                &args.target,
                args.action,
            )
            .await?
        }
        Some("acp_start_artifact_smoke") => {
            use artifactory_emissary_protocol::source_trial::{
                ArtifactRecipeScope, SourceTrialInput, TrialArtifact,
            };
            let args: SmokeArguments = serde_json::from_value(v["arguments"].clone())?;
            let artifact = s
                .store
                .verification_artifact(grant.run_id)
                .await?
                .filter(|artifact| {
                    artifact.artifact_id == args.artifact_id
                        && artifact.rule == crate::store::artifact_verification::SMOKE_RULE
                })
                .context("candidate artifact is not authorized")?;
            let source = s.store.planning_run_source(grant.run_id).await?;
            let digest = s
                .store
                .source_manifest_digest(
                    source
                        .source_manifest_id
                        .context("source manifest missing")?,
                )
                .await?;
            crate::acp::start_source_trial(
                s,
                &grant,
                id(&v, "request_id")?,
                args.node_id,
                &artifact.target,
                &digest,
                SourceTrialInput {
                    recipe: args.recipe,
                    recipe_sha256: args.recipe_sha256,
                    revision: None,
                    artifact: Some(TrialArtifact {
                        artifact_id: artifact.artifact_id,
                        sha256: artifact.sha256,
                        size: u64::try_from(artifact.size)?,
                        scope: ArtifactRecipeScope {
                            project_id: artifact.project_id,
                            path: artifact.path,
                        },
                    }),
                },
            )
            .await?
        }
        Some("acp_get_diagnostic") => {
            let args: GetDiagnosticArguments = serde_json::from_value(v["arguments"].clone())?;
            crate::acp::get_diagnostic(s, &grant, args.task_id).await?
        }
        _ => anyhow::bail!("diagnostic tool not permitted"),
    };
    Ok(match reply {
        StartReply::Task(status) => serde_json::to_value(status)?,
        StartReply::Unavailable { reason } => json!({"state":"unavailable","reason":reason}),
    })
}
pub async fn accept_event(s: &AppState, v: Value) -> Result<Value> {
    let event = id(&v, "event_id")?;
    let run = id(&v, "run_id")?;
    let hash = crypto::hash(serde_json::to_vec(&v)?);
    if let Some(receipt) = s.store.planning_receipt(event).await? {
        ensure!(receipt.input_hash == hash, "event ID reused");
        return Ok(receipt.result);
    }
    let kind = v["kind"].as_str().context("missing event kind")?;
    let payload = &v["payload"];
    if matches!(
        kind,
        "source_ready" | "source_progress" | "source_local_ready" | "planning_started"
    ) {
        return s
            .store
            .commit_preparation_event(event, run, &hash, kind, payload)
            .await;
    }
    let run_source = s.store.planning_run_source(run).await?;
    let mut validation = None;
    let mut artifact_measurement = None;
    if kind == "proposal" {
        let remote: Value = coordinator()?
            .post("/v1/get", &json!({"run_id":run}))
            .await?;
        ensure!(
            remote["lifecycle"]["generation"] == payload["generation"],
            "stale coordinator generation"
        );
        if payload["kind"] == "submit_artifact_verification" {
            let artifact = s.store.verification_artifact(run).await?;
            if let Some(artifact) = artifact.filter(|artifact| {
                let input = &payload["payload"];
                if artifact.rule == crate::store::artifact_verification::SMOKE_RULE {
                    input["artifact_id"] == json!(artifact.artifact_id)
                        && input.as_object().is_some_and(|args| args.len() == 2)
                        && id(input, "task_id").is_ok()
                } else {
                    *input == json!({"artifact_id":artifact.artifact_id})
                }
            }) {
                let remaining = payload["deadline_ms"]
                    .as_i64()
                    .unwrap_or_default()
                    .saturating_sub(chrono::Utc::now().timestamp_millis());
                if remaining <= 0 {
                    validation = Some("artifact verification deadline reached".into());
                } else {
                    let outcome = tokio::time::timeout(
                        Duration::from_millis((remaining as u64).min(60_000)),
                        s.storage.verify_artifact(
                            &artifact.object_key,
                            artifact.size,
                            &artifact.sha256,
                        ),
                    )
                    .await;
                    match outcome {
                        Ok(Ok(())) => artifact_measurement = Some(artifact.context()),
                        Ok(Err(error)) => {
                            tracing::warn!(%run, %error, "candidate artifact integrity check failed");
                            validation = Some("candidate artifact integrity check failed".into());
                        }
                        Err(_) => {
                            validation = Some("candidate artifact integrity check timed out".into())
                        }
                    }
                }
            } else {
                validation = Some("artifact verification input or authorization changed".into());
            }
        } else if payload["kind"] == "submit_plan" {
            let digest = s
                .store
                .source_manifest_digest(
                    run_source
                        .source_manifest_id
                        .context("source manifest missing")?,
                )
                .await?;
            ensure!(payload["source_digest"] == digest, "source digest changed");
            let plan = payload["payload"]
                .get("plan")
                .unwrap_or(&payload["payload"]);
            let prepared = (|| -> Result<_> {
                let plan = crate::planning::parse_plan(&run_source.planning_context, plan.clone())?;
                crate::images::ensure_targets_enabled(
                    plan.recipe.targets.values(),
                    crate::images::enabled(),
                )?;
                Ok(plan)
            })();
            match prepared {
                Err(error) => validation = Some(error.to_string()),
                Ok(plan) => match crate::images::validate_plan_pools(&plan).await {
                    Ok(()) => (),
                    Err(error @ crate::images::PoolValidationError::MissingPool(_)) => {
                        validation = Some(error.to_string());
                    }
                    Err(error) => return Err(error.into()),
                },
            }
        }
    }
    s.store
        .commit_planning_event(
            crate::store::PlanningEventCommit {
                event,
                run,
                build: run_source.build_id,
                hash,
                kind,
                payload,
                validation,
                artifact_measurement,
            },
            |context| async move {
                crate::planning::prepare_plan(
                    s,
                    context,
                    payload["payload"]
                        .get("plan")
                        .unwrap_or(&payload["payload"])
                        .clone(),
                )
                .await
            },
        )
        .await
}
async fn event(
    State(s): State<AppState>,
    Json(v): Json<Value>,
) -> artifactory_service_transport::error::Result<Json<Value>> {
    Ok(Json(accept_event(&s, v).await?))
}
pub async fn deliver_intents(s: &AppState) -> Result<()> {
    let rows = s.store.planning_deliveries().await?;
    for row in rows {
        let event: i64 = row.id;
        let run: Uuid = row.run_id;
        let value = if row.kind == "cancel" {
            json!({"run_id":run,"version":row.version,"canceled":true})
        } else {
            let ciphertext = if let Some(value) = row.ciphertext {
                value
            } else {
                let intent = make_intent(s, run).await?;
                let sealed = crypto::seal(&s.settings.master_key, &serde_json::to_vec(&intent)?)?;
                s.store.save_planning_payload(event, sealed).await?
            };
            RunIntent::persisted_value(&crypto::open(&s.settings.master_key, &ciphertext)?)?
        };
        let _: Value = coordinator()?.post("/v1/intent", &value).await?;
        s.store.planning_delivered(event).await?;
    }
    Ok(())
}
async fn make_intent(s: &AppState, run: Uuid) -> Result<RunIntent> {
    let input = s.store.planning_intent_context(run).await?;
    let build = input.build_id;
    let mut model = input.model;
    model["api_key"] = json!(String::from_utf8(crypto::open(
        &s.settings.master_key,
        model["key_ciphertext"]
            .as_str()
            .context("model credential missing")?
    )?)?);
    model.as_object_mut().unwrap().remove("key_ciphertext");
    let context = input.context;
    Ok(RunIntent {
        source_resolution: input.source_resolution,
        workspace_id: input.workspace_id,
        run_id: run,
        build_id: build,
        project_id: input.project_id,
        version: 1,
        source_manifest_id: input.source_manifest_id,
        source_digest: input.digest,
        context,
        model: ModelConfiguration {
            id: Uuid::parse_str(model["id"].as_str().context("profile ID missing")?)?,
            api: model["api"]
                .as_str()
                .context("model protocol missing")?
                .into(),
            base_url: model["base_url"]
                .as_str()
                .context("model URL missing")?
                .into(),
            model: model["model"].as_str().context("model missing")?.into(),
            api_key: model["api_key"].as_str().unwrap_or_default().into(),
            parameters: model["parameters"].clone(),
            max_calls: model["max_calls"].as_u64().unwrap_or(20) as u32,
            timeout_seconds: model["timeout_seconds"].as_u64().unwrap_or(600) as u32,
        },
        pool: std::env::var("ARTIFACTORY_PLANNING_POOL").unwrap_or("default".into()),
    })
}
