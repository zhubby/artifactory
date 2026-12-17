//! [INPUT]: 依赖隔离 PostgreSQL、真实租约和规划会话读写。
//! [OUTPUT]: 验证正文预览的权限、乱序、分页、过期、正式替换和取消。
//! [POS]: 证明预览不改变持久消息、报告幂等和审计游标。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;

#[tokio::test]
#[ignore = "requires isolated PostgreSQL"]
async fn preview_is_scoped_to_the_active_tail_and_never_enters_the_audit() -> anyhow::Result<()> {
    let s = state().await;
    let run = Uuid::new_v4();
    let input = intent(run);
    server::put_intent(&s, serde_json::to_value(&input)?).await?;
    let lease = owner(&s, run).await;
    let message = |id: Uuid, n: i64| {
        json!({
            "lease":lease,"event_id":id,"sequence":n,"kind":"conversation",
            "payload":{"kind":"message","content":{"role":"assistant","content":"complete"}}
        })
    };
    let preview = |after: Uuid, n: i64, text: &str| {
        json!({
            "lease":lease,"event_id":Uuid::new_v4(),"sequence":n,"kind":"preview",
            "payload":{"after_event":after,"text":text}
        })
    };
    let first = Uuid::new_v4();
    server::report_event(&s, message(first, 1)).await?;
    server::report_event(&s, preview(first, 3, &format!("正文 {}", lease.token))).await?;
    server::report_event(&s, preview(first, 2, "stale")).await?;
    let mut scope = json!({"run_id":run,"workspace_id":input.workspace_id,
        "project_id":input.project_id,"generation":1,"limit":1});
    let read = |query: Value| s.store.conversation_messages(query);
    assert!(read(scope.clone()).await?["preview"].is_null());
    scope["preview"] = json!(true);
    let page = read(scope.clone()).await?;
    assert_eq!(
        page["preview"],
        json!({"text":"正文 [redacted]","revision":3})
    );
    assert_eq!(page["messages"].as_array().unwrap().len(), 1);
    assert!(page["next_cursor"].is_null());
    for key in ["workspace_id", "project_id"] {
        let mut denied = scope.clone();
        denied[key] = json!(Uuid::new_v4());
        assert!(read(denied).await.is_err());
    }
    let mut other = scope.clone();
    other["generation"] = json!(2);
    assert!(read(other).await?["preview"].is_null());
    let mut wrong = preview(first, 4, "wrong");
    wrong["lease"]["generation"] = json!(2);
    assert!(server::report_event(&s, wrong).await.is_err());
    assert!(
        server::report_event(&s, preview(first, 4, &"构".repeat(5500)))
            .await
            .is_err()
    );
    let mut db = s.pool.clone();
    sql::execute(
        &mut db,
        "UPDATE planning_reply_previews SET updated_at=now()-interval '12 seconds'",
        params![],
    )
    .await?;
    assert!(read(scope.clone()).await?["preview"].is_null());
    server::report_event(&s, preview(first, 4, "streaming")).await?;
    let second = Uuid::new_v4();
    server::report_event(&s, message(second, 5)).await?;
    server::report_event(&s, preview(first, 6, "late")).await?;
    scope["after"] = json!(1);
    let page = read(scope.clone()).await?;
    assert!(page["preview"].is_null());
    assert_eq!(page["messages"][0]["sequence"], 2);
    let count: i64 =
        sql::scalar(&mut db, "SELECT count(*) FROM planning_reports", params![]).await?;
    assert_eq!(count, 2);
    server::report_event(&s, preview(second, 7, "next")).await?;
    scope["after"] = json!(0);
    let page = read(scope.clone()).await?;
    assert!(page["preview"].is_null());
    assert_eq!(page["next_cursor"], 1);
    scope["after"] = json!(2);
    assert_eq!(read(scope.clone()).await?["preview"]["text"], "next");
    server::put_intent(&s, json!({"run_id":run,"version":2,"canceled":true})).await?;
    assert!(
        server::report_event(&s, preview(second, 8, "canceled"))
            .await
            .is_err()
    );
    assert!(read(scope).await?["preview"].is_null());
    let remaining: i64 = sql::scalar(
        &mut db,
        "SELECT count(*) FROM planning_reply_previews",
        params![],
    )
    .await?;
    assert_eq!(remaining, 0);
    Ok(())
}
