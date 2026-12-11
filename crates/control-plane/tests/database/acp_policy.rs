//! [INPUT]: 依赖真实 PostgreSQL、浏览器会话与工作空间授权夹具。
//! [OUTPUT]: 验证设备开关授权、撤权和策略兼容写入。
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
    let workspace = create_workspace(&db, &owner, "First workspace").await;
    let other = create_workspace(&db, &outsider, "Second workspace").await;
    let project = project(&db, &owner, workspace, "Native builds").await;
    let project_path = format!("/projects/{project}/acp-policy");
    let workspace_path = "/workspace/acp-policy";
    sql::execute(
        &mut db.pool.clone(),
        "INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,'member')",
        params![workspace, member_id],
    )
    .await
    .unwrap();
    sql::execute(
        &mut db.pool.clone(),
        "INSERT INTO project_members(workspace_id,project_id,user_id,role) VALUES($1,$2,$3,'admin')",
        params![workspace, project, member_id],
    )
    .await
    .unwrap();

    sql::execute(
        &mut db.pool.clone(),
        "UPDATE workspaces SET acp_policy='{\"enabled\":true}' WHERE id=$1",
        params![workspace],
    )
    .await
    .unwrap();
    sql::execute(
        &mut db.pool.clone(),
        "UPDATE projects SET acp_policy='{\"enabled\":true}' WHERE id=$1",
        params![project],
    )
    .await
    .unwrap();
    let default_workspace = json!({"model_origins":[]});
    let default_project = json!({"adapter_priority":[]});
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

    let workspace_policy = json!({"model_origins":["https://model.example"]});
    for origins in [
        json!(["https://model.example/path"]),
        json!(["http://model.example"]),
    ] {
        let update = json!({"expected":default_workspace,"policy":{"model_origins":origins}});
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
    let workspace_update = json!({
        "expected":{"enabled":true,"model_origins":[]},
        "policy":{"enabled":false,"model_origins":["https://model.example"]},
    });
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
        (StatusCode::OK, workspace_policy),
    );

    let first_policy = json!({"adapter_priority":["codex","pi"]});
    let second_policy = json!({"adapter_priority":["pi","claude-code"]});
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
        "SELECT count(*) FROM audit_events WHERE workspace_id=$1 AND action='project_acp_policy_updated'",
        params![workspace],
    )
    .await
    .unwrap();
    assert_eq!(audit_count, 1);
    db.close().await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn device_acp_policy_is_scoped_and_cancels_work_when_disabled() {
    let db = Database::new().await;
    let (_, owner) = account(&db, "device-owner", "viewer").await;
    let (member_id, member) = account(&db, "device-project-admin", "viewer").await;
    let workspace = create_workspace(&db, &owner, "Device workspace").await;
    let other = create_workspace(&db, &owner, "Other device workspace").await;
    let project = project(&db, &owner, workspace, "Native devices").await;
    let node = device(&db, workspace).await;
    let queued_node = device(&db, workspace).await;
    let foreign = device(&db, other).await;
    let path = format!("/nodes/{node}/acp-policy");
    let queued_path = format!("/nodes/{queued_node}/acp-policy");
    sql::execute(
        &mut db.pool.clone(),
        "INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,'member')",
        params![workspace, member_id],
    )
    .await
    .unwrap();
    sql::execute(
        &mut db.pool.clone(),
        "INSERT INTO project_members(workspace_id,project_id,user_id,role) VALUES($1,$2,$3,'admin')",
        params![workspace, project, member_id],
    )
    .await
    .unwrap();

    let (status, nodes) = request(&db, &owner, Some(workspace), "GET", "/nodes", Value::Null).await;
    assert_eq!(status, StatusCode::OK, "{nodes}");
    assert_eq!(nodes.as_array().unwrap().len(), 2);
    assert!(
        nodes
            .as_array()
            .unwrap()
            .iter()
            .all(|entry| entry["acp_enabled"] == false)
    );
    let enable = json!({"enabled":true});
    assert_eq!(
        request(
            &db,
            &member,
            Some(workspace),
            "PATCH",
            &path,
            enable.clone()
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
            &format!("/nodes/{foreign}/acp-policy"),
            enable.clone(),
        )
        .await
        .0,
        StatusCode::NOT_FOUND,
    );
    for device_path in [&path, &path, &queued_path] {
        assert_eq!(
            request(
                &db,
                &owner,
                Some(workspace),
                "PATCH",
                device_path,
                enable.clone()
            )
            .await,
            (StatusCode::OK, enable.clone()),
        );
    }
    let (status, nodes) = request(&db, &owner, Some(workspace), "GET", "/nodes", Value::Null).await;
    assert_eq!(status, StatusCode::OK, "{nodes}");
    assert!(
        nodes
            .as_array()
            .unwrap()
            .iter()
            .all(|entry| entry["acp_enabled"] == true)
    );

    let running = Uuid::new_v4();
    let queued = Uuid::new_v4();
    sql::execute(
        &mut db.pool.clone(),
        "WITH release AS (
             INSERT INTO releases(id,project_id,version) VALUES(gen_random_uuid(),$1,'1.0.0')
             RETURNING id,version
         ), build AS (
             INSERT INTO builds(id,project_id,requested_ref,status,source_repository_url,release_id,release_version)
             SELECT gen_random_uuid(),$1,'main','planning','https://example.com/repo.git',id,version FROM release
             RETURNING id
         ), run AS (
             INSERT INTO planning_runs(id,build_id,purpose,model_config)
             SELECT gen_random_uuid(),id,'initial','{}' FROM build RETURNING id,build_id
         )
         INSERT INTO acp_diagnostic_tasks(
             id,workspace_id,run_id,build_id,node_id,startup_id,control_session,grant_id,
             generation,execution_uid,request_id,request_digest,adapter_id,source_digest,input_digest,
             input_ciphertext,state,preflight_target,deadline_ms,expires_at_ms)
         SELECT task.id,$2,run.id,run.build_id,task.node_id,gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),
             1,'fixture',gen_random_uuid(),'request-digest','codex','source-digest','input-digest',
             'private-ciphertext',task.state,'app',10000,task.expires_at_ms
         FROM run CROSS JOIN (VALUES
             ($3::uuid,$4::uuid,'running',1000::bigint),
             ($5::uuid,$6::uuid,'queued',0::bigint)
         ) AS task(id,node_id,state,expires_at_ms)",
        params![project, workspace, running, node, queued, queued_node],
    )
    .await
    .unwrap();

    let disable = json!({"enabled":false});
    for device_path in [&path, &path, &queued_path] {
        assert_eq!(
            request(
                &db,
                &owner,
                Some(workspace),
                "PATCH",
                device_path,
                disable.clone()
            )
            .await,
            (StatusCode::OK, disable.clone()),
        );
    }
    for (task, slot_released) in [(running, false), (queued, true)] {
        let result: Value = sql::scalar(
            &mut db.pool.clone(),
            "SELECT jsonb_build_object('state',state,'reason',reason,
                'input_erased',input_ciphertext IS NULL,'finished',finished_at IS NOT NULL,
                'slot_released',slot_released_at IS NOT NULL)
             FROM acp_diagnostic_tasks WHERE id=$1",
            params![task],
        )
        .await
        .unwrap();
        assert_eq!(
            result,
            json!({
                "state":"canceled","reason":"authorization_revoked","input_erased":true,
                "finished":true,"slot_released":slot_released,
            }),
        );
    }
    let audit: Value = sql::scalar(
        &mut db.pool.clone(),
        "SELECT jsonb_agg(details ORDER BY id) FROM audit_events
         WHERE workspace_id=$1 AND resource_id=$2 AND action='node_acp_policy_updated'",
        params![workspace, node.to_string()],
    )
    .await
    .unwrap();
    assert_eq!(audit, json!([enable, disable]));
    db.close().await;
}
