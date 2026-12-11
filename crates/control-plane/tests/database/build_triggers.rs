//! [INPUT]: 依赖隔离 PostgreSQL、项目管理员 Session、原生节点和签名事件。
//! [OUTPUT]: 验证 Webhook 限额、历史保留、幂等构建和租约围栏。
//! [POS]: 数据库级 Webhook 测试，通过正式项目 API 配置规则。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;
use artifactory_control_plane::{
    store::ReleaseBuildInput,
    webhooks::{
        types::{EndpointInput, Envelope, SettingsInput, TriggerRule, VersionStrategy},
        worker,
    },
};
use base64::{Engine, engine::general_purpose::STANDARD};
use hmac::{Hmac, Mac};
use serde_json::{Value, json};
use sha2::Sha256;
use std::collections::BTreeMap;

const WORKSPACE: Uuid = Uuid::from_u128(1);
const SECRET: &str = "webhook-db-test-secret-with-32-bytes";
const SHA_A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const SHA_B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const SHA_C: &str = "cccccccccccccccccccccccccccccccccccccccc";
const REPOSITORY: &str = "https://example.com/repo.git";

fn trigger_rule(event: &str, actions: &[&str], version: VersionStrategy) -> TriggerRule {
    TriggerRule {
        id: Uuid::new_v4(),
        name: "database regression".into(),
        enabled: true,
        event: event.into(),
        actions: actions.iter().map(|action| (*action).into()).collect(),
        conditions: Default::default(),
        version,
        build: ReleaseBuildInput {
            reference: "main".into(),
            goal: "Build test artifacts".into(),
            target_requirements: json!([{"kind":"native","key":"app","os":"linux","arch":"amd64"}]),
            targets: vec!["app".into()],
            parameters: json!({}),
        },
    }
}

fn event_version() -> VersionStrategy {
    VersionStrategy {
        mode: "event".into(),
        value: "tag".into(),
        prefix: Some("v".into()),
    }
}

fn fixed_version() -> VersionStrategy {
    VersionStrategy {
        mode: "fixed".into(),
        value: "1.2.3".into(),
        prefix: None,
    }
}

fn settings(revision: i64, rule: TriggerRule, secret: Option<&str>) -> SettingsInput {
    SettingsInput {
        revision,
        endpoint: EndpointInput {
            provider: "github".into(),
            repository_url: REPOSITORY.into(),
            repository_id: Some("7".into()),
            enabled: true,
            secret: secret.map(str::to_owned),
        },
        rules: vec![rule],
    }
}

async fn account(db: &Database, project: Uuid) -> (Uuid, String) {
    let user = Uuid::new_v4();
    let session = Uuid::new_v4().to_string();
    sql::execute(
        &mut db.pool.clone(),
        "INSERT INTO users(id,username,password_hash,role) VALUES($1,$2,'unused','operator')",
        params![user, format!("webhook-{}", user.simple())],
    )
    .await
    .unwrap();
    sql::execute(
        &mut db.pool.clone(),
        "UPDATE project_members SET role='admin' WHERE workspace_id=$1 AND project_id=$2 AND user_id=$3",
        params![WORKSPACE, project, user],
    )
    .await
    .unwrap();
    sql::execute(
        &mut db.pool.clone(),
        "INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 hour')",
        params![crypto::hash(&session), user],
    )
    .await
    .unwrap();
    (user, format!("artifactory_session={session}"))
}

async fn api_call(
    db: &Database,
    cookie: &str,
    method: &str,
    path: &str,
    body: Value,
) -> (StatusCode, Value) {
    let response = api::router(db.state.clone())
        .oneshot(
            Request::builder()
                .method(method)
                .uri(format!("/api/v1{path}"))
                .header("cookie", cookie)
                .header("x-artifactory-csrf", "1")
                .header("X-Artifactory-Workspace", WORKSPACE.to_string())
                .header("content-type", "application/json")
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    let bytes = axum::body::to_bytes(response.into_body(), 1024 * 1024)
        .await
        .unwrap();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

async fn save_settings(
    db: &Database,
    project: Uuid,
    cookie: &str,
    input: SettingsInput,
) -> (StatusCode, Value) {
    api_call(
        db,
        cookie,
        "PUT",
        &format!("/projects/{project}/build-triggers"),
        serde_json::to_value(input).unwrap(),
    )
    .await
}

async fn configure(db: &Database, project: Uuid, cookie: &str, rule: TriggerRule) -> Uuid {
    let (status, response) =
        save_settings(db, project, cookie, settings(0, rule, Some(SECRET))).await;
    assert_eq!(status, StatusCode::OK, "{response}");
    Uuid::parse_str(response["endpoint"]["id"].as_str().unwrap()).unwrap()
}

fn release_body() -> Value {
    json!({
        "action":"published",
        "repository":{"id":7,"clone_url":REPOSITORY},
        "release":{"id":301,"tag_name":"v1.2.3","draft":false,"prerelease":false,"target_commitish":"main"}
    })
}

fn push_body(before: &str, after: &str) -> Value {
    json!({
        "repository":{"id":7,"clone_url":REPOSITORY},
        "ref":"refs/heads/main","before":before,"after":after,
        "created":false,"deleted":false,"forced":false,
        "commits":[{"added":[],"modified":["src/lib.rs"],"removed":[]}],"size":1
    })
}

fn pull_request_body() -> Value {
    json!({
        "repository":{"id":7,"clone_url":REPOSITORY},"action":"opened","number":17,
        "pull_request":{"id":917,"merged":false,"draft":false,"updated_at":"2026-12-10T10:00:00Z",
            "head":{"sha":SHA_B,"ref":"feature","repo":null},
            "base":{"sha":SHA_A,"ref":"main","repo":{"clone_url":REPOSITORY}},"labels":[]}
    })
}

fn signed_envelope(endpoint: Uuid, body: &Value, delivery: &str, kind: &str) -> Envelope {
    let bytes = serde_json::to_vec(body).unwrap();
    let mut mac = Hmac::<Sha256>::new_from_slice(SECRET.as_bytes()).unwrap();
    mac.update(&bytes);
    let signature = format!("sha256={}", hex::encode(mac.finalize().into_bytes()));
    Envelope {
        version: 1,
        endpoint_id: endpoint,
        headers: BTreeMap::from([
            ("x-github-delivery".into(), delivery.into()),
            ("x-github-event".into(), kind.into()),
            ("x-hub-signature-256".into(), signature),
        ]),
        body_base64: STANDARD.encode(bytes),
    }
}

async fn receive(db: &Database, envelope: &Envelope) -> Value {
    db.state
        .store
        .receive_webhook(envelope, &db.state.settings.master_key)
        .await
        .unwrap()
}

async fn counts(db: &Database, project: Uuid, version: &str) -> (i64, i64, i64) {
    let releases = sql::scalar(
        &mut db.pool.clone(),
        "SELECT count(*) FROM releases WHERE project_id=$1 AND version=$2",
        params![project, version],
    )
    .await
    .unwrap();
    let builds = sql::scalar(
        &mut db.pool.clone(),
        "SELECT count(*) FROM builds b JOIN releases r ON r.id=b.release_id WHERE b.project_id=$1 AND r.version=$2",
        params![project, version],
    )
    .await
    .unwrap();
    let source_tasks = sql::scalar(
        &mut db.pool.clone(),
        "SELECT count(*) FROM source_tasks t JOIN builds b ON b.id=t.build_id JOIN releases r ON r.id=b.release_id WHERE b.project_id=$1 AND r.version=$2",
        params![project, version],
    )
    .await
    .unwrap();
    (releases, builds, source_tasks)
}

async fn enable_native_builds(db: &Database, project: Uuid) {
    db.node().await;
    let _ = db.release_build_path(project).await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn webhook_signed_release_creates_version_build_and_source_task_idempotently() {
    let db = Database::with_workspace().await;
    let (project, _, _) = db.fixture().await;
    enable_native_builds(&db, project).await;
    let (_, cookie) = account(&db, project).await;
    let endpoint = configure(
        &db,
        project,
        &cookie,
        trigger_rule("release", &["published"], event_version()),
    )
    .await;
    let envelope = signed_envelope(endpoint, &release_body(), "delivery-release-1", "release");

    let (first, concurrent) = tokio::join!(receive(&db, &envelope), receive(&db, &envelope));
    assert_eq!(first["id"], concurrent["id"]);
    assert!(worker::tick(&db.state).await.unwrap());
    assert_eq!(counts(&db, project, "1.2.3").await, (1, 1, 1));

    let replay = receive(&db, &envelope).await;
    assert_eq!(first["id"], replay["id"]);
    let new_delivery = signed_envelope(endpoint, &release_body(), "delivery-release-2", "release");
    receive(&db, &new_delivery).await;
    assert!(worker::tick(&db.state).await.unwrap());
    assert_eq!(counts(&db, project, "1.2.3").await, (1, 1, 1));
    let successful_runs: i64 = sql::scalar(
        &mut db.pool.clone(),
        "SELECT count(*) FROM build_trigger_runs WHERE project_id=$1 AND status='succeeded'",
        params![project],
    )
    .await
    .unwrap();
    assert_eq!(successful_runs, 1);
    db.close().await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn webhook_expired_delivery_keeps_successful_business_dedupe() {
    let db = Database::with_workspace().await;
    let (project, _, _) = db.fixture().await;
    enable_native_builds(&db, project).await;
    let (_, cookie) = account(&db, project).await;
    let endpoint = configure(
        &db,
        project,
        &cookie,
        trigger_rule("release", &["published"], event_version()),
    )
    .await;
    let body = release_body();
    receive(
        &db,
        &signed_envelope(endpoint, &body, "delivery-before-retention", "release"),
    )
    .await;
    assert!(worker::tick(&db.state).await.unwrap());

    sql::execute(
        &mut db.pool.clone(),
        "UPDATE webhook_deliveries SET received_at=now()-interval '31 days',completed_at=now()-interval '31 days' WHERE endpoint_id=$1",
        params![endpoint],
    )
    .await
    .unwrap();
    db.state.store.prune_webhook_history().await.unwrap();
    let retained_run: bool = sql::scalar(
        &mut db.pool.clone(),
        "SELECT EXISTS(SELECT 1 FROM build_trigger_runs WHERE project_id=$1 AND status='succeeded' AND delivery_id IS NULL)",
        params![project],
    )
    .await
    .unwrap();
    assert!(retained_run);

    receive(
        &db,
        &signed_envelope(endpoint, &body, "delivery-after-retention", "release"),
    )
    .await;
    assert!(worker::tick(&db.state).await.unwrap());
    assert_eq!(counts(&db, project, "1.2.3").await, (1, 1, 1));
    db.close().await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn webhook_release_uses_an_existing_draft_version() {
    let db = Database::with_workspace().await;
    let (project, _, _) = db.fixture().await;
    enable_native_builds(&db, project).await;
    let (_, cookie) = account(&db, project).await;
    let existing = Uuid::new_v4();
    sql::execute(
        &mut db.pool.clone(),
        "INSERT INTO releases(id,workspace_id,project_id,version,notes) VALUES($1,$2,$3,'1.2.3','existing draft')",
        params![existing,WORKSPACE,project],
    )
    .await
    .unwrap();
    let endpoint = configure(
        &db,
        project,
        &cookie,
        trigger_rule("release", &["published"], event_version()),
    )
    .await;
    receive(
        &db,
        &signed_envelope(
            endpoint,
            &release_body(),
            "delivery-release-existing",
            "release",
        ),
    )
    .await;
    assert!(worker::tick(&db.state).await.unwrap());
    let release: Uuid = sql::scalar(
        &mut db.pool.clone(),
        "SELECT id FROM releases WHERE project_id=$1 AND version='1.2.3'",
        params![project],
    )
    .await
    .unwrap();
    assert_eq!(release, existing);
    assert_eq!(counts(&db, project, "1.2.3").await, (1, 1, 1));
    db.close().await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn webhook_busy_release_defers_until_the_delivery_is_reclaimed() {
    let db = Database::with_workspace().await;
    let (project, _, _) = db.fixture().await;
    enable_native_builds(&db, project).await;
    let (_, cookie) = account(&db, project).await;
    let release = Uuid::new_v4();
    sql::execute(
        &mut db.pool.clone(),
        "INSERT INTO releases(id,workspace_id,project_id,version) VALUES($1,$2,$3,'1.2.3')",
        params![release, WORKSPACE, project],
    )
    .await
    .unwrap();
    let endpoint = configure(
        &db,
        project,
        &cookie,
        trigger_rule("release", &["published"], event_version()),
    )
    .await;
    receive(
        &db,
        &signed_envelope(
            endpoint,
            &release_body(),
            "delivery-busy-release",
            "release",
        ),
    )
    .await;

    let mut connection = db.pool.clone();
    let mut publication = connection.transaction().await.unwrap();
    sql::execute(
        &mut publication,
        "SELECT id FROM releases WHERE id=$1 FOR UPDATE",
        params![release],
    )
    .await
    .unwrap();
    let result = tokio::time::timeout(std::time::Duration::from_secs(5), worker::tick(&db.state))
        .await
        .expect("webhook must not wait for a release lock");
    assert!(matches!(
        result,
        Err(artifactory_control_plane::error::ApiError::Internal(_))
    ));
    sql::execute(
        &mut publication,
        "SELECT require_active_project($1)",
        params![project],
    )
    .await
    .unwrap();
    publication.commit().await.unwrap();
    assert_eq!(counts(&db, project, "1.2.3").await, (1, 0, 0));

    sql::execute(
        &mut db.pool.clone(),
        "UPDATE webhook_deliveries SET lease_expires_at=now()-interval '1 second' WHERE endpoint_id=$1",
        params![endpoint],
    )
    .await
    .unwrap();
    assert!(worker::tick(&db.state).await.unwrap());
    assert_eq!(counts(&db, project, "1.2.3").await, (1, 1, 1));
    db.close().await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn webhook_distinct_push_commits_create_distinct_builds_for_one_version() {
    let db = Database::with_workspace().await;
    let (project, _, _) = db.fixture().await;
    enable_native_builds(&db, project).await;
    let (_, cookie) = account(&db, project).await;
    let endpoint = configure(
        &db,
        project,
        &cookie,
        trigger_rule("push", &["updated"], fixed_version()),
    )
    .await;
    for (index, (before, after)) in [(SHA_A, SHA_B), (SHA_B, SHA_C)].into_iter().enumerate() {
        let envelope = signed_envelope(
            endpoint,
            &push_body(before, after),
            &format!("delivery-push-{index}"),
            "push",
        );
        receive(&db, &envelope).await;
        assert!(worker::tick(&db.state).await.unwrap());
    }
    assert_eq!(counts(&db, project, "1.2.3").await, (1, 2, 2));
    let refs: Vec<String> = sql::scalars(
        &mut db.pool.clone(),
        "SELECT b.requested_ref FROM builds b JOIN releases r ON r.id=b.release_id WHERE b.project_id=$1 AND r.version='1.2.3' ORDER BY b.requested_ref",
        params![project],
    )
    .await
    .unwrap();
    assert_eq!(refs, vec![SHA_B.to_owned(), SHA_C.to_owned()]);
    db.close().await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn webhook_missing_model_rolls_back_the_new_version_and_build() {
    let db = Database::with_workspace().await;
    let (project, _, _) = db.fixture().await;
    db.node().await;
    let (_, cookie) = account(&db, project).await;
    let endpoint = configure(
        &db,
        project,
        &cookie,
        trigger_rule("release", &["published"], event_version()),
    )
    .await;
    receive(
        &db,
        &signed_envelope(endpoint, &release_body(), "delivery-no-model", "release"),
    )
    .await;
    assert!(worker::tick(&db.state).await.unwrap());
    assert_eq!(counts(&db, project, "1.2.3").await, (0, 0, 0));
    let result: Value = sql::scalar(
        &mut db.pool.clone(),
        "SELECT results->0 FROM webhook_deliveries WHERE endpoint_id=$1",
        params![endpoint],
    )
    .await
    .unwrap();
    assert_eq!(result["status"], "failed");
    assert!(result["reason"].as_str().unwrap().contains("model profile"));
    db.close().await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn webhook_published_version_rejects_a_new_build() {
    let db = Database::with_workspace().await;
    let (project, _, _) = db.fixture().await;
    enable_native_builds(&db, project).await;
    let (_, cookie) = account(&db, project).await;
    sql::execute(
        &mut db.pool.clone(),
        "INSERT INTO releases(id,workspace_id,project_id,version,status,published_at) VALUES($1,$2,$3,'1.2.3','published',now())",
        params![Uuid::new_v4(),WORKSPACE,project],
    )
    .await
    .unwrap();
    let endpoint = configure(
        &db,
        project,
        &cookie,
        trigger_rule("release", &["published"], event_version()),
    )
    .await;
    receive(
        &db,
        &signed_envelope(endpoint, &release_body(), "delivery-sealed", "release"),
    )
    .await;
    assert!(worker::tick(&db.state).await.unwrap());
    assert_eq!(counts(&db, project, "1.2.3").await, (1, 0, 0));
    let result: Value = sql::scalar(
        &mut db.pool.clone(),
        "SELECT results->0 FROM webhook_deliveries WHERE endpoint_id=$1",
        params![endpoint],
    )
    .await
    .unwrap();
    assert_eq!(result["status"], "failed");
    assert!(
        result["reason"]
            .as_str()
            .unwrap()
            .contains("release is sealed")
    );
    db.close().await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn webhook_configuration_conflict_and_admin_revocation_stop_consumption() {
    let db = Database::with_workspace().await;
    let (project, _, _) = db.fixture().await;
    let (actor, cookie) = account(&db, project).await;
    let rule = trigger_rule("release", &["published"], event_version());
    let (status, first) = save_settings(
        &db,
        project,
        &cookie,
        settings(0, rule.clone(), Some(SECRET)),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{first}");
    let (status, conflict) =
        save_settings(&db, project, &cookie, settings(0, rule, Some(SECRET))).await;
    assert_eq!(status, StatusCode::CONFLICT, "{conflict}");
    let endpoint = Uuid::parse_str(first["endpoint"]["id"].as_str().unwrap()).unwrap();
    receive(
        &db,
        &signed_envelope(
            endpoint,
            &release_body(),
            "delivery-revoked-admin",
            "release",
        ),
    )
    .await;
    sql::execute(
        &mut db.pool.clone(),
        "DELETE FROM project_members WHERE workspace_id=$1 AND project_id=$2 AND user_id=$3",
        params![WORKSPACE, project, actor],
    )
    .await
    .unwrap();
    assert!(worker::tick(&db.state).await.unwrap());
    let result: Value = sql::scalar(
        &mut db.pool.clone(),
        "SELECT results->0 FROM webhook_deliveries WHERE endpoint_id=$1",
        params![endpoint],
    )
    .await
    .unwrap();
    assert_eq!(result["reason"], "authorization_revoked");
    assert_eq!(counts(&db, project, "1.2.3").await, (0, 0, 0));
    db.close().await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn webhook_old_lease_generation_cannot_complete_after_reclaim() {
    let db = Database::with_workspace().await;
    let (project, _, _) = db.fixture().await;
    let (_, cookie) = account(&db, project).await;
    let endpoint = configure(
        &db,
        project,
        &cookie,
        trigger_rule("release", &["published"], event_version()),
    )
    .await;
    receive(
        &db,
        &signed_envelope(endpoint, &release_body(), "delivery-lease-fence", "release"),
    )
    .await;
    let original = db.state.store.claim_webhook().await.unwrap().unwrap();
    let old_generation = original["generation"].as_i64().unwrap();
    let delivery = Uuid::parse_str(original["id"].as_str().unwrap()).unwrap();
    sql::execute(
        &mut db.pool.clone(),
        "UPDATE webhook_deliveries SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
        params![delivery],
    )
    .await
    .unwrap();
    let reclaimed = db.state.store.claim_webhook().await.unwrap().unwrap();
    let new_generation = reclaimed["generation"].as_i64().unwrap();
    assert!(new_generation > old_generation);
    db.state
        .store
        .complete_webhook(delivery, old_generation, json!([{"status":"stale"}]), None)
        .await
        .unwrap();
    let still_processing: bool = sql::scalar(
        &mut db.pool.clone(),
        "SELECT status='processing' AND generation=$2 AND results='[]'::jsonb FROM webhook_deliveries WHERE id=$1",
        params![delivery,new_generation],
    )
    .await
    .unwrap();
    assert!(still_processing);
    db.state
        .store
        .complete_webhook(
            delivery,
            new_generation,
            json!([{"status":"current"}]),
            None,
        )
        .await
        .unwrap();
    let completed: bool = sql::scalar(
        &mut db.pool.clone(),
        "SELECT status='completed' AND results->0->>'status'='current' FROM webhook_deliveries WHERE id=$1",
        params![delivery],
    )
    .await
    .unwrap();
    assert!(completed);
    db.close().await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn webhook_pr_without_source_repository_fails_closed() {
    let db = Database::with_workspace().await;
    let (project, _, _) = db.fixture().await;
    enable_native_builds(&db, project).await;
    let (_, cookie) = account(&db, project).await;
    let endpoint = configure(
        &db,
        project,
        &cookie,
        trigger_rule("pr", &["opened"], fixed_version()),
    )
    .await;
    receive(
        &db,
        &signed_envelope(
            endpoint,
            &pull_request_body(),
            "delivery-missing-pr-source",
            "pull_request",
        ),
    )
    .await;
    assert!(worker::tick(&db.state).await.unwrap());
    assert_eq!(counts(&db, project, "1.2.3").await, (0, 0, 0));
    let result: Value = sql::scalar(
        &mut db.pool.clone(),
        "SELECT results->0 FROM webhook_deliveries WHERE endpoint_id=$1",
        params![endpoint],
    )
    .await
    .unwrap();
    assert_eq!(result["reason"], "source_unavailable");

    let mut downgrade = pull_request_body();
    downgrade["pull_request"]["head"]["repo"] = json!({"clone_url":"http://example.com/repo.git"});
    receive(
        &db,
        &signed_envelope(
            endpoint,
            &downgrade,
            "delivery-http-pr-source",
            "pull_request",
        ),
    )
    .await;
    assert!(worker::tick(&db.state).await.unwrap());
    assert_eq!(counts(&db, project, "1.2.3").await, (0, 0, 0));
    let result: Value = sql::scalar(
        &mut db.pool.clone(),
        "SELECT results->0 FROM webhook_deliveries WHERE delivery_key=$1",
        params![crypto::hash(
            "github:x-github-delivery:delivery-http-pr-source"
        )],
    )
    .await
    .unwrap();
    assert_eq!(result["reason"], "source_binding_missing");
    db.close().await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn webhook_pending_payload_budget_returns_retryable_limit() {
    let db = Database::with_workspace().await;
    let (project, _, _) = db.fixture().await;
    let (_, cookie) = account(&db, project).await;
    let endpoint = configure(
        &db,
        project,
        &cookie,
        trigger_rule("release", &["published"], event_version()),
    )
    .await;
    sql::execute(
        &mut db.pool.clone(),
        "INSERT INTO webhook_deliveries(id,endpoint_id,project_id,workspace_id,provider,delivery_key,payload_digest,payload_ciphertext,payload_bytes,retained_bytes,config_revision,binding_generation,authorization_generation,config_snapshot) SELECT gen_random_uuid(),endpoint_id,$2,$3,'github','pending-'||sequence,repeat('a',64),'',524288,0,revision,binding_generation,authorization_generation,'{}'::jsonb FROM project_build_triggers CROSS JOIN generate_series(1,128) sequence WHERE endpoint_id=$1",
        params![endpoint,project,WORKSPACE],
    )
    .await
    .unwrap();
    let envelope = signed_envelope(endpoint, &release_body(), "delivery-over-budget", "release");
    let error = db
        .state
        .store
        .receive_webhook(&envelope, &db.state.settings.master_key)
        .await
        .unwrap_err();
    assert!(matches!(
        error,
        artifactory_control_plane::error::ApiError::TooManyRequests(5)
    ));
    db.close().await;
}
