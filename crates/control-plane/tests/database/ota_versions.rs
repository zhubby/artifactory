//! [INPUT]: 依赖隔离 PostgreSQL、真实调度入口和工作空间 HTTP 会话。
//! [OUTPUT]: 验证部署独立选择 Emissary 目标、版本兼容和历史重试围栏。
//! [POS]: OTA 产品版本合同的数据库与接口回归。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;
use serde_json::{Value, json};

const WORKSPACE: Uuid = Uuid::from_u128(1);

async fn release(db: &Database, version: &str) -> Uuid {
    let id = Uuid::new_v4();
    let manifest = json!({"version":version,"assets":[{"os":"linux","arch":"amd64","name":"artifactory-emissary-linux-amd64"}]}).to_string();
    sql::execute(&mut db.pool.clone(), "INSERT INTO emissary_releases(workspace_id,id,version,manifest,signature,manifest_hash) VALUES($1,$2,$3,$4,'test',$5)", params![WORKSPACE,id,version,manifest,id.to_string()]).await.unwrap();
    id
}

async fn enabled_node(db: &Database, version: &str) -> (Uuid, Uuid) {
    let node = db.node().await;
    sql::execute(&mut db.pool.clone(), "UPDATE nodes SET capabilities=capabilities || '[\"emissary-ota-v1\"]'::jsonb,emissary_current_version=$2 WHERE id=$1", params![node,version]).await.unwrap();
    let session = db.state.connections.read().await[&node].session;
    (node, session)
}

async fn counters(db: &Database) -> (i64, i64) {
    sql::tuple(&mut db.pool.clone(), "SELECT (SELECT count(*) FROM emissary_updates),(SELECT count(*) FROM nodes WHERE ota_draining)", params![]).await.unwrap()
}

pub(super) async fn admin(db: &Database) -> String {
    let id = Uuid::new_v4();
    let token = Uuid::new_v4().to_string();
    sql::execute(&mut db.pool.clone(), "INSERT INTO users(id,username,password_hash,role) VALUES($1,'version-admin','unused','admin')", params![id]).await.unwrap();
    sql::execute(
        &mut db.pool.clone(),
        "INSERT INTO sessions VALUES($1,$2,now()+interval '1 hour')",
        params![crypto::hash(&token), id],
    )
    .await
    .unwrap();
    format!("artifactory_session={token}")
}

pub(super) async fn request(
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
                .header("x-artifactory-workspace", WORKSPACE.to_string())
                .header("x-artifactory-csrf", "1")
                .header("content-type", "application/json")
                .header("origin", "http://localhost:3000")
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    let bytes = axum::body::to_bytes(response.into_body(), 1024 * 1024)
        .await
        .unwrap();
    (status, serde_json::from_slice(&bytes).unwrap())
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn ota_versions_require_manual_request_and_ignore_old_pins() {
    let db = Database::with_workspace().await;
    let old = release(&db, "0.1.0").await;
    let target = release(
        &db,
        artifactory_control_plane::settings::DEFAULT_EMISSARY_TARGET_VERSION,
    )
    .await;
    let (node, session) = enabled_node(&db, "0.1.0").await;
    let pins:(Option<Uuid>,Option<Uuid>)=sql::tuple(&mut db.pool.clone(),"SELECT n.emissary_target_release,p.emissary_target_release FROM nodes n JOIN node_pools p ON p.id=n.pool_id WHERE n.id=$1",params![node]).await.unwrap();
    assert_eq!(pins, (None, None));
    scheduler::tick(&db.state).await.unwrap();
    assert_eq!(
        counters(&db).await,
        (0, 0),
        "full scheduler must not authorize an update"
    );
    let cookie = admin(&db).await;
    let (status, _) = request(
        &db,
        &cookie,
        "POST",
        &format!("/nodes/{node}/emissary-update"),
        json!({"product_version":artifactory_control_plane::settings::DEFAULT_EMISSARY_TARGET_VERSION,"release_id":target}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    scheduler::tick(&db.state).await.unwrap();
    let phase: String = sql::scalar(
        &mut db.pool.clone(),
        "SELECT status FROM emissary_updates WHERE node_id=$1",
        params![node],
    )
    .await
    .unwrap();
    assert_eq!(phase, "offered");
    assert!(
        artifactory_control_plane::ota::next(&db.state, node, session)
            .await
            .unwrap()
            .is_none(),
        "recent command is not immediately replayed"
    );
    let selected: Uuid = sql::scalar(
        &mut db.pool.clone(),
        "SELECT release_id FROM emissary_updates WHERE node_id=$1",
        params![node],
    )
    .await
    .unwrap();
    assert_eq!(selected, target);
    sql::execute(
        &mut db.pool.clone(),
        "UPDATE emissary_updates SET status='succeeded',finished_at=now()",
        params![],
    )
    .await
    .unwrap();
    sql::execute(
        &mut db.pool.clone(),
        "UPDATE nodes SET ota_draining=false",
        params![],
    )
    .await
    .unwrap();
    let (other, other_session) = enabled_node(&db, "0.0.1").await;
    sql::execute(
        &mut db.pool.clone(),
        "UPDATE nodes SET emissary_target_release=$1 WHERE id=$2",
        params![old, other],
    )
    .await
    .unwrap();
    sql::execute(
        &mut db.pool.clone(),
        "UPDATE node_pools SET emissary_target_release=$1",
        params![old],
    )
    .await
    .unwrap();
    let (status, _) = request(
        &db,
        &cookie,
        "POST",
        &format!("/nodes/{other}/emissary-update"),
        json!({"product_version":artifactory_control_plane::settings::DEFAULT_EMISSARY_TARGET_VERSION,"release_id":target}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        artifactory_control_plane::ota::next(&db.state, other, other_session)
            .await
            .unwrap()
            .is_some()
    );
    let selected: Uuid = sql::scalar(
        &mut db.pool.clone(),
        "SELECT release_id FROM emissary_updates WHERE node_id=$1",
        params![other],
    )
    .await
    .unwrap();
    assert_eq!(
        selected, target,
        "historical pins cannot select an independent version"
    );
    db.close().await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn ota_versions_same_product_metadata_and_missing_or_ambiguous_assets_do_not_drain() {
    let db = Database::with_workspace().await;
    let (node, session) = enabled_node(&db, "0.1.0").await;
    release(&db, "0.3.0").await;
    assert!(
        artifactory_control_plane::ota::next(&db.state, node, session)
            .await
            .unwrap()
            .is_none()
    );
    assert_eq!(counters(&db).await, (0, 0));
    let target = release(
        &db,
        artifactory_control_plane::settings::DEFAULT_EMISSARY_TARGET_VERSION,
    )
    .await;
    for version in [
        artifactory_control_plane::settings::DEFAULT_EMISSARY_TARGET_VERSION.to_owned(),
        format!(
            "v{}",
            artifactory_control_plane::settings::DEFAULT_EMISSARY_TARGET_VERSION
        ),
        format!(
            "emissary-v{}",
            artifactory_control_plane::settings::DEFAULT_EMISSARY_TARGET_VERSION
        ),
        format!(
            "{}+terminal.abc",
            artifactory_control_plane::settings::DEFAULT_EMISSARY_TARGET_VERSION
        ),
    ] {
        sql::execute(
            &mut db.pool.clone(),
            "UPDATE nodes SET emissary_current_version=$1 WHERE id=$2",
            params![version, node],
        )
        .await
        .unwrap();
        assert!(
            artifactory_control_plane::ota::next(&db.state, node, session)
                .await
                .unwrap()
                .is_none()
        );
    }
    assert_eq!(counters(&db).await, (0, 0));
    sql::execute(
        &mut db.pool.clone(),
        "UPDATE nodes SET emissary_current_version='0.1.0' WHERE id=$1",
        params![node],
    )
    .await
    .unwrap();
    let alias = release(
        &db,
        &format!(
            "v{}",
            artifactory_control_plane::settings::DEFAULT_EMISSARY_TARGET_VERSION
        ),
    )
    .await;
    assert!(
        artifactory_control_plane::ota::next(&db.state, node, session)
            .await
            .unwrap()
            .is_none()
    );
    assert_eq!(counters(&db).await, (0, 0));
    sql::execute(
        &mut db.pool.clone(),
        "DELETE FROM emissary_releases WHERE id=$1",
        params![target],
    )
    .await
    .unwrap();
    let cookie = admin(&db).await;
    assert_eq!(
        request(
            &db,
            &cookie,
            "POST",
            &format!("/nodes/{node}/emissary-update"),
            json!({"product_version":artifactory_control_plane::settings::DEFAULT_EMISSARY_TARGET_VERSION,"release_id":alias})
        )
        .await
        .0,
        StatusCode::OK
    );
    assert!(
        artifactory_control_plane::ota::next(&db.state, node, session)
            .await
            .unwrap()
            .is_some(),
        "one legacy same-version release is supported after manual request"
    );
    db.close().await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn ota_versions_keep_inflight_manifest_frozen_after_product_version_changes() {
    let db = Database::with_workspace().await;
    let old = release(&db, "0.1.0").await;
    let (node, session) = enabled_node(&db, "0.0.1").await;
    let update = Uuid::new_v4();
    sql::execute(&mut db.pool.clone(),"INSERT INTO emissary_updates(id,node_id,pool_id,release_id,status) VALUES($1,$2,$3,$4,'downloading')",params![update,node,WORKSPACE,old]).await.unwrap();
    release(
        &db,
        artifactory_control_plane::settings::DEFAULT_EMISSARY_TARGET_VERSION,
    )
    .await;
    let offer = artifactory_control_plane::ota::next(&db.state, node, session)
        .await
        .unwrap()
        .unwrap();
    let payload: Value = serde_json::from_str(&offer.payload_json).unwrap();
    let manifest: Value = serde_json::from_str(payload["manifest"].as_str().unwrap()).unwrap();
    assert_eq!(manifest["version"], "0.1.0");
    assert_eq!(payload["id"], update.to_string());
    db.close().await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn ota_versions_health_matches_frozen_manifest_for_canonical_and_legacy_assets() {
    let db = Database::with_workspace().await;
    let canonical = artifactory_control_plane::settings::DEFAULT_EMISSARY_TARGET_VERSION;
    for manifest_version in [canonical.to_owned(), format!("emissary-v{canonical}")] {
        let release = release(&db, &format!("test-{manifest_version}")).await;
        sql::execute(&mut db.pool.clone(),"UPDATE emissary_releases SET manifest=jsonb_set(manifest::jsonb,'{version}',to_jsonb($2::text))::text WHERE id=$1",params![release,&manifest_version]).await.unwrap();
        let (node, session) = enabled_node(&db, "0.1.0").await;
        let update = Uuid::new_v4();
        sql::execute(&mut db.pool.clone(),"INSERT INTO emissary_updates(id,node_id,pool_id,release_id,status,previous_version) VALUES($1,$2,$3,$4,'activating','0.1.0')",params![update,node,WORKSPACE,release]).await.unwrap();
        let wrong = json!({"diagnostics":{"emissary_version":"0.3.0"},"ota":{"update_id":update,"phase":"succeeded","launcher_version":"0.1.0"}});
        assert!(
            !artifactory_control_plane::ota::report(&db.state, node, session, &wrong)
                .await
                .unwrap()
        );
        let payload = json!({"diagnostics":{"emissary_version":manifest_version},"ota":{"update_id":update,"phase":"succeeded","launcher_version":"0.1.0"}});
        assert!(
            artifactory_control_plane::ota::report(&db.state, node, session, &payload)
                .await
                .unwrap()
        );
        let done:bool=sql::scalar(&mut db.pool.clone(),"SELECT finished_at IS NOT NULL AND status='succeeded' FROM emissary_updates WHERE id=$1",params![update]).await.unwrap();
        assert!(done);
    }
    db.close().await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn ota_versions_http_status_targets_and_stale_retry_use_one_product_release() {
    let mut db = Database::with_workspace().await;
    let target_version = "10.9.8";
    Arc::make_mut(&mut db.state.settings).emissary_target_version = target_version.into();
    let cookie = admin(&db).await;
    let (node, _) = enabled_node(&db, "0.1.0").await;
    let old = release(&db, artifactory_control_plane::VERSION).await;
    let (status, version) = request(&db, &cookie, "GET", "/emissary-version", json!({})).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(version["product_version"], target_version);
    assert_eq!(version["release_status"], "missing");
    assert!(version["release_id"].is_null());
    let target = release(&db, target_version).await;
    let (_, version) = request(&db, &cookie, "GET", "/emissary-version", json!({})).await;
    assert_eq!(version["release_status"], "ready");
    assert_eq!(version["release_id"], target.to_string());
    for path in [
        format!("/nodes/{node}/emissary-update"),
        format!("/pools/{WORKSPACE}/emissary-update"),
    ] {
        assert_eq!(
            request(&db, &cookie, "PATCH", &path, json!({"release_id":old}))
                .await
                .0,
            StatusCode::CONFLICT
        );
        assert_eq!(
            request(&db, &cookie, "PATCH", &path, json!({"release_id":target}))
                .await
                .0,
            StatusCode::OK
        );
        assert_eq!(
            request(&db, &cookie, "PATCH", &path, json!({"release_id":null}))
                .await
                .0,
            StatusCode::OK
        );
    }
    let prior = Uuid::new_v4();
    sql::execute(&mut db.pool.clone(),"INSERT INTO emissary_updates(id,node_id,pool_id,release_id,status,finished_at) VALUES($1,$2,$3,$4,'failed',now())",params![prior,node,WORKSPACE,old]).await.unwrap();
    assert_eq!(
        request(
            &db,
            &cookie,
            "POST",
            &format!("/emissary-updates/{prior}/retry"),
            json!({})
        )
        .await
        .0,
        StatusCode::CONFLICT
    );
    assert_eq!(counters(&db).await, (1, 0));
    let current_prior = Uuid::new_v4();
    sql::execute(&mut db.pool.clone(),"INSERT INTO emissary_updates(id,node_id,pool_id,release_id,status,finished_at) VALUES($1,$2,$3,$4,'failed',now())",params![current_prior,node,WORKSPACE,target]).await.unwrap();
    for current in [
        target_version,
        "10.9.8+terminal.abc",
        "emissary-v10.10.0+build.1",
    ] {
        sql::execute(
            &mut db.pool.clone(),
            "UPDATE nodes SET emissary_current_version=$1 WHERE id=$2",
            params![current, node],
        )
        .await
        .unwrap();
        assert_eq!(
            request(
                &db,
                &cookie,
                "POST",
                &format!("/nodes/{node}/emissary-update"),
                json!({"product_version":target_version,"release_id":target}),
            )
            .await
            .0,
            StatusCode::CONFLICT
        );
        assert_eq!(
            request(
                &db,
                &cookie,
                "POST",
                &format!("/emissary-updates/{current_prior}/retry"),
                json!({})
            )
            .await
            .0,
            StatusCode::CONFLICT
        );
    }
    assert_eq!(
        counters(&db).await,
        (2, 0),
        "a node at or above target cannot drain or create an extra update"
    );
    release(&db, &format!("v{}", target_version)).await;
    let (_, version) = request(&db, &cookie, "GET", "/emissary-version", json!({})).await;
    assert_eq!(version["release_status"], "ambiguous");
    assert!(version["release_id"].is_null());
    assert_eq!(
        request(
            &db,
            &cookie,
            "PATCH",
            &format!("/nodes/{node}/emissary-update"),
            json!({"release_id":target})
        )
        .await
        .0,
        StatusCode::CONFLICT
    );
    db.close().await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn ota_uses_node_lock_and_pool_limit_and_never_changes_admin_drain() {
    let database = Database::with_workspace().await;
    let (_, _, _job) = database.fixture().await;
    let first = database.node().await;
    let second = database.node().await;
    let release = Uuid::new_v4();
    sql::execute(&mut database.pool.clone(), "INSERT INTO emissary_releases(workspace_id,id,version,manifest,signature,manifest_hash) VALUES('00000000-0000-0000-0000-000000000001',$1,$3,$2,'test','hash')", params![release, serde_json::json!({"assets":[{"os":"linux","arch":"amd64","name":"artifactory-emissary-linux-amd64"}]}).to_string(), artifactory_control_plane::settings::DEFAULT_EMISSARY_TARGET_VERSION]).await.unwrap();
    sql::execute(&mut database.pool.clone(), "UPDATE nodes SET capabilities=capabilities || '[\"emissary-ota-v1\"]'::jsonb,emissary_current_version='v-old',emissary_launcher_version='v-old',draining=true", params![]).await.unwrap();
    sql::execute(
        &mut database.pool.clone(),
        "UPDATE node_pools SET emissary_target_release=$1",
        params![release],
    )
    .await
    .unwrap();
    let cookie = admin(&database).await;
    let first_path = format!("/nodes/{first}/emissary-update");
    let second_path = format!("/nodes/{second}/emissary-update");
    let (a, b) = tokio::join!(
        request(
            &database,
            &cookie,
            "POST",
            &first_path,
            serde_json::json!({"product_version":artifactory_control_plane::settings::DEFAULT_EMISSARY_TARGET_VERSION,"release_id":release})
        ),
        request(
            &database,
            &cookie,
            "POST",
            &second_path,
            serde_json::json!({"product_version":artifactory_control_plane::settings::DEFAULT_EMISSARY_TARGET_VERSION,"release_id":release})
        )
    );
    assert!([a.0, b.0].contains(&StatusCode::OK));
    assert!([a.0, b.0].contains(&StatusCode::CONFLICT));
    scheduler::tick(&database.state).await.unwrap();
    let count: i64 = sql::scalar(
        &mut database.pool.clone(),
        "SELECT count(*) FROM emissary_updates WHERE status='offered'",
        params![],
    )
    .await
    .unwrap();
    assert_eq!(
        count, 1,
        "pool concurrency must be one across racing manual requests"
    );
    let updates: Vec<Uuid> = sql::scalars(
        &mut database.pool.clone(),
        "SELECT node_id FROM emissary_updates",
        params![],
    )
    .await
    .unwrap();
    assert!(updates[0] == first || updates[0] == second);
    let attempts: i64 = sql::scalar(
        &mut database.pool.clone(),
        "SELECT count(*) FROM attempts",
        params![],
    )
    .await
    .unwrap();
    assert_eq!(attempts, 0);
    let drained: i64 = sql::scalar(
        &mut database.pool.clone(),
        "SELECT count(*) FROM nodes WHERE draining",
        params![],
    )
    .await
    .unwrap();
    assert_eq!(drained, 2, "OTA must preserve administrator drain");
    database.close().await;
}
