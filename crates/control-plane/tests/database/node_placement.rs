//! [INPUT]: 固定构建要求、节点、资源和规划 Worker 夹具。
//! [OUTPUT]: 验证候选准入、有限重排、资源查询和不可变脚本。
//! [POS]: 在共享维护锁释放后，按持久轮次验证重排边界。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL and ARTIFACTORY_SERVICE_TOKEN"]
async fn placement_queries_explain_target_resource_shortfalls() {
    let mut database = Database::with_workspace().await;
    let certificates = Certificates::new();
    let (low, _, mut low_sample) = placement_node(&database).await;
    let (stale, _, mut stale_sample) = placement_node(&database).await;
    let (ready, _, ready_sample) = placement_node(&database).await;
    low_sample["available_memory_bytes"] = Value::Null;
    low_sample["build_disk_available_bytes"] = json!(4096);
    stale_sample["sampled_at"] = json!(chrono::Utc::now() - chrono::Duration::seconds(91));
    let samples = Arc::new(RwLock::new(vec![low_sample, stale_sample, ready_sample]));
    let (_directory, server) = resource_server(&mut database, &certificates, samples).await;

    let (_, build, job) = database.fixture_with_goal("test").await;
    rank(&database, build, job, &[low, stale]).await;
    let run = Uuid::new_v4();
    let mut connection = database.pool.clone();
    sql::execute(
        &mut connection,
        "INSERT INTO planning_runs(id,build_id,purpose,model_config,deadline_at)
         VALUES($1,$2,'placement','{}',clock_timestamp()+interval '1 minute')",
        params![run, build],
    )
    .await
    .unwrap();
    sql::execute(&mut connection,
        "INSERT INTO placement_rounds(build_id,round,run_id,versions)
         SELECT $1,1,$2,jsonb_build_object('app',jsonb_build_object('job_id',$3::uuid,'version',version))
         FROM job_placements WHERE job_id=$3",
        params![build, run, job],
    ).await.unwrap();
    let reply = node_tool(
        &mut database.state,
        run,
        "query_nodes",
        json!({"placement_target":"app","os":"linux"}),
    )
    .await;
    assert_eq!(reply["placement_target"], "app", "{reply}");
    assert_eq!(
        reply["resource_requirements"]["min_build_disk_available_bytes"],
        8192
    );
    let observation = |id| {
        reply["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|node| node["node_id"] == json!(id))
            .expect("authorized node")["placement_resources"]
            .clone()
    };
    assert_eq!(
        observation(low),
        json!({
            "sample_status":"fresh","meets_requirements":false,
            "checks":{"available_memory_bytes":"unknown","build_disk_available_bytes":"insufficient","cpu_percent":"satisfied"},
        })
    );
    assert_eq!(
        observation(stale),
        json!({
            "sample_status":"stale","meets_requirements":false,
            "checks":{"available_memory_bytes":"unknown","build_disk_available_bytes":"unknown","cpu_percent":"unknown"},
        })
    );
    assert_eq!(observation(ready)["meets_requirements"], true);
    let denied = node_tool(
        &mut database.state,
        run,
        "get_node",
        json!({"placement_target":"other","node_id":ready}),
    )
    .await;
    assert_eq!(
        denied["error"],
        "placement target is unavailable in this run"
    );
    sql::execute(
        &mut connection,
        "UPDATE job_placements SET version=version+1 WHERE job_id=$1",
        params![job],
    )
    .await
    .unwrap();
    let stale_round = node_tool(
        &mut database.state,
        run,
        "get_node",
        json!({"placement_target":"app","node_id":ready}),
    )
    .await;
    assert_eq!(
        stale_round["error"],
        "placement target is unavailable in this run"
    );
    server.abort();
    database.close().await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn superseded_admission_does_not_start_the_unavailable_timer() {
    let mut database = Database::with_workspace().await;
    let certificates = Certificates::new();
    let (node, _, resource) = placement_node(&database).await;
    let (_, build, job) = database.fixture_with_goal("test").await;
    rank(&database, build, job, &[node]).await;
    let values = Arc::new(RwLock::new(vec![resource]));
    let requested = Arc::new(tokio::sync::Notify::new());
    let (_directory, server) = resource_server_notifying(
        &mut database,
        &certificates,
        values.clone(),
        Some(requested.clone()),
    )
    .await;
    let resource_guard = values.write().await;
    let state = database.state.clone();
    let scheduler = tokio::spawn(async move { scheduler::schedule(&state).await });
    tokio::time::timeout(std::time::Duration::from_secs(5), requested.notified())
        .await
        .unwrap();
    // A different replica accepts a new list while this replica fetches resources.
    sql::execute(
        &mut database.pool.clone(),
        "UPDATE job_placements SET version=version+1 WHERE job_id=$1",
        params![job],
    )
    .await
    .unwrap();
    drop(resource_guard);
    scheduler.await.unwrap().unwrap();
    let untouched: bool = sql::scalar(
        &mut database.pool.clone(),
        "SELECT waiting_since IS NULL AND reason IS NULL AND NOT EXISTS(SELECT 1 FROM attempts WHERE job_id=$1) FROM job_placements WHERE job_id=$1",
        params![job],
    )
    .await
    .unwrap();
    assert!(
        untouched,
        "a stale admission batch is not an unavailable candidate observation"
    );
    sql::execute(
        &mut database.pool.clone(),
        "UPDATE jobs SET dispatch_after=clock_timestamp() WHERE id=$1",
        params![job],
    )
    .await
    .unwrap();
    scheduler::schedule(&database.state).await.unwrap();
    let selected: Uuid = sql::scalar(
        &mut database.pool.clone(),
        "SELECT node_id FROM attempts WHERE job_id=$1",
        params![job],
    )
    .await
    .unwrap();
    assert_eq!(
        selected, node,
        "the next fresh batch must still allocate the job"
    );
    server.abort();
    database.close().await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn ranked_placement_busy_fallback_resource_changes_and_no_unlisted_devices() {
    let mut database = Database::with_workspace().await;
    let certificates = Certificates::new();
    let (a, _, resource_a) = placement_node(&database).await;
    let (b, _, resource_b) = placement_node(&database).await;
    let (_unlisted, _, resource_c) = placement_node(&database).await;
    let resources = Arc::new(RwLock::new(vec![resource_a, resource_b, resource_c]));
    let (_directory, server) =
        resource_server(&mut database, &certificates, resources.clone()).await;
    let (_, build, job) = database.fixture_with_goal("test").await;
    // UUID order is deliberately opposite to the model order.
    let mut order = vec![a, b];
    order.sort();
    order.reverse();
    rank(&database, build, job, &order).await;
    scheduler::schedule(&database.state).await.unwrap();
    let selected: Uuid = sql::scalar(
        &mut database.pool.clone(),
        "SELECT node_id FROM attempts WHERE job_id=$1",
        params![job],
    )
    .await
    .unwrap();
    assert_eq!(selected, order[0]);
    let (_, build2, job2) = database.fixture_with_goal("test").await;
    rank(&database, build2, job2, &order).await;
    scheduler::schedule(&database.state).await.unwrap();
    let selected: Uuid = sql::scalar(
        &mut database.pool.clone(),
        "SELECT node_id FROM attempts WHERE job_id=$1",
        params![job2],
    )
    .await
    .unwrap();
    assert_eq!(
        selected, order[1],
        "busy preferred candidate must fall through in the AI order"
    );
    let (_, build3, job3) = database.fixture_with_goal("test").await;
    rank(&database, build3, job3, &order).await;
    sql::execute(
        &mut database.pool.clone(),
        "UPDATE attempts SET status='succeeded'",
        params![],
    )
    .await
    .unwrap();
    for resource in resources.write().await.iter_mut() {
        resource["available_memory_bytes"] = json!(1);
    }
    scheduler::schedule(&database.state).await.unwrap();
    let count: i64 = sql::scalar(
        &mut database.pool.clone(),
        "SELECT count(*) FROM attempts WHERE job_id=$1",
        params![job3],
    )
    .await
    .unwrap();
    assert_eq!(
        count, 0,
        "allocation must use the current resources and never an unlisted device"
    );
    assert!(
        sql::scalar::<bool>(
            &mut database.pool.clone(),
            "SELECT reason IS NOT NULL FROM job_placements WHERE job_id=$1",
            params![job3]
        )
        .await
        .unwrap()
    );
    server.abort();
    database.close().await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn ranked_admission_rechecks_identity_permissions_health_and_both_resource_clocks() {
    let mut database = Database::with_workspace().await;
    let certificates = Certificates::new();
    let (node, startup, valid) = placement_node(&database).await;
    let resources = Arc::new(RwLock::new(vec![valid.clone()]));
    let (_directory, server) =
        resource_server(&mut database, &certificates, resources.clone()).await;
    for case in [
        "memory", "disk", "cpu", "sampled", "received", "startup", "digest", "project", "drain",
        "ota", "offline", "tools", "cancel",
    ] {
        let (project, build, job) = database.fixture_with_goal("test").await;
        rank(&database, build, job, &[node]).await;
        sql::execute(&mut database.pool.clone(),"UPDATE nodes SET draining=false,ota_draining=false,last_seen=clock_timestamp(),metadata_digest=$2,capabilities='[\"git\",\"bash\",\"external-build-plan-v1\"]' WHERE id=$1",params![node,"a".repeat(64)]).await.unwrap();
        let mut current = valid.clone();
        match case {
            "memory" => current["available_memory_bytes"] = Value::Null,
            "disk" => current["build_disk_available_bytes"] = Value::Null,
            "cpu" => current["cpu_percent"] = json!(99),
            "sampled" => {
                current["sampled_at"] = json!(chrono::Utc::now() - chrono::Duration::seconds(91))
            }
            "received" => {
                current["received_at"] = json!(chrono::Utc::now() - chrono::Duration::seconds(91))
            }
            "startup" => current["startup_id"] = json!(Uuid::new_v4()),
            "digest" => {
                sql::execute(
                    &mut database.pool.clone(),
                    "UPDATE nodes SET metadata_digest=$2 WHERE id=$1",
                    params![node, "b".repeat(64)],
                )
                .await
                .unwrap();
            }
            "project" => {
                sql::execute(
                    &mut database.pool.clone(),
                    "UPDATE projects SET pool_ids='{}' WHERE id=$1",
                    params![project],
                )
                .await
                .unwrap();
            }
            "drain" => {
                sql::execute(
                    &mut database.pool.clone(),
                    "UPDATE nodes SET draining=true WHERE id=$1",
                    params![node],
                )
                .await
                .unwrap();
            }
            "ota" => {
                sql::execute(
                    &mut database.pool.clone(),
                    "UPDATE nodes SET ota_draining=true WHERE id=$1",
                    params![node],
                )
                .await
                .unwrap();
            }
            "offline" => {
                sql::execute(&mut database.pool.clone(),"UPDATE nodes SET last_seen=clock_timestamp()-interval '31 seconds' WHERE id=$1",params![node]).await.unwrap();
            }
            "tools" => {
                sql::execute(
                    &mut database.pool.clone(),
                    "UPDATE nodes SET capabilities='[\"git\",\"bash\"]' WHERE id=$1",
                    params![node],
                )
                .await
                .unwrap();
            }
            "cancel" => {
                sql::execute(
                    &mut database.pool.clone(),
                    "UPDATE builds SET cancel_requested=true WHERE id=$1",
                    params![build],
                )
                .await
                .unwrap();
            }
            _ => unreachable!(),
        }
        *resources.write().await = vec![current];
        scheduler::schedule(&database.state).await.unwrap();
        let count: i64 = sql::scalar(
            &mut database.pool.clone(),
            "SELECT count(*) FROM attempts WHERE job_id=$1",
            params![job],
        )
        .await
        .unwrap();
        assert_eq!(count, 0, "must reject {case}");
        sql::execute(
            &mut database.pool.clone(),
            "UPDATE builds SET cancel_requested=true WHERE id=$1",
            params![build],
        )
        .await
        .unwrap();
    }
    assert_ne!(startup, Uuid::nil());
    server.abort();
    database.close().await;
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn three_ranked_schedulers_preserve_the_node_slot_limit() {
    let mut database = Database::with_workspace().await;
    let certificates = Certificates::new();
    let (node, _, resource) = placement_node(&database).await;
    let (_directory, server) = resource_server(
        &mut database,
        &certificates,
        Arc::new(RwLock::new(vec![resource])),
    )
    .await;
    for _ in 0..3 {
        let (_, build, job) = database.fixture_with_goal("test").await;
        rank(&database, build, job, &[node]).await;
    }
    let first = database.state.clone();
    let second = AppState {
        coordination: Default::default(),
        ..first.clone()
    };
    let third = AppState {
        coordination: Default::default(),
        ..first.clone()
    };
    let (a, b, c) = tokio::join!(
        scheduler::schedule(&first),
        scheduler::schedule(&second),
        scheduler::schedule(&third)
    );
    a.unwrap();
    b.unwrap();
    c.unwrap();
    let assigned: i64 = sql::scalar(
        &mut database.pool.clone(),
        "SELECT count(*) FROM attempts WHERE node_id=$1",
        params![node],
    )
    .await
    .unwrap();
    assert_eq!(
        assigned, 1,
        "ranked allocation must hold the node lock through slot revalidation"
    );
    server.abort();
    database.close().await;
}
