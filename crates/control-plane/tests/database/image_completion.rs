//! [INPUT]: 依赖隔离数据库、候选回执和模拟 Kubernetes。
//! [OUTPUT]: 验证旧 CR 兼容、双模式候选汇总及失败诊断的执行身份围栏。
//! [POS]: Control 唯一成功写入者的跨边界验收。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;
use axum::{Router, extract::State, response::IntoResponse, routing::any};
use std::{sync::Mutex, time::Duration};

struct Kubernetes {
    build: Arc<Mutex<serde_json::Value>>,
    on_secret_write: Arc<Mutex<Option<serde_json::Value>>>,
    client: kube::Client,
    server: tokio::task::JoinHandle<()>,
}

impl Kubernetes {
    async fn new(build: serde_json::Value) -> Self {
        type Objects = (
            Arc<Mutex<serde_json::Value>>,
            Arc<Mutex<Option<serde_json::Value>>>,
            Arc<Mutex<Option<serde_json::Value>>>,
        );
        let build = Arc::new(Mutex::new(build));
        let on_secret_write = Arc::new(Mutex::new(None));
        let objects: Objects = (
            build.clone(),
            Arc::new(Mutex::new(None)),
            on_secret_write.clone(),
        );
        let app = Router::new().fallback(any(|State(objects): State<Objects>, request: Request<Body>| async move {
            use base64::Engine;
            let method = request.method().clone();
            let path = request.uri().path().to_string();
            let bytes = axum::body::to_bytes(request.into_body(), 65536).await.unwrap();
            if path.ends_with("/pods") { return axum::Json(json!({"apiVersion":"v1","kind":"PodList","metadata":{},"items":[]})).into_response(); }
            if path.contains("/imagebuilds/") {
                return axum::Json(objects.0.lock().unwrap().clone()).into_response();
            }
            let mut secret_storage = objects.1.lock().unwrap();
            if path.ends_with("/secrets") && method == "POST" {
                if let Some(changed) = objects.2.lock().unwrap().take() {
                    *objects.0.lock().unwrap() = changed;
                }
                if secret_storage.is_some() {
                    return (StatusCode::CONFLICT, axum::Json(json!({"apiVersion":"v1","kind":"Status","code":409,"reason":"AlreadyExists","message":"secret exists"}))).into_response();
                }
                let mut secret: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
                secret["metadata"]["uid"] = json!("task-uid");
                let data = secret["stringData"].as_object().unwrap().iter().map(|(key,value)| (key.clone(), json!(base64::engine::general_purpose::STANDARD.encode(value.as_str().unwrap())))).collect::<serde_json::Map<_,_>>();
                secret.as_object_mut().unwrap().remove("stringData");
                secret["data"] = json!(data);
                *secret_storage = Some(secret.clone());
                return axum::Json(secret).into_response();
            }
            if path.contains("/secrets/") && method == "GET" && let Some(secret) = &*secret_storage {
                return axum::Json(secret.clone()).into_response();
            }
            if path.contains("/secrets/") && method == "DELETE" {
                *secret_storage = None;
                return axum::Json(json!({"apiVersion":"v1","kind":"Status","status":"Success"})).into_response();
            }
            (StatusCode::NOT_FOUND, axum::Json(json!({"apiVersion":"v1","kind":"Status","code":404,"reason":"NotFound","message":"object absent"}))).into_response()
        })).with_state(objects.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let client = kube::Client::try_from(kube::Config::new(
            format!("http://{}", listener.local_addr().unwrap())
                .parse()
                .unwrap(),
        ))
        .unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        Self {
            build,
            on_secret_write,
            client,
            server,
        }
    }

    async fn tick(&self, db: &Database) {
        let config = artifactory_control_plane::images::Config {
            namespace: "test".into(),
            registry_url: "https://registry.invalid".into(),
            control_url: "https://control.invalid".into(),
            service: "registry".into(),
            issuer: "fixture".into(),
            signing_key: Default::default(),
            signing_cert: Default::default(),
        };
        artifactory_control_plane::images::tick(&db.state, &config, &self.client)
            .await
            .unwrap();
    }
}

impl Drop for Kubernetes {
    fn drop(&mut self) {
        self.server.abort();
    }
}

async fn dispatched(db: &Database) -> (Uuid, Uuid, Uuid, Kubernetes) {
    let (_, build, job, _) = image(db).await;
    let id = Uuid::new_v4();
    let store = &db.state.store;
    store
        .claim_image(job, id, &crypto::hash("build"), &crypto::hash("publish"))
        .await
        .unwrap();
    let materials = serde_json::to_vec(&json!({"build.json":"{}","publish.json":"{}"})).unwrap();
    let envelope =
        crypto::seal_context(&db.state.settings.master_key, &materials, id.as_bytes()).unwrap();
    store.save_image_task(id, &envelope).await.unwrap();
    sql::execute(
        &mut db.pool.clone(),
        "UPDATE image_executions SET control_aggregation=false WHERE id=$1",
        params![id],
    )
    .await
    .unwrap();
    let execution = store.image_execution(id).await.unwrap();
    let digest: String = sql::scalar(
        &mut db.pool.clone(),
        "SELECT digest FROM source_manifests WHERE id=$1",
        params![execution.source_manifest_id],
    )
    .await
    .unwrap();
    let object = json!({"apiVersion":"images.artifactory.dev/v1alpha1","kind":"ImageBuild","metadata":{"name":format!("image-{}",id.simple()),"namespace":"test","uid":"build-uid","generation":1,"labels":{"artifactory.dev/execution":id.to_string()}},"spec":{"executionId":id,"workspaceId":execution.workspace_id,"projectId":execution.project_id,"pool":execution.spec.pool,"sourceManifestId":execution.source_manifest_id,"sourceDigest":digest,"taskSecret":format!("image-{}-task",id.simple()),"platforms":execution.spec.platforms,"allowEmulation":execution.spec.allow_emulation,"publishOnly":false,"timeoutSeconds":execution.task_timeout_seconds,"cancelRequested":false},"status":{"phase":"Running","observedGeneration":1}});
    let kubernetes = Kubernetes::new(object).await;
    kubernetes.tick(db).await;
    assert_eq!(
        store
            .image_execution(id)
            .await
            .unwrap()
            .image_build_uid
            .as_deref(),
        Some("build-uid")
    );
    (id, build, job, kubernetes)
}

async fn publish_candidate(db: &Database, id: Uuid) -> String {
    let digest = platform_results(&db.state.store, id).await;
    db.state
        .store
        .image_report(
            id,
            true,
            &Report::Published {
                digest: digest.clone(),
            },
            None,
        )
        .await
        .unwrap();
    digest
}

async fn artifact_count(db: &Database, id: Uuid) -> i64 {
    sql::scalar(
        &mut db.pool.clone(),
        "SELECT count(*) FROM image_artifacts WHERE execution_id=$1",
        params![id],
    )
    .await
    .unwrap()
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn published_ack_keeps_execution_running_without_artifact() {
    let db = Database::with_workspace().await;
    let (_, _, job, _) = image(&db).await;
    let id = Uuid::new_v4();
    let store = &db.state.store;
    store
        .claim_image(job, id, "build", "publish")
        .await
        .unwrap();
    store.save_image_task(id, "sealed").await.unwrap();
    let digest = platform_results(store, id).await;
    let report = Report::Published { digest };
    store.image_report(id, true, &report, None).await.unwrap();
    store.image_report(id, true, &report, None).await.unwrap();
    assert_eq!(store.image_execution(id).await.unwrap().status, "running");
    assert_eq!(
        sql::scalar::<i64>(
            &mut db.pool.clone(),
            "SELECT count(*) FROM image_artifacts WHERE execution_id=$1",
            params![id]
        )
        .await
        .unwrap(),
        0
    );
    assert!(
        store
            .image_report(
                id,
                true,
                &Report::Published {
                    digest: sha256(b"changed")
                },
                None
            )
            .await
            .is_err()
    );
    db.close().await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn control_rechecks_cr_identity_spec_generation_and_success_before_commit() {
    let db = Database::with_workspace().await;
    let (id, _, _, kubernetes) = dispatched(&db).await;
    let digest = publish_candidate(&db, id).await;
    let mut success = kubernetes.build.lock().unwrap().clone();
    success["status"]["phase"] = json!("Succeeded");
    for (path, changed) in [
        ("/metadata/uid", json!("replacement-uid")),
        ("/spec/sourceDigest", json!(sha256(b"other"))),
        ("/spec/workspaceId", json!(Uuid::new_v4())),
        ("/spec/platforms", json!(["linux/amd64"])),
        ("/spec/taskSecret", json!("other-task")),
        ("/spec/timeoutSeconds", json!(1)),
        ("/spec/publishOnly", json!(true)),
        ("/status/observedGeneration", json!(0)),
        ("/status/observedGeneration", json!(null)),
        ("/metadata/generation", json!(2)),
        ("/metadata/generation", json!(null)),
        ("/status/phase", json!("Running")),
    ] {
        let mut object = success.clone();
        *object.pointer_mut(path).unwrap() = changed;
        *kubernetes.build.lock().unwrap() = object;
        kubernetes.tick(&db).await;
        assert_eq!(
            db.state.store.image_execution(id).await.unwrap().status,
            "running",
            "accepted changed {path}"
        );
        assert_eq!(
            artifact_count(&db, id).await,
            0,
            "artifact for changed {path}"
        );
    }
    *kubernetes.build.lock().unwrap() = success;
    // 已保存候选跨 Control 调度重放；Publisher 不需要重新推送。
    kubernetes.tick(&db).await;
    let completed = db.state.store.image_execution(id).await.unwrap();
    assert_eq!(completed.status, "succeeded");
    assert_eq!(completed.root_digest.as_deref(), Some(digest.as_str()));
    assert_eq!(artifact_count(&db, id).await, 1);
    kubernetes.tick(&db).await;
    assert!(
        db.state
            .store
            .image_execution(id)
            .await
            .unwrap()
            .task_envelope
            .is_none()
    );
    assert_eq!(artifact_count(&db, id).await, 1);
    db.close().await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn operator_success_requires_all_business_candidates() {
    let db = Database::with_workspace().await;
    let (id, _, _, kubernetes) = dispatched(&db).await;
    kubernetes.build.lock().unwrap()["status"]["phase"] = json!("Succeeded");
    kubernetes.tick(&db).await;
    assert_eq!(
        db.state.store.image_execution(id).await.unwrap().status,
        "running"
    );
    platform_results(&db.state.store, id).await;
    kubernetes.tick(&db).await;
    assert_eq!(artifact_count(&db, id).await, 0);
    db.close().await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn operator_failure_wins_over_previously_acknowledged_candidates() {
    let db = Database::with_workspace().await;
    let (id, _, _, kubernetes) = dispatched(&db).await;
    publish_candidate(&db, id).await;
    kubernetes.build.lock().unwrap()["status"]["phase"] = json!("Failed");
    kubernetes.tick(&db).await;
    assert_eq!(
        db.state.store.image_execution(id).await.unwrap().status,
        "publish_failed"
    );
    kubernetes.build.lock().unwrap()["status"]["phase"] = json!("Succeeded");
    kubernetes.tick(&db).await;
    assert_eq!(
        db.state.store.image_execution(id).await.unwrap().status,
        "publish_failed"
    );
    assert_eq!(artifact_count(&db, id).await, 0);
    db.close().await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn failure_diagnostics_require_current_uid_spec_generation_and_survive_cleanup() {
    let db = Database::with_workspace().await;
    let (id, _, _, kubernetes) = dispatched(&db).await;
    let mut failure = kubernetes.build.lock().unwrap().clone();
    failure["status"]["phase"] = json!("Failed");
    failure["status"]["message"] = json!(
        "CleanupPending: waiting for Pod deletion\nImage failure: platform=linux/amd64 pod=Evicted"
    );
    for (path, changed) in [
        ("/metadata/uid", json!("replacement-uid")),
        ("/spec/sourceDigest", json!(sha256(b"changed"))),
        ("/status/observedGeneration", json!(0)),
        ("/status/observedGeneration", json!(null)),
        ("/metadata/generation", json!(2)),
    ] {
        let mut stale = failure.clone();
        *stale.pointer_mut(path).unwrap() = changed;
        *kubernetes.build.lock().unwrap() = stale;
        kubernetes.tick(&db).await;
        assert_eq!(
            db.state.store.image_execution(id).await.unwrap().status,
            "running",
            "accepted stale {path}"
        );
    }
    *kubernetes.build.lock().unwrap() = failure;
    kubernetes.tick(&db).await;
    assert_eq!(
        db.state.store.image_execution(id).await.unwrap().status,
        "failed"
    );
    let saved: String = sql::scalar(
        &mut db.pool.clone(),
        "SELECT error FROM image_executions WHERE id=$1",
        params![id],
    )
    .await
    .unwrap();
    assert_eq!(saved, "Image failure: platform=linux/amd64 pod=Evicted");
    kubernetes.tick(&db).await;
    assert!(
        db.state
            .store
            .image_execution(id)
            .await
            .unwrap()
            .task_envelope
            .is_none()
    );
    let after: String = sql::scalar(
        &mut db.pool.clone(),
        "SELECT error FROM image_executions WHERE id=$1",
        params![id],
    )
    .await
    .unwrap();
    assert_eq!(after, saved);
    db.close().await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn control_reads_current_cr_again_after_task_material_delivery() {
    let db = Database::with_workspace().await;
    let (id, _, _, kubernetes) = dispatched(&db).await;
    publish_candidate(&db, id).await;
    let mut success = kubernetes.build.lock().unwrap().clone();
    success["status"]["phase"] = json!("Succeeded");
    let mut failed = success.clone();
    failed["status"]["phase"] = json!("Failed");
    *kubernetes.build.lock().unwrap() = success;
    *kubernetes.on_secret_write.lock().unwrap() = Some(failed);
    kubernetes.tick(&db).await;
    assert_eq!(
        db.state.store.image_execution(id).await.unwrap().status,
        "running"
    );
    assert_eq!(artifact_count(&db, id).await, 0);
    kubernetes.tick(&db).await;
    assert_eq!(
        db.state.store.image_execution(id).await.unwrap().status,
        "publish_failed"
    );
    db.close().await;
}

async fn waiting(db: &Database, holder: i32) {
    tokio::time::timeout(Duration::from_secs(5),async {
        loop {
            let blocked:bool = sql::scalar(&mut db.pool.clone(),"SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid)) AND wait_event_type='Lock')",params![holder]).await.unwrap();
            if blocked { break; }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }).await.expect("completion must wait for the held transaction lock");
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn completion_rechecks_cancel_failure_and_deadline_after_database_lock_wait() {
    let db = Database::with_workspace().await;
    for change in ["cancel", "failure", "deadline"] {
        let (id, build, _, _kubernetes) = dispatched(&db).await;
        publish_candidate(&db, id).await;
        let mut connection = db.pool.clone();
        let mut holder = connection.transaction().await.unwrap();
        let pid: i32 = sql::scalar(&mut holder, "SELECT pg_backend_pid()", params![])
            .await
            .unwrap();
        sql::execute(
            &mut holder,
            "SELECT id FROM builds WHERE id=$1 FOR UPDATE",
            params![build],
        )
        .await
        .unwrap();
        let completion = tokio::spawn({
            let store = db.state.store.clone();
            async move { store.complete_image(id, "build-uid").await }
        });
        waiting(&db, pid).await;
        match change {
            "cancel" => {
                sql::execute(
                    &mut holder,
                    "UPDATE builds SET cancel_requested=true WHERE id=$1",
                    params![build],
                )
                .await
                .unwrap();
            }
            "failure" => {
                sql::execute(
                    &mut holder,
                    "UPDATE image_executions SET status='failed' WHERE id=$1",
                    params![id],
                )
                .await
                .unwrap();
            }
            _ => {
                sql::execute(&mut holder,"UPDATE image_executions SET deadline_at=clock_timestamp()-interval '1 second' WHERE id=$1",params![id]).await.unwrap();
            }
        }
        holder.commit().await.unwrap();
        assert!(
            completion.await.unwrap().is_err(),
            "{change} overwritten by success"
        );
        assert_ne!(
            db.state.store.image_execution(id).await.unwrap().status,
            "succeeded"
        );
        assert_eq!(artifact_count(&db, id).await, 0);
    }
    db.close().await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn completion_rolls_back_artifact_if_deadline_expires_during_insert() {
    let db = Database::with_workspace().await;
    let (id, _, job, _kubernetes) = dispatched(&db).await;
    publish_candidate(&db, id).await;
    sql::execute(&mut db.pool.clone(),"UPDATE image_executions SET deadline_at=clock_timestamp()+interval '500 milliseconds' WHERE id=$1",params![id]).await.unwrap();
    let mut connection = db.pool.clone();
    let mut holder = connection.transaction().await.unwrap();
    let pid: i32 = sql::scalar(&mut holder, "SELECT pg_backend_pid()", params![])
        .await
        .unwrap();
    sql::execute(
        &mut holder,
        "LOCK TABLE image_artifacts IN ACCESS EXCLUSIVE MODE",
        params![],
    )
    .await
    .unwrap();
    let completion = tokio::spawn({
        let store = db.state.store.clone();
        async move { store.complete_image(id, "build-uid").await }
    });
    waiting(&db, pid).await;
    tokio::time::sleep(Duration::from_millis(550)).await;
    holder.commit().await.unwrap();
    assert!(completion.await.unwrap().is_err());
    assert_eq!(artifact_count(&db, id).await, 0);
    assert_eq!(
        sql::scalar::<String>(
            &mut db.pool.clone(),
            "SELECT status FROM jobs WHERE id=$1",
            params![job]
        )
        .await
        .unwrap(),
        "running"
    );
    assert_eq!(
        db.state.store.image_execution(id).await.unwrap().status,
        "running"
    );
    db.close().await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn lost_published_ack_is_idempotent_after_success_and_expiry() {
    let db = Database::with_workspace().await;
    let (id, _, _, kubernetes) = dispatched(&db).await;
    let digest = publish_candidate(&db, id).await;
    kubernetes.build.lock().unwrap()["status"]["phase"] = json!("Succeeded");
    kubernetes.tick(&db).await;
    assert_eq!(
        db.state.store.image_execution(id).await.unwrap().status,
        "succeeded"
    );
    sql::execute(
        &mut db.pool.clone(),
        "UPDATE image_executions SET deadline_at=clock_timestamp()-interval '1 second' WHERE id=$1",
        params![id],
    )
    .await
    .unwrap();
    let router = api::router(db.state.clone());
    for (token, report, expected) in [
        (
            "publish",
            Report::Published {
                digest: digest.clone(),
            },
            StatusCode::OK,
        ),
        (
            "publish",
            Report::Published {
                digest: sha256(b"changed"),
            },
            StatusCode::CONFLICT,
        ),
        (
            "build",
            Report::Published {
                digest: digest.clone(),
            },
            StatusCode::FORBIDDEN,
        ),
        (
            "invalid",
            Report::Published {
                digest: digest.clone(),
            },
            StatusCode::UNAUTHORIZED,
        ),
        (
            "publish",
            Report::Heartbeat {
                platform: "publish".into(),
                pod_uid: Uuid::new_v4().to_string(),
            },
            StatusCode::CONFLICT,
        ),
    ] {
        let request = Request::builder()
            .method("POST")
            .uri(format!("/api/v1/image-tasks/{id}/report"))
            .header("content-type", "application/json")
            .header("authorization", format!("Bearer {token}"))
            .body(Body::from(serde_json::to_vec(&report).unwrap()))
            .unwrap();
        let response = router.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status(), expected, "token={token}");
    }
    assert_eq!(artifact_count(&db, id).await, 1);
    assert_eq!(
        db.state.store.image_execution(id).await.unwrap().status,
        "succeeded"
    );
    db.close().await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn control_aggregates_distributed_and_accepts_buildkit_original_index() {
    use artifactory_image_protocol::{INDEX_MEDIA_TYPE, PublishTask, RegistryLogin};
    use std::collections::BTreeMap;
    let db = Database::with_workspace().await;
    for single in [false, true] {
        let (_, _, job, _) = image(&db).await;
        if single {
            sql::execute(&mut db.pool.clone(),"UPDATE jobs SET target_config=jsonb_set(target_config,'{image,build_mode}','\"single_node\"') WHERE id=$1",params![job]).await.unwrap();
        }
        let id = Uuid::new_v4();
        db.state
            .store
            .claim_image(job, id, "build", "publish")
            .await
            .unwrap();
        let execution = db.state.store.image_execution(id).await.unwrap();
        let source_digest: String = sql::scalar(
            &mut db.pool.clone(),
            "SELECT digest FROM source_manifests WHERE id=$1",
            params![execution.source_manifest_id],
        )
        .await
        .unwrap();
        let release_context:(String,String)=sql::tuple(&mut db.pool.clone(),"SELECT b.release_version,s.commit_sha FROM builds b JOIN jobs j ON j.build_id=b.id JOIN source_manifests s ON s.id=b.source_manifest_id WHERE j.id=$1",params![job]).await.unwrap();
        let mut content = BTreeMap::<String, Vec<u8>>::new();
        let mut results = Vec::new();
        for (platform, arch) in [("linux/amd64", "amd64"), ("linux/arm64", "arm64")] {
            let config=serde_json::to_vec(&json!({"os":"linux","architecture":arch,"config":{"Labels":{"org.opencontainers.image.version":release_context.0,"org.opencontainers.image.revision":release_context.1}}})).unwrap();
            let config_digest = sha256(&config);
            content.insert(
                format!(
                    "/v2/{}/blobs/{config_digest}",
                    execution.candidate_repository
                ),
                config.clone(),
            );
            let manifest=serde_json::to_vec(&json!({"schemaVersion":2,"mediaType":MANIFEST_MEDIA_TYPE,"config":{"mediaType":"application/vnd.oci.image.config.v1+json","digest":config_digest,"size":config.len()},"layers":[]})).unwrap();
            let digest = sha256(&manifest);
            content.insert(
                format!("/v2/{}/manifests/{digest}", execution.candidate_repository),
                manifest.clone(),
            );
            results.push(PlatformResult {
                platform: platform.into(),
                digest,
                size: manifest.len() as u64,
                media_type: MANIFEST_MEDIA_TYPE.into(),
            });
        }
        let platforms = vec!["linux/amd64".to_owned(), "linux/arm64".to_owned()];
        let canonical = index(&platforms, &results).unwrap();
        let original = if single {
            let mut value: serde_json::Value = serde_json::from_slice(&canonical).unwrap();
            value["annotations"] = json!({"org.example.producer":"buildkit"});
            serde_json::to_vec(&value).unwrap()
        } else {
            canonical
        };
        let expected = sha256(&original);
        if single {
            content.insert(
                format!(
                    "/v2/{}/manifests/{expected}",
                    execution.candidate_repository
                ),
                original.clone(),
            );
            content.insert(
                format!("/v2/{}/manifests/candidate", execution.candidate_repository),
                original,
            );
        }
        type RegistryContent = Arc<Mutex<BTreeMap<String, Vec<u8>>>>;
        let content = Arc::new(Mutex::new(content));
        let registry = Router::new()
            .fallback(any(
                |State(content): State<RegistryContent>, request: Request<Body>| async move {
                    let method = request.method().clone();
                    let path = request.uri().path().to_owned();
                    if method == "PUT" {
                        let bytes = axum::body::to_bytes(request.into_body(), 4 * 1024 * 1024)
                            .await
                            .unwrap();
                        content.lock().unwrap().insert(path, bytes.to_vec());
                        return StatusCode::CREATED.into_response();
                    }
                    if let Some(bytes) = content.lock().unwrap().get(&path).cloned() {
                        return ([("content-type", INDEX_MEDIA_TYPE)], bytes).into_response();
                    }
                    StatusCode::NOT_FOUND.into_response()
                },
            ))
            .with_state(content.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let registry = tokio::spawn(async move { axum::serve(listener, registry).await.unwrap() });
        let task = PublishTask {
            execution_id: id.to_string(),
            token: "publish".into(),
            control_url: "http://control.invalid".into(),
            registry: RegistryLogin {
                endpoint,
                username: id.to_string(),
                password: "publish".into(),
            },
            source_repository: execution.candidate_repository.clone(),
            destination_repository: execution.candidate_repository.clone(),
            tags: vec!["candidate".into()],
            platforms: platforms.clone(),
            insecure: true,
            destination: None,
            root_digest: None,
        };
        let materials = serde_json::to_vec(
            &json!({"build.json":"{}","publish.json":serde_json::to_string(&task).unwrap()}),
        )
        .unwrap();
        let envelope =
            crypto::seal_context(&db.state.settings.master_key, &materials, id.as_bytes()).unwrap();
        db.state.store.save_image_task(id, &envelope).await.unwrap();
        if single {
            db.state
                .store
                .image_report(
                    id,
                    false,
                    &Report::Built {
                        digest: expected.clone(),
                        results: results.clone(),
                    },
                    None,
                )
                .await
                .unwrap();
        } else {
            for result in &results {
                db.state
                    .store
                    .image_report(
                        id,
                        false,
                        &Report::Platform {
                            result: result.clone(),
                        },
                        None,
                    )
                    .await
                    .unwrap();
            }
        }
        let mut spec = json!({"executionId":id,"workspaceId":execution.workspace_id,"projectId":execution.project_id,"pool":execution.spec.pool,"sourceManifestId":execution.source_manifest_id,"sourceDigest":source_digest,"taskSecret":format!("image-{}-task",id.simple()),"platforms":platforms,"allowEmulation":execution.spec.allow_emulation,"publishOnly":false,"timeoutSeconds":execution.task_timeout_seconds,"cancelRequested":false,"controlAggregation":true});
        if single {
            spec["buildMode"] = json!("single_node");
        }
        let assigned = if single {
            vec!["multi".to_owned()]
        } else {
            platforms
        };
        let records=assigned.into_iter().map(|platform|json!({"name":format!("image-{}-{}",id.simple(),if platform=="multi"{"multi".to_owned()}else{platform.split('/').nth(1).unwrap().to_owned()}),"uid":Uuid::new_v4(),"platform":platform,"stopped":true})).collect::<Vec<_>>();
        let object = json!({"apiVersion":"images.artifactory.dev/v1alpha1","kind":"ImageBuild","metadata":{"name":format!("image-{}",id.simple()),"namespace":"test","uid":"build-uid","generation":1,"labels":{"artifactory.dev/execution":id.to_string()}},"spec":spec,"status":{"phase":"Succeeded","observedGeneration":1,"podOwnership":{"imageBuildUid":"build-uid","creating":null,"pods":records}}});
        let kubernetes = Kubernetes::new(object).await;
        kubernetes.tick(&db).await;
        let completed = db.state.store.image_execution(id).await.unwrap();
        assert_eq!(completed.status, "succeeded");
        assert_eq!(completed.root_digest.as_deref(), Some(expected.as_str()));
        let saved = content
            .lock()
            .unwrap()
            .get(&format!(
                "/v2/{}/manifests/candidate",
                execution.candidate_repository
            ))
            .cloned()
            .unwrap();
        assert_eq!(sha256(&saved), expected);
        assert_eq!(artifact_count(&db, id).await, 1);
        registry.abort();
    }
    db.close().await;
}
