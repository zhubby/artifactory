//! [INPUT]: 依赖真实PostgreSQL、租户会话和跨租户资源引用。
//! [OUTPUT]: 验证镜像构建器、历史、制品与源码计划引用的租户隔离。
//! [POS]: 租户验收中的对象访问隔离回归。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;

async fn image_builder_executions(db: &Database, project: Uuid, count: i32) {
    let source = Uuid::new_v4();
    db.source(project, source).await;
    sql::execute(
        &mut db.pool.clone(),
        r#"WITH r AS (
            INSERT INTO releases(id,project_id,version) VALUES (gen_random_uuid(),$1,'1.0.0')
            RETURNING id,version
        ), b AS (
            INSERT INTO builds(id,project_id,requested_ref,source_repository_url,release_id,release_version)
            SELECT gen_random_uuid(),$1,'main','https://example.com/image.git',r.id,r.version FROM r
            RETURNING id
        ), j AS (
            INSERT INTO jobs(id,build_id,target,target_config)
            SELECT gen_random_uuid(),id,'app','{}' FROM b RETURNING id,tenant_id
        )
        INSERT INTO image_executions(id,tenant_id,project_id,job_id,source_manifest_id,operation,status,
            build_token_hash,publish_token_hash,task_envelope,spec,candidate_repository,destination_repository,tags,deadline_at)
        SELECT gen_random_uuid(),j.tenant_id,$1,j.id,$2,
            CASE WHEN n % 2 = 0 THEN 'build' ELSE 'publish' END,
            'succeeded','private-build','private-publish','private-task',
            '{"name":"app","pool":"image-pool","platforms":["linux/arm64"],"secrets":{"fixture":"private-ref"}}',
            'candidate','destination','{}',now() FROM j CROSS JOIN generate_series(1,$3::int) n"#,
        params![project, source, count],
    )
    .await
    .unwrap();
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn image_builders_scope_and_paginate_durable_execution_history() {
    let db = Database::new().await;
    let (owner_id, owner) = account(&db, "image-owner", "viewer").await;
    let (member_id, member) = account(&db, "image-member", "viewer").await;
    let (_, outsider) = account(&db, "image-outsider", "viewer").await;
    let a = tenant(&db, &owner, "Alpha images").await;
    let b = tenant(&db, &outsider, "Beta images").await;
    let visible = project(&db, &owner, a, "Visible images").await;
    let hidden = project(&db, &owner, a, "Hidden images").await;
    let foreign = project(&db, &outsider, b, "Foreign images").await;
    sql::execute(
        &mut db.pool.clone(),
        "INSERT INTO tenant_members(tenant_id,user_id,role) VALUES($1,$2,'member')",
        params![a, member_id],
    )
    .await
    .unwrap();
    sql::execute(
        &mut db.pool.clone(),
        "INSERT INTO project_members(tenant_id,project_id,user_id,role) VALUES($1,$2,$3,'viewer')",
        params![a, visible, member_id],
    )
    .await
    .unwrap();
    image_builder_executions(&db, visible, 22).await;
    image_builder_executions(&db, hidden, 1).await;
    image_builder_executions(&db, foreign, 1).await;

    let (status, first) = request(&db, &member, Some(a), "GET", "/image-builders", json!({})).await;
    assert_eq!(status, StatusCode::OK, "{first}");
    let first_items = first["items"].as_array().unwrap();
    assert_eq!(first_items.len(), 20);
    let cursor = first["next_before"].as_str().unwrap();
    let boundary: Uuid = first_items.last().unwrap()["id"]
        .as_str()
        .unwrap()
        .parse()
        .unwrap();
    sql::execute(
        &mut db.pool.clone(),
        "DELETE FROM image_executions WHERE id=$1",
        params![boundary],
    )
    .await
    .unwrap();
    let path = format!(
        "/image-builders?{}",
        url::form_urlencoded::Serializer::new(String::new())
            .append_pair("before", cursor)
            .finish()
    );
    let (status, second) = request(&db, &member, Some(a), "GET", &path, json!({})).await;
    assert_eq!(status, StatusCode::OK, "{second}");
    let second_items = second["items"].as_array().unwrap();
    assert_eq!(second_items.len(), 2);
    assert!(second["next_before"].is_null());
    for item in first_items.iter().chain(second_items) {
        assert_eq!(item["project_name"], "Visible images");
        assert_eq!(item["image_name"], "app");
        assert_eq!(item["pool"], "image-pool");
        assert_eq!(item["platforms"], json!(["linux/arm64"]));
        assert_eq!(item["status"], "succeeded");
        assert_eq!(item["build_number"], 1);
        assert!(item.get("tenant_id").is_none());
        assert!(item.get("image_build_uid").is_none());
        assert!(!item.to_string().contains("private-"));
    }
    let ids: std::collections::BTreeSet<_> = first_items
        .iter()
        .chain(second_items)
        .map(|item| item["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids.len(), 22);

    assert_eq!(
        request(&db, &member, Some(b), "GET", &path, json!({}))
            .await
            .0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        request(
            &db,
            &member,
            Some(a),
            "GET",
            "/image-builders?before=invalid",
            json!({})
        )
        .await
        .0,
        StatusCode::BAD_REQUEST
    );
    let token = "image-build-only-token";
    sql::execute(&mut db.pool.clone(),
        "INSERT INTO api_tokens(id,user_id,tenant_id,name,token_hash,project_ids,scopes,expires_at) VALUES(gen_random_uuid(),$1,$2,'Writer',$3,$4,ARRAY['build'],now()+interval '1 hour')",
        params![owner_id, a, crypto::hash(token), vec![visible]],
    ).await.unwrap();
    let response = api::router(db.state.clone())
        .oneshot(
            Request::builder()
                .uri("/api/v1/image-builders")
                .header("authorization", format!("Bearer {token}"))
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
async fn cross_tenant_history_artifacts_streams_and_operations_are_rejected() {
    let db = Database::new().await;
    let (_, alice) = account(&db, "alice", "viewer").await;
    let (_, bob) = account(&db, "bob", "viewer").await;
    let a = tenant(&db, &alice, "A").await;
    let b = tenant(&db, &bob, "B").await;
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
        "/tenant/invitations",
        json!({"role":"member"}),
    )
    .await;
    let id = Uuid::parse_str(invite["id"].as_str().unwrap()).unwrap();
    sql::execute(
        &mut db.pool.clone(),
        "UPDATE tenant_invitations SET expires_at=now()-interval '1 second' WHERE id=$1",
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
async fn source_and_plan_references_cannot_cross_tenant_boundaries() {
    let db = Database::new().await;
    let (_, alice) = account(&db, "alice", "viewer").await;
    let (_, bob) = account(&db, "bob", "viewer").await;
    let a = tenant(&db, &alice, "A").await;
    let b = tenant(&db, &bob, "B").await;
    let pa = project(&db, &alice, a, "A").await;
    let pb = project(&db, &bob, b, "B").await;
    let manifest = Uuid::new_v4();
    assert!(sql::execute(&mut db.pool.clone(),"INSERT INTO source_manifests(id,tenant_id,project_id,commit_sha,manifest,digest) VALUES($1,$2,$3,$4,'{}',$5)",params![manifest,b,pa,"0".repeat(40),"a".repeat(64)]).await.is_err());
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
