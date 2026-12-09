//! [INPUT]: 依赖隔离数据库、登录会话和账户令牌 API。
//! [OUTPUT]: 验证账户归属、明文投影、CSRF、输入和幂等吊销。
//! [POS]: 个人令牌管理的数据库验收。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn personal_tokens_are_account_owned() {
    let db = Database::new().await;
    let (_, alice) = account(&db, "pat-alice", "viewer").await;
    let (_, bob) = account(&db, "pat-bob", "viewer").await;
    let routes = api::router(db.state.clone());
    let response = routes
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/auth/tokens")
                .header("cookie", &alice)
                .header("content-type", "application/json")
                .header("x-artifactory-csrf", "1")
                .body(Body::from(r#"{"name":" CI ","days":30}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::CREATED);
    assert_eq!(response.headers()["cache-control"], "no-store");
    let body = axum::body::to_bytes(response.into_body(), 4096)
        .await
        .unwrap();
    let created: Value = serde_json::from_slice(&body).unwrap();
    let id = created["id"].as_str().unwrap();
    let secret = created["token"].as_str().unwrap();
    let path = format!("/auth/tokens/{id}");
    let (_, listed) = request(&db, &alice, None, "GET", "/auth/tokens", json!({})).await;
    assert_eq!(listed[0]["id"], id);
    assert_eq!(listed[0]["name"], "CI");
    assert_eq!(listed[0].as_object().unwrap().len(), 5);
    assert!(!listed.to_string().contains(secret));
    assert_eq!(
        request(&db, &bob, None, "GET", "/auth/tokens", json!({}))
            .await
            .1,
        json!([])
    );
    assert_eq!(
        request(&db, &bob, None, "DELETE", &path, json!({})).await.0,
        StatusCode::NOT_FOUND
    );

    for (method, path) in [("POST", "/auth/tokens"), ("DELETE", path.as_str())] {
        let response = routes
            .clone()
            .oneshot(
                Request::builder()
                    .method(method)
                    .uri(format!("/api/v1{path}"))
                    .header("cookie", &alice)
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"name":"CI","days":1}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
    }
    let response = routes
        .oneshot(
            Request::builder()
                .uri("/api/v1/auth/tokens")
                .header("authorization", format!("Bearer {secret}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::FORBIDDEN);

    for (body, expected) in [
        (json!({"name":"CI","days":0}), StatusCode::BAD_REQUEST),
        (json!({"name":"CI","days":366}), StatusCode::BAD_REQUEST),
        (
            json!({"name":"CI","days":1,"project_ids":[]}),
            StatusCode::UNPROCESSABLE_ENTITY,
        ),
    ] {
        assert_eq!(
            request(&db, &alice, None, "POST", "/auth/tokens", body)
                .await
                .0,
            expected
        );
    }
    let (first, second) = tokio::join!(
        request(&db, &alice, None, "DELETE", &path, json!({})),
        request(&db, &alice, None, "DELETE", &path, json!({})),
    );
    assert_eq!(first.0, StatusCode::OK);
    assert_eq!(second.0, StatusCode::OK);
    let audit: i64 = sql::scalar(
        &mut db.pool.clone(),
        "SELECT count(*) FROM audit_events WHERE resource_id=$1 AND action='api_token_revoked'",
        params![id],
    )
    .await
    .unwrap();
    let notifications: i64 = sql::scalar(&mut db.pool.clone(),
        "SELECT count(*) FROM notification_events WHERE aggregate_key=$1 AND payload->>'status'='token_revoked'",
        params![format!("account-token:{id}")]).await.unwrap();
    assert_eq!((audit, notifications), (1, 1));
    db.close().await;
}
