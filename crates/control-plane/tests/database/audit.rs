//! [INPUT]: 依赖隔离 PostgreSQL、真实工作空间管理员会话及审计 HTTP 接口。
//! [OUTPUT]: 验证历史事件名称、完整范围筛选、分页及跨工作空间拒绝。
//! [POS]: 工作空间数据库验收中的审计查询回归。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn audit_pagination_filters_and_names_are_workspace_scoped() {
    let db = Database::new().await;
    let (owner_id, owner) = account(&db, "audit-owner", "viewer").await;
    let (other_id, other) = account(&db, "audit-other", "viewer").await;
    let (member_id, member) = account(&db, "audit-member", "viewer").await;
    let team = create_workspace(&db, &owner, "audit-team").await;
    let other_team = create_workspace(&db, &other, "audit-other-team").await;
    let own_project = project(&db, &owner, team, "Visible project").await;
    let foreign_project = project(&db, &other, other_team, "Foreign project").await;
    sql::execute(
        &mut db.pool.clone(),
        "UPDATE users SET display_name='Audit Owner' WHERE id=$1",
        params![owner_id],
    )
    .await
    .unwrap();
    sql::execute(
        &mut db.pool.clone(),
        "INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,'member')",
        params![team, member_id],
    )
    .await
    .unwrap();
    sql::execute(
        &mut db.pool.clone(),
        "DELETE FROM audit_events WHERE workspace_id=$1",
        params![team],
    )
    .await
    .unwrap();
    let gone = Uuid::new_v4();
    sql::execute(&mut db.pool.clone(),
        "INSERT INTO audit_events(workspace_id,actor,action,resource_id,details,created_at) VALUES
            ($1,$2,'credential_deleted',$3,jsonb_build_object('name','Old Git'), now()-interval '40 days'),
            ($1,$2,'project_updated',$4,'{}',now()),
            ($1,$2,'project_updated',$5,'{}',now()),
            ($1,'terminal-runtime','terminal_closed','legacy-terminal','{}',now()),
            ($6,$7,'project_created',$5,'{}',now())",
        params![team,owner_id.to_string(),gone.to_string(),own_project.to_string(),foreign_project.to_string(),other_team,other_id.to_string()])
        .await.unwrap();
    sql::execute(&mut db.pool.clone(),
        "INSERT INTO audit_events(workspace_id,actor,action,resource_id) SELECT $1,$2,'project_updated',$3 FROM generate_series(1,205)",
        params![team,owner_id.to_string(),own_project.to_string()])
        .await.unwrap();
    let (status, data) = request(
        &db,
        &owner,
        Some(team),
        "GET",
        "/audit?limit=2&offset=0",
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{data}");
    assert_eq!(data["total"], 209);
    assert_eq!(data["items"].as_array().unwrap().len(), 2);
    assert_eq!(data["items"][0]["resource_name"], "Visible project");
    assert_eq!(data["items"][0]["actor_name"], "Audit Owner");
    assert_eq!(data["items"][0]["actor_type"], "user");
    assert_eq!(
        data["actions"],
        json!(["credential_deleted", "project_updated", "terminal_closed"])
    );
    let (_, next) = request(
        &db,
        &owner,
        Some(team),
        "GET",
        "/audit?limit=2&offset=2",
        json!({}),
    )
    .await;
    assert!(data["items"][1]["id"].as_i64().unwrap() > next["items"][0]["id"].as_i64().unwrap());
    let (_, older) = request(
        &db,
        &owner,
        Some(team),
        "GET",
        "/audit?limit=20&action=credential_deleted&q=old%20git",
        json!({}),
    )
    .await;
    assert_eq!(older["total"], 1);
    assert_eq!(older["items"][0]["resource_name"], "Old Git");
    let (_, recent) = request(
        &db,
        &owner,
        Some(team),
        "GET",
        "/audit?days=7&resource_type=project&q=visible",
        json!({}),
    )
    .await;
    assert_eq!(recent["total"], 206);
    let (_, empty) = request(
        &db,
        &owner,
        Some(team),
        "GET",
        "/audit?days=7&action=credential_deleted",
        json!({}),
    )
    .await;
    assert_eq!(empty["total"], 0);
    assert_eq!(empty["items"], json!([]));
    let (_, foreign) = request(
        &db,
        &owner,
        Some(team),
        "GET",
        &format!("/audit?q={foreign_project}"),
        json!({}),
    )
    .await;
    assert_eq!(foreign["total"], 1);
    assert!(foreign["items"][0]["resource_name"].is_null());
    let (_, legacy) = request(&db, &owner, Some(team), "GET", "/audit", json!({})).await;
    assert_eq!(legacy.as_array().unwrap().len(), 200);
    for query in ["limit=0", "offset=-1", "days=-1", "unknown=1"] {
        let (status, _) = request(
            &db,
            &owner,
            Some(team),
            "GET",
            &format!("/audit?{query}"),
            json!({}),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
    }
    let (status, _) = request(
        &db,
        &member,
        Some(team),
        "GET",
        "/audit?limit=20",
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let node = device(&db, team).await;
    let pool: Uuid = sql::scalar(
        &mut db.pool.clone(),
        "SELECT pool_id FROM nodes WHERE id=$1",
        params![node],
    )
    .await
    .unwrap();
    let release = Uuid::new_v4();
    let update = Uuid::new_v4();
    sql::execute(&mut db.pool.clone(),
        "INSERT INTO emissary_releases(id,workspace_id,version,manifest,signature,manifest_hash) VALUES($1,$2,'0.2.7','{}','test','audit-hash')",
        params![release,team]).await.unwrap();
    sql::execute(&mut db.pool.clone(),
        "INSERT INTO emissary_updates(id,workspace_id,node_id,pool_id,release_id,status) VALUES($1,$2,$3,$4,$5,'queued')",
        params![update,team,node,pool,release]).await.unwrap();
    sql::execute(
        &mut db.pool.clone(),
        "INSERT INTO audit_events(workspace_id,actor,action,resource_id) VALUES
          ($1,$2,'project.created',$3),
          ($1,$2,'emissary_node_target_changed',$4),
          ($1,$2,'emissary_pool_policy_changed',$5),
          ($1,'emissary','emissary_update_finished',$6)",
        params![
            team,
            owner_id.to_string(),
            own_project.to_string(),
            node.to_string(),
            pool.to_string(),
            update.to_string()
        ],
    )
    .await
    .unwrap();
    let (_, named) = request(&db, &owner, Some(team), "GET", "/audit?limit=4", json!({})).await;
    let items = named["items"].as_array().unwrap();
    assert_eq!(items[0]["resource_type"], "emissary_update");
    assert_eq!(items[0]["resource_name"], "shared / 0.2.7");
    assert_eq!(items[0]["actor_type"], "system");
    assert_eq!(items[1]["resource_type"], "pool");
    assert!(items[1]["resource_name"].is_string());
    assert_eq!(items[2]["resource_name"], "shared");
    assert_eq!(items[3]["resource_type"], "project");
    assert_eq!(items[3]["resource_name"], "Visible project");
    db.close().await;
}
