//! [INPUT]: 依赖账户令牌、工作空间成员、隔离 PostgreSQL 与仓库签名材料。
//! [OUTPUT]: 验证令牌实时鉴权、仓库兑换与旧令牌吊销迁移。
//! [POS]: 个人令牌的业务 HTTP、Registry 与升级验收。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};

pub(super) async fn bearer(
    db: &Database,
    secret: &str,
    workspace: Option<Uuid>,
    method: &str,
    path: &str,
    body: Value,
) -> axum::response::Response {
    let mut request = Request::builder()
        .method(method)
        .uri(format!("/api/v1{path}"))
        .header("authorization", format!("Bearer {secret}"))
        .header("content-type", "application/json");
    if let Some(workspace) = workspace {
        request = request.header("X-Artifactory-Workspace", workspace.to_string());
    }
    api::router(db.state.clone())
        .oneshot(request.body(Body::from(body.to_string())).unwrap())
        .await
        .unwrap()
}

async fn exchange(db: &Database, secret: &str, scopes: &[String]) -> (StatusCode, Value) {
    let mut url =
        reqwest::Url::parse("https://registry.example.test/api/v1/registry/token").unwrap();
    url.query_pairs_mut()
        .append_pair("service", "pat-test-registry")
        .extend_pairs(scopes.iter().map(|scope| ("scope", scope)));
    let basic = STANDARD.encode(format!("_token:{secret}"));
    let response = api::router(db.state.clone())
        .oneshot(
            Request::builder()
                .uri(&url[url::Position::BeforePath..])
                .header("authorization", format!("Basic {basic}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    let body = axum::body::to_bytes(response.into_body(), 64 * 1024)
        .await
        .unwrap();
    (status, serde_json::from_slice(&body).unwrap())
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL and openssl"]
async fn personal_tokens_exchange_only_for_authorized_formal_repositories() {
    // 配置只传给测试子进程，避免影响其他数据库用例。
    const CHILD: &str = "ARTIFACTORY_TEST_PERSONAL_REGISTRY";
    if let Some(cert_path) = std::env::var_os(CHILD) {
        assert_registry_exchange(std::path::Path::new(&cert_path)).await;
        return;
    }
    let directory = tempfile::tempdir().unwrap();
    let cert = directory.path().join("registry.crt");
    let output = std::process::Command::new("openssl")
        .current_dir(directory.path())
        .args([
            "req",
            "-x509",
            "-newkey",
            "rsa:2048",
            "-nodes",
            "-keyout",
            "registry.key",
            "-out",
            "registry.crt",
            "-days",
            "1",
            "-subj",
            "/CN=personal registry fixture",
        ])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let output = tokio::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "workspace_scope::personal_token_authorization::personal_tokens_exchange_only_for_authorized_formal_repositories", "--ignored", "--nocapture"])
        .env(CHILD, &cert)
        .env("ARTIFACTORY_IMAGE_NAMESPACE", "pat-test")
        .env("ARTIFACTORY_IMAGE_POOL", "pat-test")
        .env("ARTIFACTORY_REGISTRY_URL", "https://registry.example.test")
        .env("ARTIFACTORY_IMAGE_CONTROL_URL", "https://control.example.test")
        .env("ARTIFACTORY_REGISTRY_SERVICE", "pat-test-registry")
        .env("ARTIFACTORY_REGISTRY_ISSUER", "pat-test-control")
        .env("ARTIFACTORY_REGISTRY_SIGNING_KEY", directory.path().join("registry.key"))
        .env("ARTIFACTORY_REGISTRY_SIGNING_CERT", &cert)
        .kill_on_drop(true)
        .output();
    let output = tokio::time::timeout(std::time::Duration::from_secs(30), output)
        .await
        .unwrap()
        .unwrap();
    assert!(
        output.status.success(),
        "{}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
}

async fn assert_registry_exchange(cert: &std::path::Path) {
    let db = Database::new().await;
    let (_, owner) = account(&db, "registry-owner", "viewer").await;
    let (reader, cookie) = account(&db, "registry-reader", "viewer").await;
    let a = create_workspace(&db, &owner, "Registry A").await;
    let b = create_workspace(&db, &owner, "Registry B").await;
    let pa = project(&db, &owner, a, "Registry Reader").await;
    let pb = project(&db, &owner, b, "Registry Operator").await;
    for (workspace, project, role) in [(a, pa, "viewer"), (b, pb, "operator")] {
        assert_eq!(
            request(
                &db,
                &owner,
                Some(workspace),
                "POST",
                "/workspace/members",
                json!({"username":"registry-reader","role":"member"})
            )
            .await
            .0,
            StatusCode::OK
        );
        assert_eq!(
            request(
                &db,
                &owner,
                Some(workspace),
                "PUT",
                &format!("/projects/{project}/members/{reader}"),
                json!({"role":role})
            )
            .await
            .0,
            StatusCode::OK
        );
    }
    let (status, issued) = request(
        &db,
        &cookie,
        None,
        "POST",
        "/auth/tokens",
        json!({"name":"Registry pull","days":1}),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let secret = issued["token"].as_str().unwrap();
    let repo_a = format!("{a}/{pa}/images/app");
    let repo_b = format!("{b}/{pb}/images/app");
    let scopes = [
        format!("repository:{repo_a}:pull"),
        format!("repository:{repo_b}:pull"),
    ];
    let (status, jwt) = exchange(&db, secret, &scopes).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(jwt["expires_in"], 60);

    let public = std::process::Command::new("openssl")
        .args(["x509", "-in"])
        .arg(cert)
        .args(["-pubkey", "-noout"])
        .output()
        .unwrap();
    assert!(public.status.success());
    let key = jsonwebtoken::DecodingKey::from_rsa_pem(&public.stdout).unwrap();
    let mut validation = jsonwebtoken::Validation::new(jsonwebtoken::Algorithm::RS256);
    validation.set_audience(&["pat-test-registry"]);
    validation.set_issuer(&["pat-test-control"]);
    validation.leeway = 0;
    let jwt =
        jsonwebtoken::decode::<Value>(jwt["token"].as_str().unwrap(), &key, &validation).unwrap();
    assert_eq!(jwt.claims["sub"], reader.to_string());
    assert_eq!(
        jwt.claims["access"],
        json!([
            {"type":"repository","name":repo_a,"actions":["pull"]},
            {"type":"repository","name":repo_b,"actions":["pull"]},
        ])
    );

    assert_eq!(
        exchange(&db, secret, &[format!("repository:{repo_b}:push")])
            .await
            .0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        request(
            &db,
            &owner,
            Some(b),
            "DELETE",
            &format!("/projects/{pb}/members/{reader}"),
            Value::Null
        )
        .await
        .0,
        StatusCode::OK
    );
    let (status, denied) = exchange(&db, secret, &scopes).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert!(denied.get("token").is_none());
    assert_eq!(exchange(&db, secret, &scopes[..1]).await.0, StatusCode::OK);
    assert_eq!(
        request(
            &db,
            &cookie,
            None,
            "DELETE",
            &format!("/auth/tokens/{}", issued["id"].as_str().unwrap()),
            Value::Null
        )
        .await
        .0,
        StatusCode::OK
    );
    assert_eq!(
        exchange(&db, secret, &scopes[..1]).await.0,
        StatusCode::UNAUTHORIZED
    );
    db.close().await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn personal_tokens_follow_current_roles() {
    let db = Database::new().await;
    let (_, alice) = account(&db, "pat-http-a", "viewer").await;
    let (_, bob) = account(&db, "pat-http-b", "viewer").await;
    let (actor, cookie) = account(&db, "pat-http-user", "viewer").await;
    let a = create_workspace(&db, &alice, "Token Workspace A").await;
    let b = create_workspace(&db, &bob, "Token Workspace B").await;
    let pa = project(&db, &alice, a, "Reader Project").await;
    let pb = project(&db, &bob, b, "Operator Project").await;
    for (workspace, owner, project, role) in [(a, &alice, pa, "viewer"), (b, &bob, pb, "operator")]
    {
        assert_eq!(
            request(
                &db,
                owner,
                Some(workspace),
                "POST",
                "/workspace/members",
                json!({"username":"pat-http-user","role":"member"})
            )
            .await
            .0,
            StatusCode::OK
        );
        assert_eq!(
            request(
                &db,
                owner,
                Some(workspace),
                "PUT",
                &format!("/projects/{project}/members/{actor}"),
                json!({"role":role})
            )
            .await
            .0,
            StatusCode::OK
        );
    }
    let (status, issued) = request(
        &db,
        &cookie,
        None,
        "POST",
        "/auth/tokens",
        json!({"name":"Personal token","days":1}),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let secret = issued["token"].as_str().unwrap();
    let pa_path = format!("/projects/{pa}");
    let pb_path = format!("/projects/{pb}");
    let a_release = format!("{pa_path}/releases");
    let b_release = format!("{pb_path}/releases");
    for (workspace, method, path, input, status) in [
        (None, "GET", "/projects", json!({}), StatusCode::BAD_REQUEST),
        (Some(a), "GET", pa_path.as_str(), json!({}), StatusCode::OK),
        (Some(b), "GET", pb_path.as_str(), json!({}), StatusCode::OK),
        (
            Some(b),
            "GET",
            pa_path.as_str(),
            json!({}),
            StatusCode::FORBIDDEN,
        ),
        (
            Some(a),
            "POST",
            a_release.as_str(),
            json!({"version":"1.0.0"}),
            StatusCode::FORBIDDEN,
        ),
        (
            Some(b),
            "POST",
            b_release.as_str(),
            json!({"version":"1.0.0"}),
            StatusCode::OK,
        ),
    ] {
        assert_eq!(
            bearer(&db, secret, workspace, method, path, input)
                .await
                .status(),
            status,
            "{path}"
        );
    }
    for (workspace, owner, project, role) in [(a, &alice, pa, "operator"), (b, &bob, pb, "viewer")]
    {
        assert_eq!(
            request(
                &db,
                owner,
                Some(workspace),
                "PUT",
                &format!("/projects/{project}/members/{actor}"),
                json!({"role":role})
            )
            .await
            .0,
            StatusCode::OK
        );
    }
    for (workspace, path, status) in [
        (a, a_release.as_str(), StatusCode::OK),
        (b, b_release.as_str(), StatusCode::FORBIDDEN),
    ] {
        assert_eq!(
            bearer(
                &db,
                secret,
                Some(workspace),
                "POST",
                path,
                json!({"version":"1.0.1"})
            )
            .await
            .status(),
            status
        );
    }
    assert_eq!(
        request(
            &db,
            &alice,
            Some(a),
            "DELETE",
            &format!("/workspace/members/{actor}"),
            json!({})
        )
        .await
        .0,
        StatusCode::OK
    );
    assert_eq!(
        bearer(&db, secret, Some(a), "GET", &pa_path, json!({}))
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        request(
            &db,
            &bob,
            Some(b),
            "PATCH",
            &format!("/workspace/members/{actor}"),
            json!({"role":"admin"})
        )
        .await
        .0,
        StatusCode::OK
    );
    let node = device(&db, b).await;
    for (method, path, body) in [
        (
            "PATCH",
            pb_path.clone(),
            json!({"name":"Restricted","repository_url":"https://example.com/repo.git"}),
        ),
        (
            "GET",
            format!("/nodes/{node}/terminal-capabilities"),
            json!({}),
        ),
        ("GET", "/audit".into(), json!({})),
    ] {
        assert_eq!(
            bearer(&db, secret, Some(b), method, &path, body)
                .await
                .status(),
            StatusCode::FORBIDDEN,
            "{path}"
        );
    }
    assert_eq!(
        request(
            &db,
            &cookie,
            None,
            "DELETE",
            &format!("/auth/tokens/{}", issued["id"].as_str().unwrap()),
            json!({})
        )
        .await
        .0,
        StatusCode::OK
    );
    assert_eq!(
        bearer(&db, secret, Some(b), "GET", &pb_path, json!({}))
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    db.personal_token(actor, "expired-personal-token").await;
    sql::execute(&mut db.pool.clone(),
        "UPDATE personal_access_tokens SET created_at=now()-interval '2 hours',expires_at=now()-interval '1 hour' WHERE token_hash=$1",
        params![crypto::hash("expired-personal-token")]).await.unwrap();
    assert_eq!(
        bearer(
            &db,
            "expired-personal-token",
            Some(b),
            "GET",
            &pb_path,
            json!({})
        )
        .await
        .status(),
        StatusCode::UNAUTHORIZED
    );
    db.close().await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn personal_tokens_revoke_legacy_on_upgrade() {
    let migrations = &artifactory_control_plane::store::MIGRATIONS;
    let files = migrations.migrations();
    let old = files
        .iter()
        .position(|file| file.id() == 2026120903)
        .unwrap();
    let before = toasty::migration::MigrationSet::new(&files[..old]);
    let db = Database::initialize_with_migrations(&before).await;
    let (actor, owner) = account(&db, "legacy-pat", "viewer").await;
    let workspace = Uuid::new_v4();
    let project = Uuid::new_v4();
    let mut connection = db.pool.clone();
    let mut tx = connection.transaction().await.unwrap();
    sql::execute(&mut tx,
        "INSERT INTO tenants(id,name,owner_id,created_by,creation_key) VALUES($1,'Legacy Workspace',$2,$2,$1)",
        params![workspace,actor]).await.unwrap();
    sql::execute(
        &mut tx,
        "INSERT INTO tenant_members(tenant_id,user_id,role) VALUES($1,$2,'owner')",
        params![workspace, actor],
    )
    .await
    .unwrap();
    sql::execute(&mut tx,
        "INSERT INTO projects(id,tenant_id,name,repository_url) VALUES($1,$2,'Legacy Project','https://example.com/repository.git')",
        params![project,workspace]).await.unwrap();
    tx.commit().await.unwrap();
    db.personal_token(actor, "already-personal").await;
    for (secret, days, revoked) in [
        ("legacy-active", 1_i32, false),
        ("legacy-expired", -1, false),
        ("legacy-revoked", 1, true),
    ] {
        sql::execute(&mut db.pool.clone(),
            "INSERT INTO api_tokens(id,tenant_id,user_id,name,token_hash,project_ids,scopes,expires_at,revoked)
             VALUES(gen_random_uuid(),$1,$2,'Legacy',$3,ARRAY[$4::uuid],ARRAY['read'],now()+make_interval(days => $5::int),$6)",
            params![workspace,actor,crypto::hash(secret),project,days,revoked]).await.unwrap();
    }
    for _ in 0..2 {
        artifactory_database::migrate(&db.pool, migrations)
            .await
            .unwrap();
        let counts: (i64, i64) = sql::tuple(
            &mut db.pool.clone(),
            "SELECT count(*),count(*) FILTER (WHERE NOT revoked) FROM api_tokens WHERE user_id=$1",
            params![actor],
        )
        .await
        .unwrap();
        assert_eq!(counts, (3, 0));
        let revocations: i64 = sql::scalar(&mut db.pool.clone(),
            "SELECT count(*) FROM notification_events WHERE candidate_user_ids=ARRAY[$1::uuid] AND event_type='account.security.changed' AND payload->>'status'='token_revoked'",
            params![actor]).await.unwrap();
        assert_eq!(revocations, 2);
    }
    let result = sql::execute(
        &mut db.pool.clone(),
        "UPDATE api_tokens SET revoked=false WHERE user_id=$1",
        params![actor],
    )
    .await;
    assert!(result.is_err());
    assert_eq!(
        bearer(
            &db,
            "already-personal",
            Some(workspace),
            "GET",
            "/projects",
            json!({})
        )
        .await
        .status(),
        StatusCode::OK
    );
    assert_eq!(
        bearer(
            &db,
            "legacy-active",
            Some(workspace),
            "GET",
            "/projects",
            json!({})
        )
        .await
        .status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        request(
            &db,
            &owner,
            Some(workspace),
            "POST",
            "/tokens",
            json!({"name":"Legacy","project_ids":[project],"scopes":["read"],"days":1})
        )
        .await
        .0,
        StatusCode::NOT_FOUND
    );
    db.close().await;
}
