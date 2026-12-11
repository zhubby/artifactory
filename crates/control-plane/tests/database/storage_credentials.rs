//! [INPUT]: 依赖工作空间会话、隔离 PostgreSQL 与控制平面凭据接口。
//! [OUTPUT]: 验证对象存储凭据的工作空间权限、密钥轮换与停用。
//! [POS]: 覆盖 HTTP 响应、事务写入和持久化密文的回归验收。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn storage_credentials_require_admin_and_keep_material_private() {
    let db = Database::new().await;
    let (_, owner) = account(&db, "storage-owner", "viewer").await;
    let (_, outsider) = account(&db, "storage-outsider", "viewer").await;
    let (_, member) = account(&db, "storage-member", "viewer").await;
    let team = create_workspace(&db, &owner, "Storage team").await;
    let other = create_workspace(&db, &outsider, "Other team").await;
    let collection = "/storage-credentials";
    let input = json!({
        "name":"Primary storage",
        "endpoint":"https://s3.example.com/",
        "region":"us-east-1",
        "bucket":"build-output",
        "access_key_id":"access-fixture",
        "secret_access_key":"secret-fixture"
    });
    assert_eq!(
        request(
            &db,
            &owner,
            Some(team),
            "POST",
            "/workspace/members",
            json!({"username":"storage-member","role":"member"})
        )
        .await
        .0,
        StatusCode::OK
    );
    assert_eq!(
        request(&db, &member, Some(team), "POST", collection, input.clone())
            .await
            .0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        request(&db, &member, Some(team), "GET", collection, json!({}))
            .await
            .0,
        StatusCode::FORBIDDEN
    );
    let mut invalid = input.clone();
    invalid["endpoint"] = json!("https://embedded:password@s3.example.com");
    assert_eq!(
        request(&db, &owner, Some(team), "POST", collection, invalid)
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
    let (status, created) = request(&db, &owner, Some(team), "POST", collection, input).await;
    assert_eq!(status, StatusCode::OK, "{created}");
    let id: Uuid = serde_json::from_value(created["id"].clone()).unwrap();
    let path = format!("{collection}/{id}");
    assert_eq!(
        request(&db, &outsider, Some(other), "GET", collection, json!({})).await,
        (StatusCode::OK, json!([]))
    );
    assert_eq!(
        request(&db, &outsider, Some(other), "DELETE", &path, json!({}))
            .await
            .0,
        StatusCode::NOT_FOUND
    );
    let (_, listed) = request(&db, &owner, Some(team), "GET", collection, json!({})).await;
    assert_eq!(listed[0]["endpoint"], "https://s3.example.com");
    assert_eq!(listed[0]["enabled"], true);
    for record in [&created, &listed[0]] {
        assert!(record.get("access_key_id").is_none());
        assert!(record.get("secret_access_key").is_none());
        assert!(record.get("ciphertext").is_none());
    }
    let load_ciphertext = || async {
        sql::scalar::<Option<String>>(
            &mut db.pool.clone(),
            "SELECT ciphertext FROM storage_credentials WHERE id=$1",
            params![id],
        )
        .await
        .unwrap()
    };
    let original = load_ciphertext().await.unwrap();
    assert!(!original.contains("fixture"));
    let mut changes = json!({
        "name":"Renamed storage",
        "endpoint":"https://s3.example.com",
        "region":"us-east-1",
        "bucket":"build-output"
    });
    assert_eq!(
        request(&db, &owner, Some(team), "PATCH", &path, changes.clone())
            .await
            .0,
        StatusCode::OK
    );
    assert_eq!(load_ciphertext().await.as_deref(), Some(original.as_str()));
    changes["endpoint"] = json!("https://s3.example.net");
    assert_eq!(
        request(&db, &owner, Some(team), "PATCH", &path, changes.clone())
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
    changes["access_key_id"] = json!("new-access-fixture");
    assert_eq!(
        request(&db, &owner, Some(team), "PATCH", &path, changes.clone())
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
    changes["secret_access_key"] = json!("new-secret-fixture");
    assert_eq!(
        request(&db, &owner, Some(team), "PATCH", &path, changes.clone())
            .await
            .0,
        StatusCode::OK
    );
    let rotated = load_ciphertext().await.unwrap();
    assert_ne!(rotated, original);
    let material = crypto::open_context(
        &db.state.settings.master_key,
        &rotated,
        format!("storage-credential/{team}/{id}/https://s3.example.net").as_bytes(),
    )
    .unwrap();
    assert_eq!(
        serde_json::from_slice::<Value>(&material).unwrap(),
        json!({
            "access_key_id":"new-access-fixture",
            "secret_access_key":"new-secret-fixture"
        })
    );
    sql::execute(
        &mut db.pool.clone(),
        "UPDATE workspaces SET status='archived' WHERE id=$1",
        params![team],
    )
    .await
    .unwrap();
    assert_eq!(
        request(&db, &owner, Some(team), "GET", collection, json!({}))
            .await
            .0,
        StatusCode::OK
    );
    assert_eq!(
        request(&db, &owner, Some(team), "DELETE", &path, json!({}))
            .await
            .0,
        StatusCode::CONFLICT
    );
    sql::execute(
        &mut db.pool.clone(),
        "UPDATE workspaces SET status='active' WHERE id=$1",
        params![team],
    )
    .await
    .unwrap();
    assert_eq!(
        request(&db, &owner, Some(team), "DELETE", &path, json!({}))
            .await
            .0,
        StatusCode::OK
    );
    assert_eq!(load_ciphertext().await, None);
    let (_, listed) = request(&db, &owner, Some(team), "GET", collection, json!({})).await;
    assert_eq!(listed[0]["enabled"], false);
    assert_eq!(
        request(&db, &owner, Some(team), "PATCH", &path, changes)
            .await
            .0,
        StatusCode::CONFLICT
    );
    db.close().await;
}
