//! [INPUT]: 依赖隔离 PostgreSQL、项目授权和规划提案事务。
//! [OUTPUT]: 验证候选答案、回答和补充的权限、并发替换、上下文继承和预览资格。
//! [POS]: 共用规划桥的数据库夹具，核对真实意图和审计记录。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{Database, PlanningEventCommit, Result, Uuid, Value, json, params, sql};
use crate::auth::{Auth, CredentialKind};
use crate::error::ApiError;

fn actor(project: Uuid, role: &str) -> Auth {
    let mut auth = Auth::scoped(Uuid::new_v4(), role, vec![project], CredentialKind::Session);
    auth.workspace_id = Uuid::from_u128(1);
    auth
}

#[test]
fn question_choices_are_optional_and_keep_the_entire_decision() {
    use super::super::question_choices;
    let longest = "构".repeat(48);
    assert_eq!(
        question_choices(&json!([" ZIP ", "DMG", "应用", longest])),
        Some(vec!["ZIP", "DMG", "应用", longest.as_str()])
    );
    for invalid in [
        json!(null),
        json!("a"),
        json!(["only"]),
        json!(["a", "b", "c", "d", "e"]),
        json!(["a", " a "]),
        json!(["a", " "]),
        json!(["a", 1]),
        json!(["a", "b\nc"]),
        json!(["a", "b\u{202e}c"]),
        json!(["a", "构".repeat(49)]),
    ] {
        assert_eq!(question_choices(&invalid), None);
    }
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn clarification_checks_the_seen_question_and_keeps_only_the_answer() -> Result<()> {
    let db = Database::new().await?;
    let result = async {
        let (project, build, run, _) = db.planning_fixture().await?;
        let auth = actor(project, "operator");
        let viewer = actor(project, "viewer");
        let store = db.store.for_auth(&auth);
        let mut conn = db.pool.clone();
        let prompt = json!({"question":"Which package?", "run_id":run, "choices":["ZIP", "TAR"]});
        sql::execute(
            &mut conn,
            "UPDATE builds SET status='needs_input',clarification=$2 WHERE id=$1",
            params![build, prompt],
        )
        .await?;
        sql::execute(
            &mut conn,
            "UPDATE planning_runs SET state='needs_input' WHERE id=$1",
            params![run],
        )
        .await?;
        let answer = "ZIP\nInclude symbols";
        assert!(matches!(
            store.clarify_build(build, answer, Some(run), &viewer).await,
            Err(ApiError::Forbidden)
        ));
        assert!(matches!(
            store
                .clarify_build(build, answer, Some(Uuid::new_v4()), &auth)
                .await,
            Err(ApiError::Conflict(_))
        ));
        store.clarify_build(build, answer, Some(run), &auth).await?;
        assert!(matches!(
            store.clarify_build(build, answer, Some(run), &auth).await,
            Err(ApiError::Conflict(_))
        ));
        let context: Value = sql::scalar(
            &mut conn,
            "SELECT planning_context FROM builds WHERE id=$1",
            params![build],
        )
        .await?;
        assert_eq!(
            context["clarifications"],
            json!([{"question":{"question":"Which package?"}, "answer":answer}])
        );
        let legacy = json!({"question":"Where?"});
        sql::execute(
            &mut conn,
            "UPDATE planning_runs SET state='needs_input' WHERE build_id=$1 AND state='queued'",
            params![build],
        )
        .await?;
        sql::execute(
            &mut conn,
            "UPDATE builds SET status='needs_input',clarification=$2 WHERE id=$1",
            params![build, legacy],
        )
        .await?;
        assert!(matches!(
            store.clarify_build(build, answer, Some(run), &auth).await,
            Err(ApiError::Conflict(_))
        ));
        store.clarify_build(build, "dist", None, &auth).await?;
        Ok::<_, anyhow::Error>(())
    }
    .await;
    db.close().await?;
    result
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn supplement_replaces_only_the_observed_run_and_fences_late_proposals() -> Result<()> {
    let db = Database::new().await?;
    let result = async {
        let (project, build, run, source) = db.planning_fixture().await?;
        let auth = actor(project, "operator");
        let store = db.store.for_auth(&auth);
        let mut conn = db.pool.clone();
        let earlier = json!({"question":{"question":"Which app?"},"answer":"Desktop"});
        sql::execute(&mut conn, "UPDATE builds SET planning_context=$2 WHERE id=$1",
            params![build, json!({"clarifications":[earlier],"placement_version":1})]).await?;
        let message = "保留调试符号";
        let (a, b) = tokio::join!(
            store.supplement_planning(build, run, message, &auth),
            store.supplement_planning(build, run, message, &auth)
        );
        let next = match (a, b) {
            (Ok(id), Err(ApiError::Conflict(_))) | (Err(ApiError::Conflict(_)), Ok(id)) => id,
            other => panic!("unexpected concurrent results: {other:?}"),
        };
        let intent = store.planning_intent_context(next).await?;
        let context = store.conversation_context(build).await?;
        let runs = context["runs"].as_array().unwrap();
        for (id, eligible) in [(run, false), (next, true)] {
            let item = runs.iter().find(|r| r["run_id"] == id.to_string()).unwrap();
            assert_eq!(item["preview"], eligible);
        }
        assert_eq!(intent.source_manifest_id, Some(source));
        assert_eq!(intent.context["purpose"], "initial");
        assert_eq!(intent.context["project_context"]["placement_version"], 1);
        assert_eq!(intent.context["project_context"]["clarifications"],
            json!([earlier, {"kind":"supplement","answer":message,"run_id":next}]));
        assert_eq!(intent.context["target_requirements"][0]["key"], "app");
        let intents: Vec<String> = sql::scalars(&mut conn,
            "SELECT kind FROM planning_intents WHERE run_id IN ($1,$2) ORDER BY id", params![run, next]).await?;
        assert_eq!(intents, ["create", "cancel", "create"]);
        let details: Value = sql::scalar(&mut conn,
            "SELECT details FROM audit_events WHERE resource_id=$1 AND action='planning_supplemented'",
            params![build.to_string()]).await?;
        assert_eq!(details, json!({"previous_run_id":run,"run_id":next}));
        assert!(store.planning_tool_build(run).await.is_err());
        assert_eq!(store.planning_tool_build(next).await?, build);
        for kind in ["submit_plan", "request_input"] {
            let receipt = store.commit_planning_event(PlanningEventCommit {
                event: Uuid::new_v4(), build, run, hash: "stale".into(), kind: "proposal",
                payload: &json!({"kind":kind,"generation":1,"payload":{"question":"Late question"}}),
                validation: None, artifact_measurement: None,
            }, |_| async { panic!("superseded run cannot prepare a plan") }).await?;
            assert!(receipt["error"].as_str().is_some_and(|s| s.contains("superseded")));
        }
        let status: String = sql::scalar(&mut conn, "SELECT status FROM builds WHERE id=$1", params![build]).await?;
        assert_eq!(status, "planning");
        Ok::<_, anyhow::Error>(())
    }.await;
    db.close().await?;
    result
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn supplement_requires_build_permission_draft_and_active_pinned_planning() -> Result<()> {
    let db = Database::new().await?;
    let result = async {
        let (project, build, run, source) = db.planning_fixture_with_source(false).await?;
        let viewer = actor(project, "viewer");
        let auth = actor(project, "operator");
        let store = db.store.for_auth(&auth);
        assert!(matches!(db.store.for_auth(&viewer).supplement_planning(build, run, "note", &viewer).await,
            Err(ApiError::Forbidden)));
        let mut other = auth.clone();
        other.workspace_id = Uuid::new_v4();
        assert!(matches!(db.store.for_auth(&other).supplement_planning(build, run, "note", &other).await,
            Err(ApiError::NotFound)));
        for message in ["  ", &"构".repeat(2667)] {
            assert!(matches!(store.supplement_planning(build, run, message, &auth).await, Err(ApiError::BadRequest(_))));
        }
        let mut conn = db.pool.clone();
        assert!(matches!(store.supplement_planning(build, run, "note", &auth).await, Err(ApiError::Conflict(_))));
        sql::execute(&mut conn, "UPDATE builds SET source_manifest_id=$2 WHERE id=$1", params![build,source]).await?;
        for change in [
            "status='needs_input'", "status='running'", "status='planning',cancel_requested=true",
        ] {
            sql::execute(&mut conn, &format!("UPDATE builds SET {change} WHERE id=$1"), params![build]).await?;
            assert!(matches!(store.supplement_planning(build, run, "note", &auth).await, Err(ApiError::Conflict(_))));
        }
        sql::execute(&mut conn, "UPDATE builds SET cancel_requested=false,status='replanning' WHERE id=$1", params![build]).await?;
        sql::execute(&mut conn, "UPDATE planning_runs SET purpose='revision',failed_targets=ARRAY['app'],model_config=$2 WHERE id=$1",
            params![run,json!({"model":"fixture-model"})]).await?;
        let next = store.supplement_planning(build, run, &"a".repeat(8000), &auth).await?;
        let inherited: bool = sql::scalar(&mut conn, "SELECT purpose='revision' AND failed_targets=ARRAY['app'] AND model_config->>'model'='fixture-model' FROM planning_runs WHERE id=$1", params![next]).await?;
        assert!(inherited);
        sql::execute(&mut conn, "UPDATE releases SET status='publishing' WHERE id=(SELECT release_id FROM builds WHERE id=$1)", params![build]).await?;
        assert!(matches!(store.supplement_planning(build, next, "note", &auth).await, Err(ApiError::Conflict(_))));
        assert_eq!(store.planning_tool_build(next).await?, build);
        Ok::<_, anyhow::Error>(())
    }.await;
    db.close().await?;
    result
}
