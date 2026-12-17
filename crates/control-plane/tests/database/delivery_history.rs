//! [INPUT]: 隔离 PostgreSQL、工作空间会话和同刻创建的交付记录。
//! [OUTPUT]: 验证超百条历史、权限、完整筛选、分页和旧版数组。
//! [POS]: 项目交付目录共用的 HTTP 回归。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn delivery_history_pages_filter_before_limiting() {
    let db = Database::new().await;
    let (_, owner) = account(&db, "history-owner", "viewer").await;
    let (reader, cookie) = account(&db, "history-reader", "viewer").await;
    let workspace = create_workspace(&db, &owner, "history").await;
    let visible = project(&db, &owner, workspace, "visible").await;
    let hidden = project(&db, &owner, workspace, "hidden").await;
    let node = device(&db, workspace).await;
    let mut conn = db.pool.clone();
    sql::execute(
        &mut conn,
        "INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,'member')",
        params![workspace, reader],
    )
    .await
    .unwrap();
    sql::execute(&mut conn, "INSERT INTO project_members(workspace_id,project_id,user_id,role) VALUES($1,$2,$3,'viewer')", params![workspace,visible,reader]).await.unwrap();
    for (project, count) in [(visible, 105_i32), (hidden, 2)] {
        let source = Uuid::new_v4();
        db.source(project, source).await;
        sql::execute(
            &mut conn,
            "
            INSERT INTO releases(id,project_id,version) VALUES(gen_random_uuid(),$1,'1.0.0')",
            params![project],
        )
        .await
        .unwrap();
        sql::execute(&mut conn, "
            INSERT INTO builds(id,project_id,requested_ref,status,source_repository_url,release_id,release_version,source_manifest_id,created_at)
            SELECT gen_random_uuid(),$1,CASE WHEN n=1 THEN 'rare_%' ELSE 'main' END,
                CASE WHEN n=1 THEN 'failed' ELSE 'succeeded' END,'https://example.com/repo.git',
                r.id,r.version,$2,now()-CASE WHEN n=1 THEN interval '1 day' ELSE interval '0' END
            FROM releases r CROSS JOIN generate_series(1,$3::int) n WHERE r.project_id=$1",
            params![project,source,count]).await.unwrap();
        sql::execute(
            &mut conn,
            "
            INSERT INTO jobs(id,build_id,target,target_config)
            SELECT gen_random_uuid(),id,'app','{}' FROM builds WHERE project_id=$1",
            params![project],
        )
        .await
        .unwrap();
        sql::execute(
            &mut conn,
            "
            INSERT INTO attempts(id,job_id,node_id,lease_token,lease_expires_at,status,command_id)
            SELECT gen_random_uuid(),j.id,$2,'fixture',now(),'succeeded',gen_random_uuid()
            FROM jobs j JOIN builds b ON b.id=j.build_id WHERE b.project_id=$1",
            params![project, node],
        )
        .await
        .unwrap();
        sql::execute(&mut conn, "
            INSERT INTO uploads(id,attempt_id,path,object_key,expected_size,expected_sha256,expires_at)
            SELECT gen_random_uuid(),a.id,b.requested_ref||'.zip',a.id::text,100,repeat('a',64),now()
            FROM attempts a JOIN jobs j ON j.id=a.job_id JOIN builds b ON b.id=j.build_id WHERE b.project_id=$1",
            params![project]).await.unwrap();
        sql::execute(
            &mut conn,
            "
            INSERT INTO artifacts(id,attempt_id,path,object_key,size,sha256,created_at)
            SELECT u.id,a.id,u.path,u.object_key,100,u.expected_sha256,b.created_at
            FROM uploads u JOIN attempts a ON a.id=u.attempt_id JOIN jobs j ON j.id=a.job_id
            JOIN builds b ON b.id=j.build_id WHERE b.project_id=$1",
            params![project],
        )
        .await
        .unwrap();
        sql::execute(&mut conn, "
            INSERT INTO image_executions(id,workspace_id,project_id,job_id,source_manifest_id,status,
                build_token_hash,publish_token_hash,spec,candidate_repository,destination_repository,tags,deadline_at)
            SELECT gen_random_uuid(),b.workspace_id,b.project_id,j.id,b.source_manifest_id,'succeeded',
                'unused','unused',jsonb_build_object('name',b.requested_ref),'candidate','delivery','{}',now()
            FROM jobs j JOIN builds b ON b.id=j.build_id WHERE b.project_id=$1",
            params![project]).await.unwrap();
        sql::execute(&mut conn, "
            INSERT INTO image_artifacts(id,workspace_id,project_id,job_id,execution_id,repository,digest,platforms,created_at)
            SELECT gen_random_uuid(),e.workspace_id,e.project_id,j.id,e.id,'app','sha256:'||repeat('b',64),'[]',b.created_at
            FROM image_executions e JOIN jobs j ON j.id=e.job_id JOIN builds b ON b.id=j.build_id WHERE b.project_id=$1",
            params![project]).await.unwrap();
    }
    let get =
        async |path: &str| request(&db, &cookie, Some(workspace), "GET", path, json!({})).await;
    for path in [
        "/builds",
        "/artifacts",
        "/images",
        &format!("/projects/{visible}/builds"),
    ] {
        let (status, legacy) = get(path).await;
        assert_eq!(status, StatusCode::OK, "{path}: {legacy}");
        assert_eq!(legacy.as_array().unwrap().len(), 100);
        let (status, last) = get(&format!("{path}?offset=100&limit=20")).await;
        assert_eq!(status, StatusCode::OK, "{path}: {last}");
        assert_eq!(last["total"], 105, "{path}");
        assert_eq!(last["items"].as_array().unwrap().len(), 5);
        assert!(!last.to_string().contains("object_key"));
        assert!(!last.to_string().contains("model_config_snapshot"));
        assert!(legacy.as_array().unwrap().iter().all(|row| {
            last["items"]
                .as_array()
                .unwrap()
                .iter()
                .all(|item| row["id"] != item["id"])
        }));
        let oldest = &last["items"][4]["id"];
        let (_, first) = get(&format!("{path}?order=oldest&limit=1")).await;
        assert_eq!(&first["items"][0]["id"], oldest);
        let (_, found) = get(&format!("{path}?q=RARE_%25")).await;
        assert_eq!(found["total"], 1);
        assert_eq!(&found["items"][0]["id"], oldest);
        let (_, beyond) = get(&format!("{path}?offset=105")).await;
        assert_eq!(beyond["total"], 105);
        assert_eq!(beyond["items"], json!([]));
        for invalid in ["limit=0", "limit=101", "offset=-1", "order=invalid"] {
            assert_eq!(
                get(&format!("{path}?{invalid}")).await.0,
                StatusCode::BAD_REQUEST
            );
        }
    }
    for path in ["/builds", "/artifacts", "/images"] {
        assert_eq!(
            get(&format!("{path}?project_id={hidden}&limit=20")).await.0,
            StatusCode::FORBIDDEN
        );
    }
    let (_, failed) = get(&format!("/builds?project_id={visible}&status=failed")).await;
    assert_eq!(failed["total"], 1);
    assert_eq!(failed["statuses"], json!(["failed", "succeeded"]));
    assert_eq!(
        get("/images?status=failed").await.0,
        StatusCode::BAD_REQUEST
    );
    db.close().await;
}
