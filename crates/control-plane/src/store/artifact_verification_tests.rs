//! [INPUT]: 依赖隔离数据库、成功构建的候选制品与原生检查回执。
//! [OUTPUT]: 验证 Control 流式核验、租约接管、重试、Pi 冒烟测试与发布门槛。
//! [POS]: Release 制品核验的数据库回归。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{Database, Result, Uuid, json, params, sql};

#[tokio::test]
#[ignore = "requires isolated PostgreSQL"]
async fn release_requires_a_current_candidate_integrity_receipt() -> Result<()> {
    use super::super::{PlanningEventCommit, artifact_verification::RULE};
    use axum::{Router, routing::get};
    use sha2::{Digest, Sha256};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let storage = crate::storage::tests::fixture(&format!("http://{}", listener.local_addr()?));
    let body = std::sync::Arc::new(tokio::sync::RwLock::new("fail"));
    let bytes = body.clone();
    let server = tokio::spawn(async move {
        let router = Router::new().route(
            "/artifacts/{id}",
            get(move || {
                let bytes = bytes.clone();
                async move { *bytes.read().await }
            }),
        );
        axum::serve(listener, router).await.unwrap();
    });
    let db = Database::new().await?;
    let result = async {
        let release = db.release("4.0.0").await?;
        let build = db.build(release).await?;
        db.resolve(build, &"a".repeat(40)).await?;
        let (_, artifact) = db.artifact(build).await?;
        let mut connection = db.pool.clone();
        sql::execute(
            &mut connection,
            "UPDATE projects SET acp_policy=$2 WHERE id=$1",
            params![db.project, json!({"artifact_verification_rule":RULE})],
        )
        .await?;
        sql::execute(
            &mut connection,
            "UPDATE builds SET model_config_snapshot=NULL WHERE id=$1",
            params![build],
        )
        .await?;
        sql::execute(
            &mut connection,
            "UPDATE artifacts SET sha256=$2 WHERE id=$1",
            params![artifact, hex::encode(Sha256::digest(b"pass"))],
        )
        .await?;
        assert!(db.store.publish_transaction(build).await.is_err());
        db.store.queue_artifact_verifications(false).await?;
        db.store.queue_artifact_verifications(false).await?;
        let records = db.store.artifact_verifications(build).await?;
        assert_eq!(records.len(), 1);
        let run = records[0]["run_id"].as_str().unwrap().parse()?;
        let verification = records[0]["id"].as_str().unwrap().parse()?;
        let (a, b) = tokio::join!(db.store.claim_identity(), db.store.claim_identity());
        let (a, b) = (a?, b?);
        assert_ne!(a.is_some(), b.is_some());
        let expired = a.or(b).unwrap();
        assert_eq!(expired.run, run);
        let payload = json!({"generation":1,"error":"remote failure"});
        let remote = db
            .store
            .commit_planning_event(
                PlanningEventCommit {
                    event: Uuid::new_v4(),
                    run,
                    build,
                    hash: "failed".into(),
                    kind: "failed",
                    payload: &payload,
                    validation: None,
                    artifact_measurement: None,
                },
                |_| async { anyhow::bail!("unexpected plan preparation") },
            )
            .await?;
        assert!(remote["error"].is_string());
        sql::execute(
            &mut connection,
            "UPDATE planning_runs SET lease_expires_at=now()-interval '1 second' WHERE id=$1",
            params![run],
        )
        .await?;
        let current = db.store.claim_identity().await?.unwrap();
        assert_eq!(current.run, run);
        db.store.verify_identity(&storage, expired).await?;
        assert_eq!(
            db.store.artifact_verifications(build).await?[0]["state"],
            "leased"
        );
        db.store.verify_identity(&storage, current).await?;
        let records = db.store.artifact_verifications(build).await?;
        assert_eq!(records[0]["state"], "failed");
        assert!(records[0]["evidence"].is_null());
        assert!(db.store.publish_transaction(build).await.is_err());
        let retry = db
            .store
            .retry_artifact_verification(build, verification)
            .await?;
        let claim = db.store.claim_identity().await?.unwrap();
        assert_eq!(claim.run, retry);
        *body.write().await = "pass";
        db.store.verify_identity(&storage, claim).await?;
        let records = db.store.artifact_verifications(build).await?;
        assert_eq!(records[0]["state"], "succeeded");
        assert_eq!(records[0]["evidence"]["artifact_id"], json!(artifact));
        assert_eq!(records[0]["evidence"]["size"], 4);
        assert!(!records[0].to_string().contains("object_key"));
        assert_eq!(
            sql::scalar::<i64>(
                &mut connection,
                "SELECT count(*) FROM planning_intents WHERE run_id IN ($1,$2)",
                params![run, retry]
            )
            .await?,
            0
        );
        assert_eq!(db.store.publish_transaction(build).await?, release);
        Ok(())
    }
    .await;
    server.abort();
    db.close().await?;
    result
}

#[tokio::test]
#[ignore = "requires isolated PostgreSQL"]
async fn identity_batch_rejects_revoked_policy_during_download() -> Result<()> {
    use super::super::artifact_verification::RULE;
    use axum::{Router, routing::get};
    use sha2::{Digest, Sha256};
    let db = Database::new().await?;
    let result = async {
        let mut conn = db.pool.clone();
        let release = db.release("4.0.2").await?;
        for _ in 0..2 {
            let build = db.build(release).await?;
            db.resolve(build, &"a".repeat(40)).await?;
            let (_, artifact) = db.artifact(build).await?;
            sql::execute(
                &mut conn,
                "UPDATE artifacts SET sha256=$2 WHERE id=$1",
                params![artifact, hex::encode(Sha256::digest(b"pass"))],
            )
            .await?;
        }
        sql::execute(
            &mut conn,
            "UPDATE projects SET acp_policy=$2 WHERE id=$1",
            params![db.project, json!({"artifact_verification_rule":RULE})],
        )
        .await?;
        db.store.queue_artifact_verifications(true).await?;
        let claim = db.store.claim_identity().await?.unwrap();
        let other = db.store.claim_identity().await?.unwrap();
        assert_ne!(claim.run, other.run);
        assert!(db.store.claim_identity().await?.is_none());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let storage = crate::storage::tests::fixture(&format!("http://{}", listener.local_addr()?));
        let pool = db.pool.clone();
        let project = db.project;
        let server = tokio::spawn(async move {
            let router = Router::new().route(
                "/artifacts/{id}",
                get(move || {
                    let mut connection = pool.clone();
                    async move {
                        sql::execute(
                            &mut connection,
                            "UPDATE projects SET acp_policy='{}' WHERE id=$1",
                            params![project],
                        )
                        .await
                        .unwrap();
                        "pass"
                    }
                }),
            );
            axum::serve(listener, router).await.unwrap();
        });
        let run = claim.run;
        db.store.verify_identity(&storage, claim).await?;
        server.abort();
        db.store.queue_artifact_verifications(true).await?;
        let states: Vec<String> = sql::scalars(
            &mut conn,
            "SELECT state FROM planning_runs WHERE control_verification ORDER BY state",
            params![],
        )
        .await?;
        assert_eq!(states, ["canceled", "failed"]);
        assert_eq!(
            sql::scalar::<i64>(
                &mut conn,
                "SELECT count(*) FROM artifact_verifications WHERE evidence IS NOT NULL",
                params![]
            )
            .await?,
            0
        );
        assert_eq!(
            sql::scalar::<i64>(
                &mut conn,
                "SELECT count(*) FROM planning_intents WHERE run_id IN ($1,$2)",
                params![run, other.run]
            )
            .await?,
            0
        );
        Ok(())
    }
    .await;
    db.close().await?;
    result
}

#[tokio::test]
#[ignore = "requires isolated PostgreSQL"]
async fn smoke_verification_admits_the_next_candidate_after_the_current_run_finishes() -> Result<()>
{
    use super::super::artifact_verification::SMOKE_RULE as RULE;
    let db = Database::new().await?;
    let result = async {
        let release = db.release("4.0.1").await?;
        let first = db.build(release).await?;
        let second = db.build(release).await?;
        for build in [first, second] {
            db.resolve(build, &"a".repeat(40)).await?;
            db.artifact(build).await?;
        }
        let mut connection = db.pool.clone();
        sql::execute(
            &mut connection,
            "UPDATE projects SET acp_policy=$2 WHERE id=$1",
            params![db.project, json!({"artifact_verification_rule":RULE})],
        )
        .await?;
        db.store.queue_artifact_verifications(false).await?;
        assert!(db.store.artifact_verifications(first).await?.is_empty());
        assert!(db.store.artifact_verifications(second).await?.is_empty());
        db.store.queue_artifact_verifications(true).await?;
        db.store.queue_artifact_verifications(true).await?;
        assert!(db.store.claim_identity().await?.is_none());
        let runs: Vec<Uuid> = sql::scalars(
            &mut connection,
            "SELECT run_id FROM artifact_verifications",
            params![],
        )
        .await?;
        assert_eq!(runs.len(), 1);
        sql::execute(
            &mut connection,
            "UPDATE planning_runs SET state='failed' WHERE id=$1",
            params![runs[0]],
        )
        .await?;
        db.store.queue_artifact_verifications(true).await?;
        let records = sql::scalars::<Uuid>(
            &mut connection,
            "SELECT run_id FROM artifact_verifications",
            params![],
        )
        .await?;
        assert_eq!(records.len(), 2);
        assert!(records.contains(&runs[0]));
        Ok(())
    }
    .await;
    db.close().await?;
    result
}

#[tokio::test]
#[ignore = "requires isolated PostgreSQL"]
async fn native_smoke_release_requires_the_bound_zero_exit_receipt() -> Result<()> {
    use super::super::{
        PlanningEventCommit,
        acp::{Admission, TaskKind},
        artifact_verification::SMOKE_RULE,
    };
    use artifactory_emissary_protocol::{
        acp::{DiagnosticResult, DiagnosticState, StartReply, TaskUpdate},
        source_trial::{
            ARTIFACT_CAPABILITY, ARTIFACT_RECIPES_KEY, ArtifactRecipeScope,
            LEGACY_ARTIFACT_RECIPES_KEY, SOURCE_TRIAL_EVIDENCE_ID, SourceTrialInput,
            SourceTrialObservation, TrialArtifact,
        },
    };
    use artifactory_planning_protocol::PlanningGrant;
    let db = Database::new().await?;
    let result = async {
        let release = db.release("4.1.0").await?;
        let build = db.build(release).await?;
        db.resolve(build, &"a".repeat(40)).await?;
        let (_, artifact) = db.artifact(build).await?;
        let mut connection = db.pool.clone();
        let owner = Uuid::new_v4();
        let startup = Uuid::new_v4();
        let session = Uuid::new_v4();
        let now = chrono::Utc::now().timestamp_millis();
        let recipe_sha256 = "c".repeat(64);
        let other_project = Uuid::new_v4();
        let scope = ArtifactRecipeScope { project_id: db.project, path: "cli.tar.gz".into() };
        let node: Uuid = sql::scalar(&mut connection,
            "SELECT node_id FROM attempts a JOIN artifacts ar ON ar.attempt_id=a.id WHERE ar.id=$1",
            params![artifact]).await?;
        sql::execute(&mut connection,
            "UPDATE workspaces SET acp_policy=$1",
            params![json!({"model_origins":["https://model.example"]})]).await?;
        sql::execute(&mut connection,
            "UPDATE projects SET acp_policy=$2 WHERE id=$1",
            params![db.project,json!({"adapter_priority":["fixture"],"artifact_verification_rule":SMOKE_RULE})]).await?;
        sql::execute(&mut connection,
            "UPDATE nodes SET acp_enabled=true,startup_id=$2,active_session=$3,connection_owner=$4,last_seen=clock_timestamp(),
              capabilities=$5,metadata=$6,diagnostics=$7 WHERE id=$1",
            params![node,startup,session,owner,
                json!(["acp-diagnostics-v1","acp-preflight-v1",ARTIFACT_CAPABILITY]),
                json!({"emissary.acp":{"adapters":[{"id":"fixture","adapter_version":"1","protocol_version":1,
                    "model_origins":["https://model.example"]}]},"emissary.acp_preflight_adapters":["fixture"],
                    ARTIFACT_RECIPES_KEY: {
                        "launch":{"sha256":recipe_sha256,"scope":scope},
                        "other-project":{"sha256":recipe_sha256,"scope":{"project_id":other_project,"path":"cli.tar.gz"}},
                        "other-path":{"sha256":recipe_sha256,"scope":{"project_id":db.project,"path":"source.tar.gz"}},
                    },
                    LEGACY_ARTIFACT_RECIPES_KEY: {"legacy":recipe_sha256}}),
                json!({"acp":{"observed_at_ms":now,"startup_id":startup,"control_session":session,
                    "adapters":[{"id":"fixture","state":"ready","free_slots":1}]}})]).await?;
        db.store.queue_artifact_verifications(true).await?;
        let run: Uuid = sql::scalar(&mut connection,
            "SELECT run_id FROM artifact_verifications WHERE artifact_id=$1", params![artifact]).await?;
        let measured = db.store.verification_artifact(run).await?.unwrap().context();
        assert_eq!(measured["rule"], SMOKE_RULE);
        assert_eq!(measured["path"], scope.path);
        let query = crate::node_query::Query { node_id: Some(node), ..Default::default() };
        let nodes = db.store.query_nodes(run, build, &query, "get_node").await?;
        assert_eq!(nodes[0]["acp"]["artifact_smoke_recipes"], json!({"launch":recipe_sha256}));
        assert_eq!(nodes[0]["acp"]["artifact_smoke_ready"], true);
        assert!(nodes[0]["metadata"].get(ARTIFACT_RECIPES_KEY).is_none());
        assert!(nodes[0]["metadata"].get(LEGACY_ARTIFACT_RECIPES_KEY).is_none());
        let nodes = db.store.query_nodes(Uuid::new_v4(), build, &query, "get_node").await?;
        assert!(nodes[0]["acp"].get("artifact_smoke_recipes").is_none());
        let mut trial = SourceTrialInput {
            recipe: "launch".into(), recipe_sha256, revision: None,
            artifact: Some(TrialArtifact { artifact_id: artifact, sha256: "b".repeat(64), size: 4, scope }),
        };
        let binding = trial.artifact.as_mut().unwrap();
        binding.size = 5;
        assert!(db.store.delegated_candidate(run,node,"cli",TaskKind::Trial(&trial)).await?.is_none());
        trial.artifact.as_mut().unwrap().size = 4;
        for wrong in ["other-project", "other-path", "legacy"] {
            trial.recipe = wrong.into();
            assert!(db.store.delegated_candidate(run,node,"cli",TaskKind::Trial(&trial)).await?.is_none());
        }
        trial.recipe = "launch".into();
        let kind = TaskKind::Trial(&trial);
        let candidate = db.store.delegated_candidate(run,node,"cli",kind).await?.unwrap();
        let grant = PlanningGrant {
            run_id:run, generation:1, execution_uid:"fixture".into(),
            deadline_ms:now+60_000, lease_until_ms:now+15_000,
        };
        let StartReply::Task(status) = db.store.admit_acp(Admission {
            kind, candidate:&candidate, grant:&grant, request_id:Uuid::new_v4(),
            request_digest:"request", input_digest:"input", ciphertext:"fixture",
            deadline:now+45_000, adapter:"fixture",
        }).await? else { anyhow::bail!("smoke task rejected") };
        let task = db.store.acp_task(status.task_id).await?.unwrap();
        let expiry = chrono::Utc::now().timestamp_millis()+12_000;
        assert!(db.store.extend_acp(&task,owner,expiry).await?);
        assert_eq!(db.store.smoke_material(&task,&task.grant(expiry),expiry).await?.0, artifact.to_string());
        let submit = |task_id, generation| {
            let store = db.store.clone();
            let measured = measured.clone();
            async move {
                let payload = json!({"generation":generation,"kind":"submit_artifact_verification",
                    "deadline_ms":now+60_000,"payload":{"artifact_id":artifact,"task_id":task_id}});
                store.commit_planning_event(PlanningEventCommit {
                    event:Uuid::new_v4(),run,build,hash:"verified".into(),kind:"proposal",
                    payload:&payload,validation:None,artifact_measurement:Some(measured),
                }, |_| async { anyhow::bail!("unexpected plan preparation") }).await
            }
        };
        assert!(submit(task.id,1).await?["error"].is_string());
        assert!(db.store.publish_transaction(build).await.is_err());
        db.store.commit_acp_update(&TaskUpdate {
            grant:task.grant(expiry),sequence:2,state:DiagnosticState::Succeeded,reason:None,
            result:Some(DiagnosticResult { summary:"started".into(),evidence_ids:vec![SOURCE_TRIAL_EVIDENCE_ID.into()],
                recommendations:vec![] }),cleaned_up:true,preflight_observation:None,
            source_trial_observation:Some(SourceTrialObservation {
                source_digest:task.source_digest.clone(),specification_digest:trial.digest()?,exit_code:Some(0),
            }),maintenance_observation:None,
        },Some(expiry)).await?;
        assert!(db.store.smoke_material(&task,&task.grant(expiry),expiry).await.is_err());
        assert!(submit(Uuid::new_v4(),1).await?["error"].is_string());
        sql::execute(&mut connection,
            "UPDATE nodes SET metadata=jsonb_set(metadata,ARRAY[$2::text,'launch','scope','path'],
                to_jsonb('source.tar.gz'::text)) WHERE id=$1",
            params![node,ARTIFACT_RECIPES_KEY]).await?;
        assert!(submit(task.id,1).await?["error"].is_string());
        sql::execute(&mut connection,
            "UPDATE nodes SET metadata=jsonb_set(metadata,ARRAY[$2::text,'launch','scope','path'],
                to_jsonb('cli.tar.gz'::text)) WHERE id=$1",
            params![node,ARTIFACT_RECIPES_KEY]).await?;
        assert_eq!(submit(task.id,1).await?["verification"]["native"]["task_id"], json!(task.id));
        assert_eq!(db.store.publish_transaction(build).await?, release);
        Ok(())
    }.await;
    db.close().await?;
    result
}
