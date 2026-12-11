//! [INPUT]: 依赖隔离 PostgreSQL、工作空间会话和本地 Kubernetes API 夹具。
//! [OUTPUT]: 验证池配置、日志入口和 Pod 诊断归属，以及制品和源码计划引用的工作空间隔离。
//! [POS]: 工作空间验收中的对象访问隔离回归。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;
use std::{path::PathBuf, time::Duration};

const IMAGE_BUILD_API: &str = "/apis/images.artifactory.dev/v1alpha1/namespaces/images/imagebuilds";
const BUILDER_POOL_API: &str =
    "/apis/images.artifactory.dev/v1alpha1/namespaces/images/builderpools";

fn fixture_image_build(name: &str, workspace: Uuid, project: Uuid) -> Value {
    json!({
        "apiVersion": "images.artifactory.dev/v1alpha1",
        "kind": "ImageBuild",
        "metadata": {"name":name, "namespace":"images", "uid":Uuid::new_v4(), "generation":2},
        "spec": {
            "executionId":Uuid::new_v4(), "workspaceId":workspace, "projectId":project,
            "pool":"image-pool", "platforms":["linux/arm64"], "allowEmulation":false,
            "timeoutSeconds":900, "taskSecret":"private-task"
        },
        "status":{"phase":"Building","observedGeneration":2,"message":"private-operator-message"}
    })
}

fn fixture_image_pod(name: &str, image: &Value, owner_uid: Value) -> Value {
    json!({
        "apiVersion":"v1", "kind":"Pod",
        "metadata": {
            "name":name, "namespace":"images", "uid":Uuid::new_v4(),
            "labels":{"artifactory.dev/image-build":image["metadata"]["name"], "artifactory.dev/platform":"arm64"},
            "ownerReferences":[{
                "apiVersion":image["apiVersion"], "kind":"ImageBuild", "name":image["metadata"]["name"],
                "uid":owner_uid, "controller":true
            }]
        },
        "spec":{"nodeName":"worker-node","containers":[{
            "name":"worker","image":"example.com/worker:1",
            "resources":{"requests":{"cpu":"250m"}},
            "env":[{"name":"PASSWORD","value":"private-pod-env"}]
        }]},
        "status":{
            "phase":"Running",
            "conditions":[{"type":"Ready","status":"True","message":"private-pod-condition"}],
            "containerStatuses":[{
                "name":"worker","image":"example.com/worker:1","imageID":"example.com/worker@sha256:1",
                "ready":true,"restartCount":1,"state":{"running":{}}
            }]
        }
    })
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn image_builders_scope_live_resources_and_verify_pod_ownership() {
    const FIXTURE_PATH: &str = "ARTIFACTORY_IMAGE_READ_FIXTURE";
    if let Some(path) = std::env::var_os(FIXTURE_PATH) {
        assert_image_builder_authorization(PathBuf::from(path)).await;
        return;
    }

    let temp = tempfile::tempdir().unwrap();
    let fixture_path = temp.path().join("resources.json");
    let app = axum::Router::new()
        .fallback(
            |axum::extract::State(path): axum::extract::State<PathBuf>, uri: axum::http::Uri| async move {
                let items: Vec<Value> = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
                let (status, body) = if uri.path() == IMAGE_BUILD_API {
                    let continuation = uri.query().is_some_and(|query| {
                        url::form_urlencoded::parse(query.as_bytes())
                            .any(|(key, value)| key == "continue" && value == "page-two")
                    });
                    let (page, next) = if continuation {
                        (&items[1..], "")
                    } else {
                        (&items[..1], "page-two")
                    };
                    (StatusCode::OK, json!({
                        "apiVersion":"images.artifactory.dev/v1alpha1","kind":"ImageBuildList",
                        "metadata":{"continue":next},"items":page
                    }))
                } else if let Some(name) = uri.path().strip_prefix(&format!("{IMAGE_BUILD_API}/"))
                    && let Some(item) = items.iter().find(|item| item["metadata"]["name"] == name)
                {
                    (StatusCode::OK, item.clone())
                } else if let Some(name) = uri.path().strip_prefix(&format!("{BUILDER_POOL_API}/")) {
                    match name {
                        "image-pool" => (StatusCode::OK, json!({
                            "apiVersion":"images.artifactory.dev/v1alpha1","kind":"BuilderPool",
                            "metadata":{"name":name,"namespace":"images"},
                            "spec":{
                                "maxActive":8,"maxPerProject":4,
                                "nodeSelector":{"pool":"images"},
                                "emulationPlatforms":["linux/arm64"],
                                "emulationNodeSelector":{"binfmt":"enabled"},
                                "resources":{"buildkit":{"cpu":"1","memory":"2Gi","ephemeralStorage":"20Gi"}},
                                "controlUrl":"https://private-control.example",
                                "proxy":{"httpsProxy":"https://private-proxy.example"},
                                "caSecret":"private-ca"
                            }
                        })),
                        "unavailable-pool" => (StatusCode::SERVICE_UNAVAILABLE, json!({
                            "apiVersion":"v1","kind":"Status","status":"Failure","reason":"ServiceUnavailable","code":503
                        })),
                        _ => (StatusCode::NOT_FOUND, json!({
                            "apiVersion":"v1","kind":"Status","status":"Failure","reason":"NotFound","code":404
                        })),
                    }
                } else if uri.path() == "/api/v1/namespaces/images/pods" {
                    let image = &items[1];
                    let pods = if image["status"]["phase"] == "Succeeded" {
                        Vec::new()
                    } else {
                        vec![
                            fixture_image_pod("forged-worker", image, json!(Uuid::new_v4())),
                            fixture_image_pod("owned-worker", image, image["metadata"]["uid"].clone()),
                        ]
                    };
                    (StatusCode::OK, json!({
                        "apiVersion":"v1","kind":"PodList","metadata":{},
                        "items":pods
                    }))
                } else {
                    (StatusCode::NOT_FOUND, json!({
                        "apiVersion":"v1","kind":"Status","status":"Failure","reason":"NotFound","code":404
                    }))
                };
                (status, axum::Json(body))
            },
        )
        .with_state(fixture_path.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let config = temp.path().join("kubeconfig.json");
    std::fs::write(&config, json!({
        "apiVersion":"v1","kind":"Config",
        "clusters":[{"name":"test","cluster":{"server":origin}}],
        "users":[{"name":"test","user":{}}],
        "contexts":[{"name":"test","context":{"cluster":"test","user":"test","namespace":"images"}}],
        "current-context":"test"
    }).to_string()).unwrap();
    let output = tokio::time::timeout(
        Duration::from_secs(90),
        tokio::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "workspace_scope::isolation::image_builders_scope_live_resources_and_verify_pod_ownership",
                "--ignored",
                "--nocapture",
            ])
            .env(FIXTURE_PATH, &fixture_path)
            .env("KUBECONFIG", &config)
            .env("ARTIFACTORY_IMAGE_NAMESPACE", "images")
            .env_remove("KUBERNETES_SERVICE_HOST")
            .env_remove("KUBERNETES_SERVICE_PORT")
            .kill_on_drop(true)
            .output(),
    )
    .await
    .unwrap()
    .unwrap();
    server.abort();
    assert!(
        output.status.success(),
        "{}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
}

async fn assert_image_builder_authorization(fixture_path: PathBuf) {
    let db = Database::new().await;
    let (_, owner) = account(&db, "image-owner", "viewer").await;
    let (member_id, member) = account(&db, "image-member", "viewer").await;
    let (_, outsider) = account(&db, "image-outsider", "viewer").await;
    let a = create_workspace(&db, &owner, "Alpha images").await;
    let b = create_workspace(&db, &outsider, "Beta images").await;
    let visible = project(&db, &owner, a, "Visible images").await;
    let hidden = project(&db, &owner, a, "Hidden images").await;
    let foreign = project(&db, &outsider, b, "Foreign images").await;
    sql::execute(
        &mut db.pool.clone(),
        "INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,'member')",
        params![a, member_id],
    )
    .await
    .unwrap();
    sql::execute(
        &mut db.pool.clone(),
        "INSERT INTO project_members(workspace_id,project_id,user_id,role) VALUES($1,$2,$3,'viewer')",
        params![a, visible, member_id],
    )
    .await
    .unwrap();
    let mut images = [
        fixture_image_build("hidden-image", a, hidden),
        fixture_image_build("visible-image", a, visible),
        fixture_image_build("foreign-image", b, foreign),
        fixture_image_build("recreated-image", a, visible),
        fixture_image_build("historical-image", a, visible),
    ];
    let execution: Uuid = serde_json::from_value(images[1]["spec"]["executionId"].clone()).unwrap();
    let uid = images[1]["metadata"]["uid"].as_str().unwrap();
    let build = Uuid::new_v4();
    let job = Uuid::new_v4();
    let source = Uuid::new_v4();
    sql::execute(
        &mut db.pool.clone(),
        "WITH release AS (
             INSERT INTO releases(id,project_id,version) VALUES(gen_random_uuid(),$2,'1.0.0')
             RETURNING id,version
         )
         INSERT INTO builds(id,project_id,requested_ref,source_repository_url,release_id,release_version)
         SELECT $1,$2,'main','https://example.com/app.git',id,version FROM release",
        params![build,visible],
    )
    .await
    .unwrap();
    sql::execute(
        &mut db.pool.clone(),
        "INSERT INTO jobs(id,build_id,target,target_config) VALUES($1,$2,'app-image','{}')",
        params![job, build],
    )
    .await
    .unwrap();
    sql::execute(
        &mut db.pool.clone(),
        "INSERT INTO source_manifests(id,project_id,commit_sha,manifest,digest) VALUES($1,$2,$3,'{}',$4)",
        params![source,visible,"0".repeat(40),"a".repeat(64)],
    )
    .await
    .unwrap();
    sql::execute(
        &mut db.pool.clone(),
        "INSERT INTO image_executions(id,workspace_id,project_id,job_id,source_manifest_id,
             build_token_hash,publish_token_hash,spec,candidate_repository,destination_repository,
             tags,deadline_at,image_build_uid)
         VALUES($1,$2,$3,$4,$5,'private-build-token','private-publish-token','{}',
             'candidate','destination','{}',now()+interval '1 hour',$6)",
        params![execution, a, visible, job, source, uid],
    )
    .await
    .unwrap();
    images[3]["spec"]["executionId"] = json!(execution);
    images[3]["spec"]["pool"] = json!("missing-pool");
    images[4]["spec"]["pool"] = json!("unavailable-pool");
    std::fs::write(&fixture_path, serde_json::to_vec(&images).unwrap()).unwrap();

    let list_path = "/image-builders";
    let (status, list) = request(&db, &member, Some(a), "GET", list_path, json!({})).await;
    assert_eq!(status, StatusCode::OK, "{list}");
    assert_eq!(list["enabled"], true);
    assert_eq!(list["namespace"], "images");
    let items = list["items"].as_array().unwrap();
    assert_eq!(items.len(), 3, "{list}");
    let image = items
        .iter()
        .find(|item| item["name"] == "visible-image")
        .unwrap();
    assert_eq!(image["name"], "visible-image");
    assert_eq!(image["uid"], images[1]["metadata"]["uid"]);
    assert_eq!(image["phase"], "Building");
    assert_eq!(image["platforms"], json!(["linux/arm64"]));
    assert_eq!(image["project_name"], "Visible images");
    assert_eq!(image["build_number"], 1);
    assert_eq!(image["target"], "app-image");
    assert!(image.get("log_execution").is_none());
    for name in ["recreated-image", "historical-image"] {
        let item = items.iter().find(|item| item["name"] == name).unwrap();
        assert_eq!(item["project_name"], "Visible images");
        assert!(item["build_number"].is_null());
        assert!(item["target"].is_null());
    }
    assert!(!list.to_string().contains("private-"));

    let path_for = |image: &Value| {
        format!(
            "/image-builders/{}?uid={}",
            image["metadata"]["name"].as_str().unwrap(),
            image["metadata"]["uid"].as_str().unwrap()
        )
    };
    let detail_path = path_for(&images[1]);
    let (status, detail) = request(&db, &member, Some(a), "GET", &detail_path, json!({})).await;
    assert_eq!(status, StatusCode::OK, "{detail}");
    assert_eq!(&detail["resource"], image);
    assert_eq!(
        detail["log_execution"],
        json!({"id":execution,"status":"preparing"})
    );
    assert!(detail["pod_diagnostics"].is_null());
    assert_eq!(
        detail["pool"],
        json!({
            "status":"available",
            "max_active":8,"max_per_project":4,
            "node_selector":{"pool":"images"},
            "emulation_platforms":["linux/arm64"],
            "emulation_node_selector":{"binfmt":"enabled"},
            "resources":{"buildkit":{"cpu":"1","memory":"2Gi","ephemeral_storage":"20Gi"}}
        })
    );
    assert_eq!(detail["pods_available"], true);
    let pods = detail["pods"].as_array().unwrap();
    assert_eq!(pods.len(), 1, "{detail}");
    assert_eq!(pods[0]["name"], "owned-worker");
    assert_eq!(pods[0]["node_name"], "worker-node");
    assert_eq!(pods[0]["conditions"][0]["type"], "Ready");
    assert_eq!(pods[0]["containers"][0]["state"], "Running");
    assert_eq!(pods[0]["containers"][0]["requests"]["cpu"], "250m");
    assert!(!detail.to_string().contains("private-"));

    for (image, pool_status) in [(&images[3], "missing"), (&images[4], "unavailable")] {
        let (status, detail) =
            request(&db, &member, Some(a), "GET", &path_for(image), json!({})).await;
        assert_eq!(status, StatusCode::OK, "{detail}");
        assert_eq!(detail["pool"], json!({"status":pool_status}));
        assert_eq!(detail["pods_available"], true);
        assert!(detail["log_execution"].is_null());
        assert!(detail["pod_diagnostics"].is_null());
    }

    let owned_pod_uid = Uuid::new_v4();
    let outside_pod_uid = Uuid::new_v4();
    images[1]["status"]["phase"] = json!("Succeeded");
    images[1]["status"]["podOwnership"] = json!({
        "imageBuildUid":images[1]["metadata"]["uid"],
        "pods":[{"uid":owned_pod_uid,"name":"owned-worker","platform":"linux/arm64","stopped":true}]
    });
    let archived = json!({
        "uid":owned_pod_uid,"name":"owned-worker","platform":"linux/arm64","complete":true,
        "nodeName":"worker-node","phase":"Succeeded",
        "containers":[{
            "name":"worker","init":false,"state":"Terminated","exitCode":0,
            "waitingReason":"ImagePullBackOff","message":"private-archive-container-message"
        }],
        "events":[{
            "reason":"FailedScheduling","count":2,"observedAt":"2026-12-10T08:00:00Z",
            "message":"private-archive-event-message"
        }],
        "message":"private-archive-pod-message"
    });
    let mut outside_pod = archived.clone();
    outside_pod["uid"] = json!(outside_pod_uid);
    outside_pod["name"] = json!("forged-worker");
    images[1]["status"]["podDiagnostics"] = json!({"pods":[archived,outside_pod],"complete":true});
    std::fs::write(&fixture_path, serde_json::to_vec(&images).unwrap()).unwrap();
    sql::execute(
        &mut db.pool.clone(),
        "UPDATE image_executions SET status='succeeded' WHERE id=$1",
        params![execution],
    )
    .await
    .unwrap();
    let (status, detail) = request(&db, &member, Some(a), "GET", &detail_path, json!({})).await;
    assert_eq!(status, StatusCode::OK, "{detail}");
    assert_eq!(detail["pods_available"], true);
    assert_eq!(detail["pods"], json!([]));
    assert_eq!(
        detail["log_execution"],
        json!({"id":execution,"status":"succeeded"})
    );
    let diagnostics = &detail["pod_diagnostics"];
    assert_eq!(diagnostics["complete"], false);
    let archived_pods = diagnostics["pods"].as_array().unwrap();
    assert_eq!(archived_pods.len(), 1);
    assert_eq!(archived_pods[0]["uid"], json!(owned_pod_uid));
    assert_eq!(archived_pods[0]["node_name"], "worker-node");
    assert_eq!(archived_pods[0]["containers"][0]["exit_code"], 0);
    assert_eq!(
        archived_pods[0]["containers"][0]["waiting_reason"],
        "ImagePullBackOff"
    );
    assert_eq!(
        archived_pods[0]["events"][0],
        json!({"reason":"FailedScheduling","count":2,"observed_at":"2026-12-10T08:00:00Z"})
    );
    assert!(!detail.to_string().contains("private-"));

    images[1]["status"]["podDiagnostics"]["pods"][0]["containers"] = json!("malformed");
    std::fs::write(&fixture_path, serde_json::to_vec(&images).unwrap()).unwrap();
    let (status, detail) = request(&db, &member, Some(a), "GET", &detail_path, json!({})).await;
    assert_eq!(status, StatusCode::OK, "{detail}");
    assert!(detail["pod_diagnostics"].is_null());

    for path in [
        path_for(&images[0]),
        path_for(&images[2]),
        format!("/image-builders/visible-image?uid={}", Uuid::new_v4()),
    ] {
        let (status, data) = request(&db, &member, Some(a), "GET", &path, json!({})).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{data}");
    }
    assert_eq!(
        request(&db, &member, Some(b), "GET", list_path, json!({}))
            .await
            .0,
        StatusCode::FORBIDDEN
    );

    let (unassigned, _) = account(&db, "image-unassigned", "viewer").await;
    sql::execute(
        &mut db.pool.clone(),
        "INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,'member')",
        params![a, unassigned],
    )
    .await
    .unwrap();
    let token = "image-unassigned-token";
    db.personal_token(unassigned, token).await;
    let response = api::router(db.state.clone())
        .oneshot(
            Request::builder()
                .uri("/api/v1/image-builders")
                .header("authorization", format!("Bearer {token}"))
                .header("X-Artifactory-Workspace", a.to_string())
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let bytes = axum::body::to_bytes(response.into_body(), 65536)
        .await
        .unwrap();
    let page: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(page["items"], json!([]));
    db.close().await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn cross_workspace_history_artifacts_streams_and_operations_are_rejected() {
    let db = Database::new().await;
    let (_, alice) = account(&db, "alice", "viewer").await;
    let (_, bob) = account(&db, "bob", "viewer").await;
    let a = create_workspace(&db, &alice, "A").await;
    let b = create_workspace(&db, &bob, "B").await;
    let p = project(&db, &bob, b, "Private").await;
    let node = device(&db, b).await;
    let build = Uuid::new_v4();
    let job = Uuid::new_v4();
    let attempt = Uuid::new_v4();
    let artifact = Uuid::new_v4();
    let release = Uuid::new_v4();
    sql::execute(&mut db.pool.clone(),"WITH fixture_release AS (INSERT INTO releases(id,project_id,version) VALUES(gen_random_uuid(),$2,'0.0.0-test.'||replace($1::text,'-','')) RETURNING id,version) INSERT INTO builds(id,project_id,requested_ref,source_repository_url,status,release_id,release_version) VALUES($1,$2,'main','https://example.com/app.git','succeeded', (SELECT id FROM fixture_release),(SELECT version FROM fixture_release))",params![build,p]).await.unwrap();
    sql::execute(
        &mut db.pool.clone(),
        "INSERT INTO jobs(id,build_id,target,target_config) VALUES($1,$2,'app','{}')",
        params![job, build],
    )
    .await
    .unwrap();
    sql::execute(&mut db.pool.clone(),"INSERT INTO attempts(id,job_id,node_id,lease_token,lease_expires_at,status,command_id) VALUES($1,$2,$3,'private-lease',now(),'succeeded',$4)",params![attempt,job,node,Uuid::new_v4()]).await.unwrap();
    sql::execute(&mut db.pool.clone(),"INSERT INTO uploads(id,attempt_id,path,object_key,expected_size,expected_sha256,expires_at) VALUES($1,$2,'app','private/app',1,'hash',now())",params![artifact,attempt]).await.unwrap();
    sql::execute(&mut db.pool.clone(),"INSERT INTO artifacts(id,attempt_id,path,object_key,size,sha256) VALUES($1,$2,'app','private/app',1,'hash')",params![artifact,attempt]).await.unwrap();
    sql::execute(
        &mut db.pool.clone(),
        "INSERT INTO releases(id,project_id,version,notes) VALUES($1,$2,'1.0.0','private')",
        params![release, p],
    )
    .await
    .unwrap();
    for path in [
        format!("/builds/{build}"),
        format!("/builds/{build}/plans"),
        format!("/builds/{build}/events"),
        format!("/attempts/{attempt}/telemetry"),
        format!("/attempts/{attempt}/processes"),
        format!("/artifacts/{artifact}/download"),
        format!("/releases/{release}"),
    ] {
        assert_eq!(
            request(&db, &alice, Some(a), "GET", &path, json!({}))
                .await
                .0,
            StatusCode::FORBIDDEN,
            "{path}"
        );
    }
    for (method, path, body) in [
        ("POST", format!("/builds/{build}/cancel"), json!({})),
        ("POST", format!("/jobs/{job}/retry"), json!({})),
        (
            "PATCH",
            format!("/nodes/{node}/emissary-update"),
            json!({"release_id":null}),
        ),
    ] {
        assert!(
            [StatusCode::FORBIDDEN, StatusCode::NOT_FOUND]
                .contains(&request(&db, &alice, Some(a), method, &path, body).await.0),
            "{path}"
        );
    }
    for path in [
        "/builds",
        "/releases",
        "/artifacts",
        "/nodes",
        "/credentials",
        "/model-profiles",
        "/emissary-updates",
    ] {
        let (status, list) = request(&db, &alice, Some(a), "GET", path, json!({})).await;
        assert_eq!(status, StatusCode::OK, "{path}: {list}");
        assert_eq!(list, json!([]), "{path}");
    }
    let (_, invite) = request(
        &db,
        &alice,
        Some(a),
        "POST",
        "/workspace/invitations",
        json!({"role":"member"}),
    )
    .await;
    let id = Uuid::parse_str(invite["id"].as_str().unwrap()).unwrap();
    sql::execute(
        &mut db.pool.clone(),
        "UPDATE workspace_invitations SET expires_at=now()-interval '1 second' WHERE id=$1",
        params![id],
    )
    .await
    .unwrap();
    assert_eq!(
        request(
            &db,
            &bob,
            None,
            "POST",
            &format!("/invitations/{}/accept", invite["token"].as_str().unwrap()),
            json!({})
        )
        .await
        .0,
        StatusCode::CONFLICT
    );
    db.close().await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn source_and_plan_references_cannot_cross_workspace_boundaries() {
    let db = Database::new().await;
    let (_, alice) = account(&db, "alice", "viewer").await;
    let (_, bob) = account(&db, "bob", "viewer").await;
    let a = create_workspace(&db, &alice, "A").await;
    let b = create_workspace(&db, &bob, "B").await;
    let pa = project(&db, &alice, a, "A").await;
    let pb = project(&db, &bob, b, "B").await;
    let manifest = Uuid::new_v4();
    assert!(sql::execute(&mut db.pool.clone(),"INSERT INTO source_manifests(id,workspace_id,project_id,commit_sha,manifest,digest) VALUES($1,$2,$3,$4,'{}',$5)",params![manifest,b,pa,"0".repeat(40),"a".repeat(64)]).await.is_err());
    db.source(pb, manifest).await;
    let build = Uuid::new_v4();
    sql::execute(&mut db.pool.clone(), "WITH fixture_release AS (INSERT INTO releases(id,project_id,version) VALUES(gen_random_uuid(),$2,'0.0.0-test.'||replace($1::text,'-','')) RETURNING id,version) INSERT INTO builds(id,project_id,requested_ref,source_repository_url,release_id,release_version) VALUES($1,$2,'main','https://example.com/repo.git', (SELECT id FROM fixture_release),(SELECT version FROM fixture_release))", params![build,pa]).await.unwrap();
    assert!(
        sql::execute(
            &mut db.pool.clone(),
            "UPDATE builds SET source_manifest_id=$2 WHERE id=$1",
            params![build, manifest]
        )
        .await
        .is_err()
    );
    db.close().await;
}
