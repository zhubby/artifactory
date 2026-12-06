//! [INPUT]: 依赖隔离 PostgreSQL 与已分配的 Worker 租约。
//! [OUTPUT]: 验证节点授权的代次、目标、源码、预算与候选制品范围。
//! [POS]: 规划诊断转发和持久提案的边界回归。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn artifact_verification_grants_bind_the_rule_artifact_and_lease() {
    use artifactory_planning_coordinator::store::ToolDisposition;

    let s = state().await;
    let artifact = Uuid::new_v4();
    let task = Uuid::new_v4();
    let start = json!({"arguments":{
        "artifact_id":artifact,"node_id":Uuid::new_v4(),
        "recipe":"smoke","recipe_sha256":"a".repeat(64)
    }});
    let poll = json!({"arguments":{"task_id":task}});
    let start_name = "acp_start_artifact_smoke";
    let submit_name = "submit_artifact_verification";
    for rule in ["identity-v1", "native-smoke-v1"] {
        let run = Uuid::new_v4();
        let mut input = intent(run);
        input.source_manifest_id = None;
        input.source_digest = None;
        input.context = json!({"purpose":"artifact_verification","artifact":{
            "rule":rule,"artifact_id":artifact
        }});
        server::put_intent(&s, serde_json::to_value(&input).unwrap())
            .await
            .unwrap();
        let execution = Execution {
            run_id: run,
            generation: 1,
            uid: "verification-pod".into(),
            name: "verification-pod".into(),
            namespace: "test".into(),
        };
        server::register_execution(&s, execution.clone())
            .await
            .unwrap();
        sql::execute(
            &mut s.pool.clone(),
            "UPDATE planning_runs SET status='provisioning' WHERE id=$1",
            params![run],
        )
        .await
        .unwrap();
        let acquired = s
            .store
            .acquire_execution(execution, "https://planning.invalid")
            .await
            .unwrap();
        let lease: Lease = serde_json::from_value(acquired["lease"].clone()).unwrap();
        let native = rule == "native-smoke-v1";
        let call =
            |lease, name, arguments| s.store.tool_call(lease, name, Uuid::new_v4(), arguments);
        let sent = call(lease.clone(), start_name, &start).await.unwrap();
        if native {
            let ToolDisposition::Forward(forwarded) = sent else {
                panic!("native verification did not reach Control");
            };
            assert_eq!(forwarded["arguments"], start["arguments"]);
            assert_eq!(forwarded["grant"]["generation"], lease.generation);
        } else {
            assert!(matches!(sent, ToolDisposition::Immediate(_)));
        }
        assert_eq!(
            matches!(
                call(lease.clone(), "acp_get_diagnostic", &poll)
                    .await
                    .unwrap(),
                ToolDisposition::Forward(_)
            ),
            native
        );
        let discovery = json!({"arguments":{"os":"linux","arch":"amd64"}});
        assert_eq!(
            matches!(
                call(lease.clone(), "query_nodes", &discovery).await,
                Ok(ToolDisposition::Forward(_))
            ),
            native
        );
        let mut mismatched = start.clone();
        mismatched["arguments"]["artifact_id"] = json!(Uuid::new_v4());
        assert!(matches!(
            call(lease.clone(), start_name, &mismatched).await.unwrap(),
            ToolDisposition::Immediate(_)
        ));
        let mut fenced = lease.clone();
        fenced.generation += 1;
        assert!(!matches!(
            call(fenced, "acp_get_diagnostic", &poll).await,
            Ok(ToolDisposition::Forward(_))
        ));
        let identity = json!({"arguments":{"artifact_id":artifact}});
        let smoke = json!({"arguments":{"artifact_id":artifact,"task_id":task}});
        let (valid, invalid) = if native {
            (&smoke, &identity)
        } else {
            (&identity, &smoke)
        };
        assert!(call(lease.clone(), submit_name, invalid).await.is_err());
        let ToolDisposition::Immediate(pending) = call(lease, submit_name, valid).await.unwrap()
        else {
            panic!("verification proposal did not enter the outbox");
        };
        assert_eq!(pending["pending"], true);
    }
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn acp_preflight_requires_an_authorized_initial_target_and_fixed_source() {
    use artifactory_planning_coordinator::store::ToolDisposition;

    let s = state().await;
    let run = Uuid::new_v4();
    let mut input = intent(run);
    input.context["purpose"] = json!("initial");
    input.context["acp_preflight"] = json!({"targets": ["macos"]});
    server::put_intent(&s, serde_json::to_value(&input).unwrap())
        .await
        .unwrap();
    let lease = owner(&s, run).await;
    let request = Uuid::new_v4();
    let name = "acp_start_preflight";
    let start = json!({"arguments":{
        "target": "macos",
        "node_id": Uuid::new_v4(),
        "source_digest": input.source_digest,
        "objective": "Check the SDK.",
        "probes": ["xcodebuild"]
    }});
    let ToolDisposition::Forward(forwarded) = s
        .store
        .tool_call(lease.clone(), name, request, &start)
        .await
        .unwrap()
    else {
        panic!("eligible preflight was not forwarded");
    };
    assert_eq!(forwarded["name"], name);
    assert_eq!(forwarded["request_id"], json!(request));
    assert_eq!(forwarded["arguments"], start["arguments"]);
    assert_eq!(forwarded["grant"]["generation"], json!(lease.generation));
    assert!(matches!(
        s.store
            .tool_call(
                lease.clone(),
                "acp_get_diagnostic",
                request,
                &json!({"arguments":{"task_id":Uuid::new_v4()}}),
            )
            .await
            .unwrap(),
        ToolDisposition::Forward(_)
    ));
    for (field, value, reason) in [
        ("target", "windows", "preflight_not_eligible"),
        ("source_digest", "other-digest", "source_changed"),
    ] {
        let mut invalid = start.clone();
        invalid["arguments"][field] = json!(value);
        let ToolDisposition::Immediate(rejected) = s
            .store
            .tool_call(lease.clone(), name, request, &invalid)
            .await
            .unwrap()
        else {
            panic!("invalid preflight was forwarded");
        };
        assert_eq!(rejected["reason"], reason);
    }
    let mut fenced = lease.clone();
    fenced.generation += 1;
    assert!(!matches!(
        s.store.tool_call(fenced, name, request, &start).await,
        Ok(ToolDisposition::Forward(_))
    ));
    assert!(!matches!(
        s.store
            .tool_call(lease, "acp_start_diagnostic", request, &start)
            .await,
        Ok(ToolDisposition::Forward(_))
    ));
}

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
