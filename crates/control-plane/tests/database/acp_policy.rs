//! [INPUT]: 依赖真实 PostgreSQL、浏览器会话与租户授权夹具。
//! [OUTPUT]: 验证双层策略默认值、授权、输入规范与条件更新。
//! [POS]: ACP 策略 HTTP 回归。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn acp_policy_settings_are_scoped_and_reject_stale_writes() {
    let db = Database::new().await;
    let (_, owner) = account(&db, "workspace-owner", "viewer").await;
    let (member_id, member) = account(&db, "project-admin", "viewer").await;
    let (_, outsider) = account(&db, "other-workspace-owner", "viewer").await;
    let workspace = tenant(&db, &owner, "First workspace").await;
    let other = tenant(&db, &outsider, "Second workspace").await;
    let project = project(&db, &owner, workspace, "Native builds").await;
    let project_path = format!("/projects/{project}/acp-policy");
    let workspace_path = "/tenant/acp-policy";
    sql::execute(
        &mut db.pool.clone(),
        "INSERT INTO tenant_members(tenant_id,user_id,role) VALUES($1,$2,'member')",
        params![workspace, member_id],
    )
    .await
    .unwrap();
    sql::execute(
        &mut db.pool.clone(),
        "INSERT INTO project_members(tenant_id,project_id,user_id,role) VALUES($1,$2,$3,'admin')",
        params![workspace, project, member_id],
    )
    .await
    .unwrap();

    let default_workspace = json!({"enabled":false,"model_origins":[]});
    let default_project = json!({"enabled":false,"adapter_priority":[]});
    assert_eq!(
        request(
            &db,
            &owner,
            Some(workspace),
            "GET",
            workspace_path,
            Value::Null
        )
        .await,
        (StatusCode::OK, default_workspace.clone()),
    );
    assert_eq!(
        request(
            &db,
            &member,
            Some(workspace),
            "GET",
            workspace_path,
            Value::Null
        )
        .await
        .0,
        StatusCode::FORBIDDEN,
    );
    assert_eq!(
        request(
            &db,
            &member,
            Some(workspace),
            "GET",
            &project_path,
            Value::Null
        )
        .await,
        (StatusCode::OK, default_project.clone()),
    );
    assert_eq!(
        request(
            &db,
            &outsider,
            Some(other),
            "GET",
            &project_path,
            Value::Null
        )
        .await
        .0,
        StatusCode::FORBIDDEN,
    );

    let enabled_workspace = json!({"enabled":true,"model_origins":["https://model.example"]});
    for origins in [
        json!([]),
        json!(["https://model.example/path"]),
        json!(["http://model.example"]),
    ] {
        let update =
            json!({"expected":default_workspace,"policy":{"enabled":true,"model_origins":origins}});
        assert_eq!(
            request(
                &db,
                &owner,
                Some(workspace),
                "PATCH",
                workspace_path,
                update
            )
            .await
            .0,
            StatusCode::BAD_REQUEST,
        );
    }
    let workspace_update = json!({"expected":default_workspace,"policy":enabled_workspace});
    assert_eq!(
        request(
            &db,
            &member,
            Some(workspace),
            "PATCH",
            workspace_path,
            workspace_update.clone()
        )
        .await
        .0,
        StatusCode::FORBIDDEN,
    );
    assert_eq!(
        request(
            &db,
            &owner,
            Some(workspace),
            "PATCH",
            workspace_path,
            workspace_update
        )
        .await,
        (StatusCode::OK, enabled_workspace),
    );

    let first_policy = json!({"enabled":true,"adapter_priority":["codex","pi"]});
    let second_policy = json!({"enabled":true,"adapter_priority":["pi","claude-code"]});
    let update = |policy: &Value| json!({"expected":default_project,"policy":policy});
    let first = request(
        &db,
        &member,
        Some(workspace),
        "PATCH",
        &project_path,
        update(&first_policy),
    );
    let second = request(
        &db,
        &owner,
        Some(workspace),
        "PATCH",
        &project_path,
        update(&second_policy),
    );
    let (first, second) = tokio::join!(first, second);
    let saved = match (first.0, second.0) {
        (StatusCode::OK, StatusCode::CONFLICT) => first_policy,
        (StatusCode::CONFLICT, StatusCode::OK) => second_policy,
        _ => panic!("expected one successful write and one stale write: {first:?} {second:?}"),
    };
    assert_eq!(
        request(
            &db,
            &owner,
            Some(workspace),
            "PATCH",
            &project_path,
            update(&saved)
        )
        .await,
        (StatusCode::OK, saved.clone()),
    );
    assert_eq!(
        request(
            &db,
            &member,
            Some(workspace),
            "GET",
            &project_path,
            Value::Null
        )
        .await,
        (StatusCode::OK, saved),
    );
    let audit_count: i64 = sql::scalar(
        &mut db.pool.clone(),
        "SELECT count(*) FROM audit_events WHERE tenant_id=$1 AND action='project_acp_policy_updated'",
        params![workspace],
    )
    .await
    .unwrap();
    assert_eq!(audit_count, 1);
    db.close().await;
}
