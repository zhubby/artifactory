//! [INPUT]: 依赖隔离 PostgreSQL、工作空间会话与资源授权。
//! [OUTPUT]: 验证直接 ID 授权、Git 与镜像凭据编辑、凭据删除和事务连接预算。
//! [POS]: 工作空间管理 HTTP 和存储回归。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn image_credential_edit_preserves_scope_and_rotates_both_credential_kinds() {
    let db = Database::new().await;
    let (_, owner) = account(&db, "image-credential-owner", "viewer").await;
    let team = create_workspace(&db, &owner, "Image team").await;
    let other_team = create_workspace(&db, &owner, "Other image team").await;
    let application = project(&db, &owner, team, "Application").await;
    let sibling = project(&db, &owner, team, "Sibling").await;
    let outside = project(&db, &owner, other_team, "Outside").await;
    let path = format!("/projects/{application}/image-credentials");
    let origin = "https://registry.example.com:5443";
    for (input, material, expected) in [
        (
            json!({"kind":"registry","name":"Registry","login":{"endpoint":origin,"username":"builder","password":"old-token"}}),
            json!({"kind":"registry","username":"publisher","password":"new-token"}),
            serde_json::to_vec(
                &json!({"endpoint":origin,"username":"publisher","password":"new-token"}),
            )
            .unwrap(),
        ),
        (
            json!({"kind":"secret","name":"Build secret","value":"old-value"}),
            json!({"kind":"secret","value":"new-value"}),
            b"new-value".to_vec(),
        ),
    ] {
        let (status, created) =
            request(&db, &owner, Some(team), "POST", &path, input.clone()).await;
        assert_eq!(status, StatusCode::OK, "{created}");
        let id: Uuid = serde_json::from_value(created["id"].clone()).unwrap();
        let detail = format!("{path}/{id}");
        let renamed = format!("{} renamed", input["name"].as_str().unwrap());
        let envelope = |mut pool: toasty::Db| async move {
            sql::scalar::<String>(
                &mut pool,
                "SELECT envelope FROM image_credentials WHERE id=$1",
                params![id],
            )
            .await
            .unwrap()
        };
        let original = envelope(db.pool.clone()).await;
        assert_eq!(
            request(
                &db,
                &owner,
                Some(team),
                "PUT",
                &detail,
                json!({"name":renamed})
            )
            .await
            .0,
            StatusCode::OK
        );
        assert_eq!(envelope(db.pool.clone()).await, original);
        for (scope, project) in [(team, sibling), (other_team, outside)] {
            let wrong = format!("/projects/{project}/image-credentials/{id}");
            assert_eq!(
                request(
                    &db,
                    &owner,
                    Some(scope),
                    "PUT",
                    &wrong,
                    json!({"name":"Wrong project"})
                )
                .await
                .0,
                StatusCode::NOT_FOUND
            );
        }
        let (status, result) = request(
            &db,
            &owner,
            Some(team),
            "PUT",
            &detail,
            json!({"name":renamed,"material":material}),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{result}");
        let updated = envelope(db.pool.clone()).await;
        let plaintext = crypto::open_context(
            &db.state.settings.master_key,
            &updated,
            format!("image-credential/{application}/{id}").as_bytes(),
        )
        .unwrap();
        if input["kind"] == "registry" {
            assert_eq!(
                serde_json::from_slice::<Value>(&plaintext).unwrap(),
                serde_json::from_slice::<Value>(&expected).unwrap()
            );
        } else {
            assert_eq!(plaintext, expected);
        }
        let (_, listed) = request(&db, &owner, Some(team), "GET", &path, json!({})).await;
        let public = listed
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["id"] == id.to_string())
            .unwrap();
        assert_eq!(public["name"], renamed);
        assert_eq!(public["kind"], input["kind"]);
        assert!(public.get("envelope").is_none());
        assert!(public.get("username").is_none());
        assert_eq!(
            request(&db, &owner, Some(team), "DELETE", &detail, json!({}))
                .await
                .0,
            StatusCode::OK
        );
        assert_eq!(
            request(
                &db,
                &owner,
                Some(team),
                "PUT",
                &detail,
                json!({"name":"Disabled"})
            )
            .await
            .0,
            StatusCode::NOT_FOUND
        );
    }
    db.close().await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn git_credential_deletion_checks_permissions_and_references() {
    let db = Database::new().await;
    let (actor, owner) = account(&db, "credential-owner", "viewer").await;
    let (_, outsider) = account(&db, "credential-outsider", "viewer").await;
    let (_, member) = account(&db, "credential-member", "viewer").await;
    let team = create_workspace(&db, &owner, "Credential team").await;
    let other = create_workspace(&db, &outsider, "Other team").await;
    let project = project(&db, &owner, team, "Application").await;
    let (status, credential) = request(
        &db,
        &owner,
        Some(team),
        "POST",
        "/credentials",
        json!({"name":"Read-only Git","kind":"https","secret":"fixture-secret"}),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{credential}");
    let id: Uuid = serde_json::from_value(credential["id"].clone()).unwrap();
    let path = format!("/credentials/{id}");
    assert_eq!(
        request(
            &db,
            &owner,
            Some(team),
            "POST",
            "/workspace/members",
            json!({"username":"credential-member","role":"member"})
        )
        .await
        .0,
        StatusCode::OK
    );
    assert_eq!(
        request(&db, &member, Some(team), "DELETE", &path, json!({}))
            .await
            .0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        request(&db, &outsider, Some(other), "DELETE", &path, json!({}))
            .await
            .0,
        StatusCode::NOT_FOUND
    );

    let bindings =
        json!([{"repository_url":"https://example.com/dependency.git","credential_id":id}]);
    sql::execute(
        &mut db.pool.clone(),
        "UPDATE projects SET source_credentials=$2 WHERE id=$1",
        params![project, &bindings],
    )
    .await
    .unwrap();
    assert_eq!(
        request(&db, &owner, Some(team), "DELETE", &path, json!({}))
            .await
            .0,
        StatusCode::CONFLICT
    );
    let task = Uuid::new_v4();
    sql::execute(&mut db.pool.clone(),
        "INSERT INTO source_tasks(id,workspace_id,project_id,purpose,repository_url,reference,bindings,deadline_at)
         VALUES($1,$2,$3,'refs','https://example.com/repository.git','HEAD',$4,now()+interval '30 seconds')",
        params![task, team, project, bindings]).await.unwrap();
    sql::execute(
        &mut db.pool.clone(),
        "UPDATE projects SET source_credentials='[]' WHERE id=$1",
        params![project],
    )
    .await
    .unwrap();
    assert_eq!(
        request(&db, &owner, Some(team), "DELETE", &path, json!({}))
            .await
            .0,
        StatusCode::CONFLICT
    );
    sql::execute(
        &mut db.pool.clone(),
        "DELETE FROM source_tasks WHERE id=$1",
        params![task],
    )
    .await
    .unwrap();

    assert_eq!(
        request(&db, &owner, Some(team), "DELETE", &path, json!({})).await,
        (StatusCode::OK, json!({"ok":true}))
    );
    assert_eq!(
        request(&db, &owner, Some(team), "DELETE", &path, json!({}))
            .await
            .0,
        StatusCode::NOT_FOUND
    );
    let audits: Vec<Value> = sql::scalars(&mut db.pool.clone(),
        "SELECT details FROM audit_events WHERE workspace_id=$1 AND actor=$2 AND action='credential_deleted' AND resource_id=$3",
        params![team, actor.to_string(), id.to_string()]).await.unwrap();
    assert_eq!(audits, vec![json!({"name":"Read-only Git"})]);
    db.close().await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn git_credential_origin_is_workspace_scoped_and_registered_once() {
    let db = Database::new().await;
    let (_, owner) = account(&db, "origin-owner", "viewer").await;
    let (_, outsider) = account(&db, "origin-outsider", "viewer").await;
    let (_, member) = account(&db, "origin-member", "viewer").await;
    let team = create_workspace(&db, &owner, "Credential team").await;
    let other = create_workspace(&db, &outsider, "Other team").await;
    let credential = json!({"name":"Existing Git","kind":"https","secret":"fixture-secret"});
    let (status, created) = request(
        &db,
        &owner,
        Some(team),
        "POST",
        "/credentials",
        credential.clone(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{created}");
    let id = created["id"].as_str().unwrap();
    let path = format!("/credentials/{id}");
    let (_, listed_before) =
        request(&db, &owner, Some(team), "GET", "/credentials", json!({})).await;
    assert_eq!(listed_before[0]["source_origin"], Value::Null);
    assert_eq!(
        request(
            &db,
            &owner,
            Some(team),
            "POST",
            "/workspace/members",
            json!({"username":"origin-member","role":"member"})
        )
        .await
        .0,
        StatusCode::OK
    );
    let origin = json!({"source_origin":"https://git.example.com"});
    for (session, workspace, expected) in [
        (&member, team, StatusCode::FORBIDDEN),
        (&outsider, other, StatusCode::NOT_FOUND),
    ] {
        assert_eq!(
            request(
                &db,
                session,
                Some(workspace),
                "PATCH",
                &path,
                origin.clone()
            )
            .await
            .0,
            expected
        );
    }
    for value in [
        "http://git.example.com",
        "https://git.example.com/team/private.git",
    ] {
        let invalid = json!({"source_origin": value});
        assert_eq!(
            request(&db, &owner, Some(team), "PATCH", &path, invalid)
                .await
                .0,
            StatusCode::BAD_REQUEST
        );
    }
    for value in ["https://git.example.com", "https://git.example.com:443"] {
        assert_eq!(
            request(
                &db,
                &owner,
                Some(team),
                "PATCH",
                &path,
                json!({"source_origin":value})
            )
            .await,
            (StatusCode::OK, origin.clone())
        );
    }
    assert_eq!(
        request(
            &db,
            &owner,
            Some(team),
            "PATCH",
            &path,
            json!({"source_origin":"https://other.example.com"})
        )
        .await
        .0,
        StatusCode::CONFLICT
    );
    let (_, listed) = request(&db, &owner, Some(team), "GET", "/credentials", json!({})).await;
    assert_eq!(listed[0]["source_origin"], origin["source_origin"]);
    assert!(!listed.to_string().contains("fixture-secret"));
    assert!(listed[0].get("ciphertext").is_none());

    let mut scoped_credential = credential;
    scoped_credential["name"] = json!("New Git");
    scoped_credential["source_origin"] = json!("https://git.example.com:443");
    let (status, created) = request(
        &db,
        &owner,
        Some(team),
        "POST",
        "/credentials",
        scoped_credential,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{created}");
    let (_, listed) = request(&db, &owner, Some(team), "GET", "/credentials", json!({})).await;
    let new = listed
        .as_array()
        .unwrap()
        .iter()
        .find(|value| value["id"] == created["id"])
        .unwrap();
    assert_eq!(new["source_origin"], origin["source_origin"]);
    let audit_count: i64 = sql::scalar(
        &mut db.pool.clone(),
        "SELECT count(*) FROM audit_events WHERE workspace_id=$1 AND action='credential_origin_registered' AND resource_id=$2",
        params![team, id],
    )
    .await
    .unwrap();
    assert_eq!(audit_count, 1);
    db.close().await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn git_credential_edit_preserves_bindings_and_rotates_material() {
    let db = Database::new().await;
    let (actor, owner) = account(&db, "edit-owner", "viewer").await;
    let (_, member) = account(&db, "edit-member", "viewer").await;
    let team = create_workspace(&db, &owner, "Credential team").await;
    let other = create_workspace(&db, &owner, "Other team").await;
    let application = project(&db, &owner, team, "Application").await;
    assert_eq!(
        request(
            &db,
            &owner,
            Some(team),
            "POST",
            "/workspace/members",
            json!({"username":"edit-member","role":"member"}),
        )
        .await
        .0,
        StatusCode::OK
    );
    let (status, created) = request(
        &db,
        &owner,
        Some(team),
        "POST",
        "/credentials",
        json!({"name":"Existing Git","kind":"https","username":"old-user","secret":"old-token","source_origin":"https://git.example.com"}),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{created}");
    let id: Uuid = serde_json::from_value(created["id"].clone()).unwrap();
    let path = format!("/credentials/{id}");
    let bindings = json!([{"credential_id":id}]);
    sql::execute(
        &mut db.pool.clone(),
        "UPDATE projects SET source_credentials=$2 WHERE id=$1",
        params![application, &bindings],
    )
    .await
    .unwrap();

    let rename =
        json!({"name":"Renamed Git","kind":"https","source_origin":"https://git.example.com:443"});
    for (session, workspace, expected) in [
        (&member, team, StatusCode::FORBIDDEN),
        (&owner, other, StatusCode::NOT_FOUND),
        (&owner, team, StatusCode::OK),
    ] {
        let (status, body) =
            request(&db, session, Some(workspace), "PUT", &path, rename.clone()).await;
        assert_eq!(status, expected, "{body}");
    }
    let ciphertext = |db: &Database| {
        let mut pool = db.pool.clone();
        async move {
            sql::scalar::<String>(
                &mut pool,
                "SELECT ciphertext FROM credentials WHERE id=$1",
                params![id],
            )
            .await
            .unwrap()
        }
    };
    let before_rotation = ciphertext(&db).await;
    let stored = |encrypted: &str| -> artifactory_control_plane::source::GitCredential {
        serde_json::from_slice(&crypto::open(&db.state.settings.master_key, encrypted).unwrap())
            .unwrap()
    };
    let previous = stored(&before_rotation);
    assert_eq!(previous.secret, "old-token");
    assert_eq!(previous.username, "old-user");

    let mut rotate = rename;
    rotate["secret"] = json!("rotated-token");
    assert_eq!(
        request(&db, &owner, Some(team), "PUT", &path, rotate).await,
        (StatusCode::OK, json!({"ok":true}))
    );
    let rotated_ciphertext = ciphertext(&db).await;
    let rotated = stored(&rotated_ciphertext);
    assert_eq!(rotated.secret, "rotated-token");
    assert_eq!(rotated.username, "old-user");

    let mut move_origin =
        json!({"name":"Renamed Git","kind":"https","source_origin":"https://new.example.com"});
    let (status, error) = request(&db, &owner, Some(team), "PUT", &path, move_origin.clone()).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{error}");
    assert_eq!(
        error["error"],
        "Git credential secret is required when changing the source origin or authentication method"
    );
    assert_eq!(ciphertext(&db).await, rotated_ciphertext);
    move_origin["secret"] = json!("new-token");
    assert_eq!(
        request(&db, &owner, Some(team), "PUT", &path, move_origin).await,
        (StatusCode::OK, json!({"ok":true}))
    );
    let moved = stored(&ciphertext(&db).await);
    assert_eq!(moved.secret, "new-token");
    assert!(moved.username.is_empty());

    let (_, listed) = request(&db, &owner, Some(team), "GET", "/credentials", json!({})).await;
    assert_eq!(listed[0]["id"], id.to_string());
    assert_eq!(listed[0]["name"], "Renamed Git");
    assert_eq!(listed[0]["source_origin"], "https://new.example.com");
    for private_field in ["ciphertext", "username", "secret", "known_hosts"] {
        assert!(listed[0].get(private_field).is_none());
    }
    let saved_bindings: Value = sql::scalar(
        &mut db.pool.clone(),
        "SELECT source_credentials FROM projects WHERE id=$1",
        params![application],
    )
    .await
    .unwrap();
    assert_eq!(saved_bindings, bindings);
    let audits: Vec<Value> = sql::scalars(
        &mut db.pool.clone(),
        "SELECT details FROM audit_events WHERE workspace_id=$1 AND actor=$2 AND action='credential_updated' AND resource_id=$3 ORDER BY id",
        params![team, actor.to_string(), id.to_string()],
    )
    .await
    .unwrap();
    assert_eq!(
        audits,
        vec![
            json!({"source_origin":"https://git.example.com","material_replaced":false}),
            json!({"source_origin":"https://git.example.com","material_replaced":true}),
            json!({"source_origin":"https://new.example.com","material_replaced":true}),
        ]
    );
    db.close().await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn project_credentials_can_be_selected_without_a_source_origin() {
    let db = Database::new().await;
    let (_, owner) = account(&db, "selection-owner", "viewer").await;
    let team = create_workspace(&db, &owner, "Selection team").await;
    let other = create_workspace(&db, &owner, "Other team").await;
    let mut selected = Vec::new();
    for (workspace, name) in [(team, "First"), (team, "Second"), (other, "Other")] {
        let (status, created) = request(
            &db,
            &owner,
            Some(workspace),
            "POST",
            "/credentials",
            json!({"name":name,"kind":"https","secret":"fixture-secret"}),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{created}");
        selected.push(json!({"credential_id":created["id"]}));
    }
    let mut input = json!({
        "name":"Application",
        "repository_url":"https://git.example.com/app.git",
        "source_credentials":selected[..2],
    });
    let (status, created) =
        request(&db, &owner, Some(team), "POST", "/projects", input.clone()).await;
    assert_eq!(status, StatusCode::OK, "{created}");
    let path = format!("/projects/{}", created["id"].as_str().unwrap());
    let (status, detail) = request(&db, &owner, Some(team), "GET", &path, json!({})).await;
    assert_eq!(status, StatusCode::OK, "{detail}");
    assert_eq!(detail["source_credentials"], input["source_credentials"]);

    input["source_credentials"] = json!(selected[1..]);
    assert_eq!(
        request(&db, &owner, Some(team), "PATCH", &path, input.clone())
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
    input["source_credentials"] = json!(selected[1..2]);
    assert_eq!(
        request(&db, &owner, Some(team), "PATCH", &path, input.clone())
            .await
            .0,
        StatusCode::OK
    );
    let (status, detail) = request(&db, &owner, Some(team), "GET", &path, json!({})).await;
    assert_eq!(status, StatusCode::OK, "{detail}");
    assert_eq!(detail["source_credentials"], input["source_credentials"]);
    db.close().await;
}

fn encoded_id(id: Uuid) -> String {
    let value = id.to_string();
    format!("%{:02X}{}", value.as_bytes()[0], &value[1..])
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn encoded_resource_ids_keep_workspace_and_project_authorization() {
    let db = Database::new().await;
    let (_, alice) = account(&db, "alice", "viewer").await;
    let (_, bob) = account(&db, "bob", "viewer").await;
    let (_, reader) = account(&db, "reader", "viewer").await;
    let a = create_workspace(&db, &alice, "A").await;
    let b = create_workspace(&db, &bob, "B").await;
    let own_node = device(&db, a).await;
    let other_node = device(&db, b).await;
    assert_eq!(
        request(
            &db,
            &alice,
            Some(a),
            "POST",
            "/workspace/members",
            json!({"username":"reader","role":"member"})
        )
        .await
        .0,
        StatusCode::OK
    );
    let profile = json!({"name":"Protected model","api":"openai-responses",
        "base_url":"https://example.com/v1","model":"protected","api_key":"dummy-review-key"});
    let (status, value) = request(
        &db,
        &bob,
        Some(b),
        "POST",
        "/model-profiles",
        profile.clone(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{value}");
    let model = Uuid::parse_str(value["id"].as_str().unwrap()).unwrap();
    let mut checks = Vec::new();
    for node in [other_node.to_string(), encoded_id(other_node)] {
        let path = format!("/nodes/{node}/metadata");
        checks.push((
            path.clone(),
            request(&db, &alice, Some(a), "GET", &path, json!({}))
                .await
                .0,
            StatusCode::NOT_FOUND,
        ));
    }
    for node in [own_node.to_string(), encoded_id(own_node)] {
        let path = format!("/nodes/{node}/metadata");
        checks.push((
            path.clone(),
            request(&db, &reader, Some(a), "GET", &path, json!({}))
                .await
                .0,
            StatusCode::FORBIDDEN,
        ));
    }
    for id in [model.to_string(), encoded_id(model)] {
        let path = format!("/model-profiles/{id}");
        checks.push((
            path.clone(),
            request(&db, &alice, Some(a), "PATCH", &path, profile.clone())
                .await
                .0,
            StatusCode::NOT_FOUND,
        ));
    }
    let own_path = format!("/nodes/{}/metadata", encoded_id(own_node));
    checks.push((
        own_path.clone(),
        request(&db, &alice, Some(a), "GET", &own_path, json!({}))
            .await
            .0,
        StatusCode::OK,
    ));
    let own_model = format!("/model-profiles/{}", encoded_id(model));
    checks.push((
        own_model.clone(),
        request(&db, &bob, Some(b), "PATCH", &own_model, profile)
            .await
            .0,
        StatusCode::OK,
    ));
    db.close().await;
    for (path, actual, expected) in checks {
        assert_eq!(
            actual, expected,
            "authorization must use the decoded ID: {path}"
        );
    }
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn project_administrators_cannot_redirect_an_existing_credential() {
    let db = Database::new().await;
    let (_, owner) = account(&db, "owner", "viewer").await;
    let (member_id, member) = account(&db, "member", "viewer").await;
    let workspace = create_workspace(&db, &owner, "Team").await;
    assert_eq!(
        request(
            &db,
            &owner,
            Some(workspace),
            "POST",
            "/workspace/members",
            json!({"username":"member","role":"member"})
        )
        .await
        .0,
        StatusCode::OK
    );
    let (status, value) = request(&db, &owner, Some(workspace), "POST", "/credentials",
        json!({"name":"Root HTTPS","kind":"https","username":"review","secret":"dummy-review-value"})).await;
    assert_eq!(status, StatusCode::OK, "{value}");
    let credential = value["id"].clone();
    let input = json!({"name":"Protected project","repository_url":"https://example.com/approved.git",
        "credential_id":credential});
    let (status, value) = request(
        &db,
        &owner,
        Some(workspace),
        "POST",
        "/projects",
        input.clone(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{value}");
    let id = value["id"].as_str().unwrap();
    assert_eq!(
        request(
            &db,
            &owner,
            Some(workspace),
            "PUT",
            &format!("/projects/{id}/members/{member_id}"),
            json!({"role":"admin"})
        )
        .await
        .0,
        StatusCode::OK
    );
    let path = format!("/projects/{id}");
    let mut renamed = input.clone();
    renamed["name"] = json!("Renamed project");
    let allowed = request(
        &db,
        &member,
        Some(workspace),
        "PATCH",
        &path,
        renamed.clone(),
    )
    .await
    .0;
    let mut redirected = renamed;
    redirected["repository_url"] = json!("https://review-destination.invalid/repo.git");
    let denied = request(
        &db,
        &member,
        Some(workspace),
        "PATCH",
        &path,
        redirected.clone(),
    )
    .await
    .0;
    let (_, unchanged) = request(&db, &owner, Some(workspace), "GET", &path, json!({})).await;
    let owner_update = request(&db, &owner, Some(workspace), "PATCH", &path, redirected)
        .await
        .0;
    let public = project(&db, &owner, workspace, "No credential").await;
    assert_eq!(
        request(
            &db,
            &owner,
            Some(workspace),
            "PUT",
            &format!("/projects/{public}/members/{member_id}"),
            json!({"role":"admin"})
        )
        .await
        .0,
        StatusCode::OK
    );
    let public_update = request(
        &db,
        &member,
        Some(workspace),
        "PATCH",
        &format!("/projects/{public}"),
        json!({"name":"No credential","repository_url":"https://example.com/new-public.git"}),
    )
    .await
    .0;
    db.close().await;
    assert_eq!(
        allowed,
        StatusCode::OK,
        "project configuration remains editable"
    );
    assert_eq!(
        denied,
        StatusCode::FORBIDDEN,
        "credential destination requires workspace authorization"
    );
    assert_eq!(unchanged["repository_url"], input["repository_url"]);
    assert_eq!(unchanged["credential_id"], credential);
    assert_eq!(owner_update, StatusCode::OK);
    assert_eq!(public_update, StatusCode::OK);
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn project_resource_validation_reuses_the_transaction_connection() {
    use artifactory_control_plane::{
        auth::Auth,
        store::{ControlStore, ProjectInput},
    };
    use std::time::Duration;

    let db = Database::new().await;
    let (user, cookie) = account(&db, "owner", "viewer").await;
    let workspace = create_workspace(&db, &cookie, "Connection budget").await;
    let (_, credential) = request(
        &db,
        &cookie,
        Some(workspace),
        "POST",
        "/credentials",
        json!({"name":"Source credential","kind":"https","secret":"dummy-review-value"}),
    )
    .await;
    let (_, model) = request(
        &db,
        &cookie,
        Some(workspace),
        "POST",
        "/model-profiles",
        json!({"name":"Model","api":"openai-responses","base_url":"https://example.com/v1",
            "model":"review","api_key":"dummy-review-key"}),
    )
    .await;
    let input = json!({"name":"Before","repository_url":"https://example.com/root.git",
        "credential_id":credential["id"],"model_profile_id":model["id"],
        "source_credentials":[{"repository_url":"https://example.com/sub.git","credential_id":credential["id"]}]});
    let (status, value) = request(
        &db,
        &cookie,
        Some(workspace),
        "POST",
        "/projects",
        input.clone(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{value}");
    let id = Uuid::parse_str(value["id"].as_str().unwrap()).unwrap();
    let mut auth = Auth::scoped(
        user,
        "admin",
        vec![id],
        artifactory_control_plane::auth::CredentialKind::Session,
    );
    auth.workspace_id = workspace;
    db.state
        .store
        .authorize_workspace(&mut auth, workspace)
        .await
        .unwrap();
    // One remaining connection must suffice even when other requests occupy the budget.
    let pool = connect(
        &db.state.settings.database_url,
        artifactory_control_plane::store::models(),
        PoolSettings::new(1).timeout(Duration::from_millis(500)),
    )
    .await
    .unwrap();
    let control = ControlStore::new(pool).for_auth(&auth);
    let mut changed = input;
    changed["name"] = json!("After");
    let input: ProjectInput = serde_json::from_value(changed).unwrap();
    let result =
        tokio::time::timeout(Duration::from_secs(3), control.update_project(id, &input)).await;
    let (_, current) = request(
        &db,
        &cookie,
        Some(workspace),
        "GET",
        &format!("/projects/{id}"),
        json!({}),
    )
    .await;
    drop(control);
    db.close().await;
    result
        .expect("update must not wait for another pool connection")
        .expect("valid resources use the existing transaction");
    assert_eq!(current["name"], "After");
}
