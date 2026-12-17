//! [INPUT]: 隔离数据库、固定源码、已执行计划、旧尝试和下一次规划。
//! [OUTPUT]: 验证低频目标跨页检索、来源和执行证据隔离，过滤历史自由文本。
//! [POS]: 复用版本夹具。直接检查交给规划协调器的意图。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{Database, Result, Uuid, Value, json, params, sql};

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn image_experience_matches_all_targets_in_request_order_and_excludes_stale_runs()
-> Result<()> {
    let db = Database::new().await?;
    let result = async {
        let release = db.release("5.1.0").await?;
        let anchor = db.build(release).await?;
        db.resolve(anchor,&"a".repeat(40)).await?;
        let mut conn = db.pool.clone();
        let requirements = Value::Array((1..=32).rev().map(|index|
            json!({"kind":"image","key":format!("app-{index}"),"platforms":["linux/amd64"]})
        ).collect());
        let prior = Uuid::new_v4();
        let next = Uuid::new_v4();
        let plan = Uuid::new_v4();
        for id in [prior,next] {
            sql::execute(&mut conn,
                "INSERT INTO builds(id,project_id,release_id,release_version,requested_ref,source_repository_url,
                        target_requirements,source_manifest_id,commit_sha,status,finished_at)
                 SELECT $2,project_id,release_id,release_version,requested_ref,source_repository_url,
                        $3,source_manifest_id,commit_sha,'succeeded',now() FROM builds WHERE id=$1",
                params![anchor,id,&requirements]).await?;
        }
        sql::execute(&mut conn,
            "WITH run AS (INSERT INTO planning_runs(id,build_id,purpose,model_config,state)
                VALUES(gen_random_uuid(),$1,'initial','{}','succeeded') RETURNING id)
             INSERT INTO plan_revisions(id,build_id,run_id,revision,source_manifest_id,contents,sha256)
             SELECT $2,b.id,run.id,0,b.source_manifest_id,'{}',repeat('c',64)
             FROM builds b CROSS JOIN run WHERE b.id=$1",params![prior,plan]).await?;
        sql::execute(&mut conn,
            "INSERT INTO jobs(id,build_id,target,target_config,status,plan_revision_id)
             SELECT gen_random_uuid(),b.id,req->>'key','{\"executor\":\"buildkit\"}','succeeded',$2
             FROM builds b CROSS JOIN jsonb_array_elements(b.target_requirements) req WHERE b.id=$1",
            params![prior,plan]).await?;
        sql::execute(&mut conn,
            "INSERT INTO image_executions(id,workspace_id,project_id,job_id,source_manifest_id,plan_revision_id,
                status,build_token_hash,publish_token_hash,spec,candidate_repository,destination_repository,tags,deadline_at)
             SELECT gen_random_uuid(),b.workspace_id,b.project_id,j.id,b.source_manifest_id,j.plan_revision_id,
                    'succeeded','private-build','private-publish','{}','private-candidate','private-destination','{}',now()
             FROM builds b JOIN jobs j ON j.build_id=b.id WHERE b.id=$1",params![prior]).await?;
        sql::execute(&mut conn,
            "INSERT INTO image_artifacts(id,workspace_id,project_id,job_id,execution_id,repository,digest,platforms)
             SELECT gen_random_uuid(),workspace_id,project_id,job_id,id,'private-repo','sha256:'||repeat('d',64),'[]'
             FROM image_executions WHERE plan_revision_id=$1",params![plan]).await?;
        let hints = sql::scalars::<Value>(&mut conn,include_str!("build_experience.sql"),params![next]).await?;
        assert_eq!(hints.len(),32);
        for (hint,req) in hints.iter().zip(requirements.as_array().unwrap()) {
            assert_eq!(hint["target"],req["key"]);
            assert_eq!(hint["same_commit"],true);
            assert!(!hint.to_string().contains("private-"));
        }
        sql::execute(&mut conn,
            "UPDATE image_executions SET cancel_requested=true
             WHERE job_id=(SELECT id FROM jobs WHERE build_id=$1 AND target='app-32')",params![prior]).await?;
        let hints = sql::scalars::<Value>(&mut conn,include_str!("build_experience.sql"),params![next]).await?;
        assert_eq!(hints.len(),31);
        assert_eq!(hints[0]["target"],"app-31");
        Ok(())
    }.await;
    db.close().await?;
    result
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn initial_planning_reads_only_completed_matching_evidence() -> Result<()> {
    let db = Database::new().await?;
    let result = async {
        let mut conn = db.pool.clone();
        let release = db.release("5.0.0").await?;
        let prior = db.build(release).await?;
        db.resolve(prior,&"a".repeat(40)).await?;
        let (job,_) = db.artifact(prior).await?;
        let plan = Uuid::new_v4();
        sql::execute(&mut conn,
            "INSERT INTO plan_revisions(id,build_id,run_id,revision,source_manifest_id,contents,sha256)
             SELECT $1,b.id,r.id,0,b.source_manifest_id,'{}',repeat('c',64)
             FROM builds b JOIN planning_runs r ON r.build_id=b.id WHERE b.id=$2",
            params![plan,prior]).await?;
        sql::execute(&mut conn,"UPDATE jobs SET target_config=$2,plan_revision_id=$3 WHERE id=$1",
            params![job,json!({"steps":[{"run":"cargo build --token=private-history"},{"run":"private-history"}]}),plan]).await?;
        sql::execute(&mut conn,"UPDATE attempts SET plan_revision_id=$2 WHERE job_id=$1",params![job,plan]).await?;
        sql::execute(&mut conn,
            "INSERT INTO step_runs(attempt_id,step_index,name,phase,status,exit_code)
             SELECT a.id,n,'private-history','build','succeeded',0 FROM attempts a
             CROSS JOIN generate_series(0,1) n WHERE a.job_id=$1",params![job]).await?;
        sql::execute(&mut conn,
            "INSERT INTO attempts(id,job_id,node_id,lease_token,lease_expires_at,status,command_id,error,created_at,source_manifest_id)
             SELECT gen_random_uuid(),job_id,node_id,'private-history',now(),'failed',gen_random_uuid(),'private-history',
                    created_at-interval '1 second',source_manifest_id FROM attempts WHERE job_id=$1",params![job]).await?;
        sql::execute(&mut conn,"UPDATE builds SET current_plan_id=$2,finished_at=now() WHERE id=$1",params![prior,plan]).await?;
        // 同一引用最近 40 次构建属于别的目标。旧的 cli 结果仍应命中。
        sql::execute(&mut conn,
            "INSERT INTO builds(id,project_id,release_id,release_version,requested_ref,source_repository_url,
                    target_requirements,source_manifest_id,commit_sha,status,finished_at)
             SELECT gen_random_uuid(),b.project_id,b.release_id,b.release_version,b.requested_ref,b.source_repository_url,
                    jsonb_set(b.target_requirements,'{0,key}','\"other\"'),b.source_manifest_id,b.commit_sha,'succeeded',now()
             FROM builds b CROSS JOIN generate_series(1,40) n WHERE b.id=$1",
             params![prior]).await?;
        let next = db.build(release).await?;
        db.resolve(next,&"b".repeat(40)).await?;
        let run: Uuid = sql::scalar(&mut conn,"SELECT id FROM planning_runs WHERE build_id=$1",params![next]).await?;
        let read = async || -> Result<Value> {
            Ok(db.store.planning_intent_context(run).await?.context["build_experience"].clone())
        };
        let evidence = read().await?;
        assert_eq!(evidence.as_array().map(Vec::len),Some(1),"{evidence}");
        assert_eq!(evidence[0]["target"],"cli");
        assert_eq!(evidence[0]["same_commit"],false);
        assert_eq!(evidence[0]["prior_failures"],json!(["execution"]));
        assert_eq!(evidence[0]["steps"],json!([{"phase":"build","tool":"cargo"}]));
        assert!(!evidence.to_string().contains("private-history"));
        for (reference, repository, arch) in [
            ("feature","https://example.com/repo.git","amd64"),
            ("main","https://example.org/other.git","amd64"),
            ("main","https://example.com/repo.git","arm64"),
        ] {
            let other = Uuid::new_v4();
            sql::execute(&mut conn,
                "INSERT INTO builds(id,project_id,release_id,release_version,requested_ref,source_repository_url,target_requirements)
                 SELECT $2,project_id,release_id,release_version,$3,$4,
                     jsonb_set(target_requirements,'{0,arch}',to_jsonb($5::text)) FROM builds WHERE id=$1",
                params![next,other,reference,repository,arch]).await?;
            let hints = sql::scalars::<Value>(&mut conn, include_str!("build_experience.sql"), params![other]).await?;
            assert!(hints.is_empty(),"{reference} {repository} {arch}");
        }
        for change in [
            "UPDATE builds SET status='replanning' WHERE id=$1",
            "UPDATE builds SET finished_at=NULL WHERE id=$1",
            "UPDATE attempts SET plan_revision_id=NULL WHERE job_id IN (SELECT id FROM jobs WHERE build_id=$1)",
        ] {
            let mut tx = conn.transaction().await?;
            sql::execute(&mut tx,change,params![prior]).await?;
            let hints = sql::scalars::<Value>(&mut tx,include_str!("build_experience.sql"),params![next]).await?;
            assert!(hints.is_empty(),"{change}");
            tx.rollback().await?;
        }
        sql::execute(&mut conn,"UPDATE planning_runs SET purpose='revision' WHERE id=$1",params![run]).await?;
        assert!(read().await?.is_null());
        Ok(())
    }.await;
    db.close().await?;
    result
}
