//! [INPUT]: 依赖真实工作空间会话、源码阶段、构建历史和 ACP 工单。
//! [OUTPUT]: 验证过程查询的权限、精确投影、秘密隔离和旧记录边界。
//! [POS]: 构建观察接口的 HTTP 数据库回归。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn build_activity_preserves_source_history_without_exposing_credentials() {
    let db = Database::new().await;
    let (_, owner) = account(&db, "activity-owner", "viewer").await;
    let (_, outsider) = account(&db, "activity-outsider", "viewer").await;
    let workspace_id = create_workspace(&db, &owner, "activity").await;
    let project_id = project(&db, &owner, workspace_id, "observed").await;
    let build = Uuid::new_v4();
    sql::execute(&mut db.pool.clone(),
        "WITH r AS (INSERT INTO releases(id,project_id,version) VALUES(gen_random_uuid(),$1,'1.0.0') RETURNING id,version) INSERT INTO builds(id,project_id,requested_ref,status,source_repository_url,release_id,release_version,error,finished_at) SELECT $2,$1,'main','failed','https://example.com/repo.git',id,version,'source preparation failed',now() FROM r",
        params![project_id,build]).await.unwrap();
    sql::execute(&mut db.pool.clone(),
        "INSERT INTO source_tasks(id,workspace_id,project_id,build_id,purpose,repository_url,reference,status,deadline_at,bindings,source_execution,progress,result) VALUES($1,$2,$3,$1,'resolve','https://example.com/repo.git','main','failed',now(),$4,$5,$6,$7)",
        params![build,workspace_id,project_id,json!([]),
            json!({"attempt":1,"name":"source-pod","uid":"pod-uid","cr_uid":"cr-uid","private":"private-credential"}),
            json!([{"sequence":1,"stage":"resolve_ref","state":"started","attempt":1,"pod":"source-pod","created_at":"2026-11-24T08:25:10Z"}]),
            json!({"diagnostic":{"stage":"resolve_ref","code":"timeout"},"private":"must-not-leave-store"})]).await.unwrap();
    let path = format!("/builds/{build}/activity");
    let (status, data) = request(&db, &owner, Some(workspace_id), "GET", &path, json!({})).await;
    assert_eq!(status, StatusCode::OK, "{data}");
    assert_eq!(data["source"]["diagnostic"]["code"], "timeout");
    assert_eq!(data["source"]["history_available"], true);
    assert_eq!(data["source"]["attempt"], 1);
    assert!(
        data["events"]
            .as_array()
            .unwrap()
            .iter()
            .any(|event| event["action"] == "source_resolve_ref")
    );
    assert!(!data.to_string().contains("must-not-leave-store"));
    assert!(!data.to_string().contains("private-credential"));
    let (status, _) = request(&db, &outsider, Some(workspace_id), "GET", &path, json!({})).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    sql::execute(
        &mut db.pool.clone(),
        "UPDATE source_tasks SET progress='[]',result=NULL WHERE id=$1",
        params![build],
    )
    .await
    .unwrap();
    let (_, data) = request(&db, &owner, Some(workspace_id), "GET", &path, json!({})).await;
    assert_eq!(data["source"]["history_available"], false);
    assert!(data["source"]["diagnostic"].is_null());
    db.close().await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn build_activity_projects_only_scoped_acp_diagnostics() {
    let db = Database::new().await;
    let (_, owner) = account(&db, "acp-owner", "viewer").await;
    let (_, other) = account(&db, "acp-other", "viewer").await;
    let workspace_id = create_workspace(&db, &owner, "ACP workspace").await;
    let other_workspace = create_workspace(&db, &other, "Other workspace").await;
    let project_id = project(&db, &owner, workspace_id, "Observed").await;
    let node = device(&db, workspace_id).await;
    let task = Uuid::new_v4();
    let other_task = Uuid::new_v4();
    let build = Uuid::new_v4();
    let query = "
        WITH release AS (
            INSERT INTO releases(id,project_id,version) VALUES(gen_random_uuid(),$1,'1.0.0')
            RETURNING id,version
        ), build AS (
            INSERT INTO builds(id,project_id,requested_ref,status,source_repository_url,release_id,release_version)
            SELECT $2,$1,'main','replanning','https://example.com/repo.git',id,version FROM release
            RETURNING id
        ), job AS (
            INSERT INTO jobs(id,build_id,target,target_config,status)
            SELECT gen_random_uuid(),id,'app','{}','failed' FROM build RETURNING id
        ), attempt AS (
            INSERT INTO attempts(id,job_id,node_id,lease_token,lease_expires_at,status,command_id)
            SELECT gen_random_uuid(),id,$3,'fixture',now(),'failed',gen_random_uuid() FROM job
            RETURNING id
        ), runs AS (
            INSERT INTO planning_runs(id,build_id,purpose,state,model_config)
            SELECT gen_random_uuid(),build.id,'revision','succeeded','{}'
            FROM build CROSS JOIN generate_series(1, 2) RETURNING id
        ), numbered AS (
            SELECT id,row_number() OVER (ORDER BY id) AS n FROM runs
        )
        INSERT INTO acp_diagnostic_tasks(
            id,workspace_id,run_id,build_id,attempt_id,node_id,startup_id,control_session,grant_id,
            generation,execution_uid,request_id,request_digest,adapter_id,source_digest,input_digest,
            input_ciphertext,state,reason,result,started_at,finished_at,slot_released_at,deadline_ms)
        SELECT CASE n WHEN 1 THEN $4 ELSE $5 END,CASE n WHEN 1 THEN $6 ELSE $7 END,
            numbered.id,build.id,attempt.id,$3,gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),
            1,'private-execution',gen_random_uuid(),'request-digest','codex','source-digest','input-digest',
            'private-ciphertext','succeeded','private-reason',CASE n WHEN 1 THEN $8 ELSE $9 END,
            now()+interval '1 second',now()+interval '2 seconds',now()+interval '2 seconds',0
        FROM numbered CROSS JOIN build CROSS JOIN attempt";
    sql::execute(
        &mut db.pool.clone(),
        query,
        params![
            project_id,
            build,
            node,
            task,
            other_task,
            workspace_id,
            other_workspace,
            json!({"summary":"SDK version mismatch","evidence_ids":["log-1"],"recommendations":["private-advice"]}),
            json!({"summary":"other-workspace-fixture","evidence_ids":["log-other"]}),
        ],
    )
    .await
    .unwrap();
    let path = format!("/builds/{build}/activity");
    let (status, data) = request(&db, &owner, Some(workspace_id), "GET", &path, json!({})).await;
    assert_eq!(status, StatusCode::OK, "{data}");
    let events: Vec<_> = data["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|event| {
            event["action"]
                .as_str()
                .unwrap()
                .starts_with("acp_diagnostic_")
        })
        .collect();
    assert_eq!(events.len(), 3, "{events:?}");
    for (index, (phase, state)) in [
        ("queued", "queued"),
        ("started", "running"),
        ("finished", "succeeded"),
    ]
    .into_iter()
    .enumerate()
    {
        let event = &events[index];
        assert_eq!(event["id"], format!("acp/{task}/{phase}"));
        assert_eq!(event["action"], format!("acp_diagnostic_{phase}"));
        assert_eq!(event["stage"], "planning");
        assert_eq!(event["status"], state);
        assert!(event["created_at"].is_string());
        let mut details = json!({"task_id":task,"adapter_id":"codex","state":state});
        if phase == "finished" {
            details["summary"] = json!("SDK version mismatch");
            details["evidence_ids"] = json!(["log-1"]);
        }
        assert_eq!(event["details"], details);
    }
    let serialized = data.to_string();
    for hidden in [
        "private-ciphertext",
        "private-execution",
        "private-reason",
        "private-advice",
        "other-workspace-fixture",
    ] {
        assert!(!serialized.contains(hidden));
    }
    let (status, _) = request(&db, &other, Some(other_workspace), "GET", &path, json!({})).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    db.close().await;
}
