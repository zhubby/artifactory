//! [INPUT]: 依赖隔离 PostgreSQL 与已分配的 Worker 租约。
//! [OUTPUT]: 验证 ACP 授权的代次、源码与剩余预算。
//! [POS]: 规划诊断转发和持久提案的边界回归。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn acp_tool_grants_bind_the_current_revision_execution() {
    use artifactory_planning_coordinator::store::ToolDisposition;

    let s = state().await;
    let run = Uuid::new_v4();
    let mut input = intent(run);
    input.context["purpose"] = json!("revision");
    let attempt = Uuid::new_v4();
    input.context["acp_diagnostics"] = json!([{ "attempt_id": attempt }]);
    server::put_intent(&s, serde_json::to_value(&input).unwrap())
        .await
        .unwrap();
    let lease = owner(&s, run).await;
    let request = Uuid::new_v4();
    let arguments = json!({ "task_id": Uuid::new_v4() });
    let body = json!({ "arguments": arguments });
    let name = "acp_get_diagnostic";
    let ToolDisposition::Forward(forwarded) = s
        .store
        .tool_call(lease.clone(), name, request, &body)
        .await
        .unwrap()
    else {
        panic!("active diagnostic request did not reach Control");
    };
    assert_eq!(forwarded["request_id"], json!(request));
    assert_eq!(forwarded["arguments"], arguments);
    let grant = &forwarded["grant"];
    assert_eq!(grant["run_id"], json!(run));
    assert_eq!(grant["generation"], json!(lease.generation));
    assert_eq!(grant["execution_uid"], lease.uid);
    assert!(grant["deadline_ms"].as_i64().unwrap() >= grant["lease_until_ms"].as_i64().unwrap());
    assert!(!forwarded.to_string().contains(&lease.token));

    let start_name = "acp_start_diagnostic";
    let mut start = json!({"arguments":{"attempt_id":attempt,"source_digest":input.source_digest}});
    assert!(matches!(
        s.store
            .tool_call(lease.clone(), start_name, request, &start)
            .await
            .unwrap(),
        ToolDisposition::Forward(_)
    ));
    start["arguments"]["source_digest"] = json!("unbound-digest");
    let ToolDisposition::Immediate(rejected) = s
        .store
        .tool_call(lease.clone(), start_name, request, &start)
        .await
        .unwrap()
    else {
        panic!("diagnostic request with an unbound source reached Control");
    };
    assert_eq!(rejected["reason"], "source_changed");
    start["arguments"]["source_digest"] = json!(input.source_digest);
    sql::execute(
        &mut s.pool.clone(),
        "UPDATE planning_runs SET lifecycle=jsonb_set(lifecycle,'{calls}',lifecycle->'max_calls') WHERE id=$1",
        params![run],
    ).await.unwrap();
    let ToolDisposition::Immediate(exhausted) = s
        .store
        .tool_call(lease.clone(), start_name, request, &start)
        .await
        .unwrap()
    else {
        panic!("diagnostic started without a remaining model call");
    };
    assert_eq!(exhausted["reason"], "insufficient_budget");
    assert!(matches!(
        s.store
            .tool_call(lease.clone(), name, request, &body)
            .await
            .unwrap(),
        ToolDisposition::Forward(_)
    ));

    let mut fenced = lease.clone();
    fenced.generation += 1;
    let rejected = s.store.tool_call(fenced, name, request, &body).await;
    assert!(!matches!(rejected, Ok(ToolDisposition::Forward(_))));

    let submission = Uuid::new_v4();
    s.store
        .tool_call(lease.clone(), "submit_plan", submission, &body)
        .await
        .unwrap();
    let pending = s.store.tool_call(lease, name, submission, &body).await;
    assert!(!matches!(pending, Ok(ToolDisposition::Forward(_))));
}
