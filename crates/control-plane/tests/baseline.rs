//! [INPUT]: 依赖隔离 PostgreSQL、旧版本基线身份和当前初始化基线。
//! [OUTPUT]: 验证双模式追加迁移的旧执行默认值、基线身份与未知历史无损拒绝。
//! [POS]: 业务数据库安装与兼容升级边界回归。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use artifactory_control_plane::store::MIGRATIONS;

#[test]
fn new_baseline_has_a_distinct_identity() {
    let versions: Vec<_> = MIGRATIONS.migrations().iter().map(|m| m.id()).collect();
    assert_eq!(
        versions,
        vec![
            2026112101, 2026112201, 2026112301, 2026112302, 2026112303, 2026112401, 2026112402,
            2026112403, 2026112501, 2026112502, 2026112503, 2026120101, 2026120402, 2026120501,
            2026120502, 2026120503, 2026120601, 2026120602, 2026120603, 2026120701, 2026120703,
            2026120901, 2026120902, 2026120903, 2026121001, 2026121101, 2026121301, 2026121302,
            2026121901
        ]
    );
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn image_failure_migration_preserves_existing_rows_and_unknown_failures() -> anyhow::Result<()>
{
    use artifactory_database::{
        PoolSettings, connect, migrate, params, sql, validate, with_options,
    };
    use toasty::migration::{MigrationFile, MigrationSet};
    use uuid::Uuid;
    static BASELINE: MigrationSet = MigrationSet::new(&[MigrationFile::new(
        2026112101,
        "0000_baseline.sql",
        include_str!("../migrations/migrations/0000_baseline.sql"),
    )]);
    let url = std::env::var("ARTIFACTORY_TEST_DATABASE_URL")?;
    let mut admin = connect(&url, Default::default(), PoolSettings::new(1)).await?;
    let schema = format!("migration_{}", Uuid::new_v4().simple());
    sql::execute(&mut admin, &format!("CREATE SCHEMA {schema}"), params![]).await?;
    let result=async {
        let scoped=with_options(&url,&[("search_path",&schema)])?;
        let mut db=connect(&scoped,artifactory_control_plane::store::models(),PoolSettings::new(2)).await?;
        migrate(&db,&BASELINE).await?;
        let owner=Uuid::new_v4();
        let workspace=Uuid::new_v4();
        let mut tx=db.transaction().await?;
        sql::execute(&mut tx,"INSERT INTO users(id,username,password_hash,role) VALUES($1,'migration-owner','unused','admin')",params![owner]).await?;
        sql::execute(&mut tx,"INSERT INTO tenants(id,name,owner_id,created_by,creation_key) VALUES($1,'Migration Workspace',$2,$2,$1)",params![workspace,owner]).await?;
        sql::execute(&mut tx,"INSERT INTO tenant_members(tenant_id,user_id,role) VALUES($1,$2,'owner')",params![workspace,owner]).await?;
        tx.commit().await?;
        let project=Uuid::new_v4();
        let source=Uuid::new_v4();
        let build=Uuid::new_v4();
        let job=Uuid::new_v4();
        let execution=Uuid::new_v4();
        sql::execute(&mut db,"INSERT INTO projects(id,tenant_id,name,repository_url) VALUES($1,$2,'migration','https://example.com/repo.git')",params![project,workspace]).await?;
        sql::execute(&mut db,"INSERT INTO source_manifests(id,project_id,commit_sha,manifest,digest) VALUES($1,$2,$3,'{}',$4)",params![source,project,"0".repeat(40),"a".repeat(64)]).await?;
        sql::execute(&mut db,"WITH r AS (INSERT INTO releases(id,project_id,version) VALUES(gen_random_uuid(),$2,'1.2.3') RETURNING id,version) INSERT INTO builds(id,project_id,requested_ref,status,source_repository_url,release_id,release_version,source_manifest_id) SELECT $1,$2,'main','queued','https://example.com/repo.git',id,version,$3 FROM r",params![build,project,source]).await?;
        sql::execute(&mut db,"INSERT INTO jobs(id,build_id,target,target_config) VALUES($1,$2,'image','{\"executor\":\"buildkit\",\"os\":\"linux\",\"arch\":\"amd64\",\"image\":{\"name\":\"app\",\"platforms\":[\"linux/amd64\"]}}')",params![job,build]).await?;
        let repository=format!("{workspace}/{project}/builds/{}",execution.simple());
        sql::execute(&mut db,"INSERT INTO image_executions(id,tenant_id,project_id,job_id,source_manifest_id,build_token_hash,publish_token_hash,spec,candidate_repository,destination_repository,tags,deadline_at,status,error) VALUES($1,$2,$3,$4,$5,'build','publish','{}',$6,$6,ARRAY['candidate'],now(),'failed','legacy unclassified diagnostic')",params![execution,workspace,project,job,source,repository]).await?;
        let before:serde_json::Value=sql::scalar(&mut db,"SELECT to_jsonb(e)-'tenant_id' FROM image_executions e WHERE id=$1",params![execution]).await?;
        let slug:String=sql::scalar(&mut db,"SELECT slug FROM tenants WHERE id=$1",params![workspace]).await?;
        migrate(&db,&MIGRATIONS).await?;
        validate(&db,&MIGRATIONS).await?;
        migrate(&db,&MIGRATIONS).await?;
        for platform in ["linux/riscv64", "linux/arm/v7", "linux/arm/v6", "multi"] {
            sql::execute(&mut db,"INSERT INTO image_platforms(execution_id,platform,pod_uid) VALUES($1,$2,$3)",params![execution,platform,Uuid::new_v4()]).await?;
        }
        assert!(sql::execute(&mut db,"INSERT INTO image_platforms(execution_id,platform,pod_uid) VALUES($1,'linux/arm',$2)",params![execution,Uuid::new_v4()]).await.is_err());
        let indexes:i64=sql::scalar(&mut db,"SELECT count(*) FROM pg_indexes WHERE schemaname=current_schema() AND indexname IN ('builds_project_created_at','builds_project_finished_at')",params![]).await?;
        assert_eq!(indexes,2);
        let preserved_builds:i64=sql::scalar(&mut db,"SELECT count(*) FROM builds WHERE id=$1",params![build]).await?;
        assert_eq!(preserved_builds,1);
        let after:serde_json::Value=sql::scalar(&mut db,"SELECT to_jsonb(e) FROM image_executions e WHERE id=$1",params![execution]).await?;
        assert!(after["failure_kind"].is_null());
        assert_eq!(after["control_aggregation"],false);
        assert_eq!(after["aggregation_verified"],false);
        assert_eq!(after["aggregation_generation"],0);
        assert!(after["aggregation_token"].is_null());
        assert!(after["aggregation_expires_at"].is_null());
        let mut original=after.as_object().unwrap().clone();
        original.remove("failure_kind");
        for column in ["control_aggregation", "aggregation_verified", "aggregation_token", "aggregation_generation", "aggregation_expires_at"] {
            original.remove(column);
        }
        assert_eq!(original.remove("workspace_id"),Some(serde_json::json!(workspace)));
        assert_eq!(serde_json::Value::Object(original),before);
        let membership:(String,String)=sql::tuple(&mut db,"SELECT w.slug,m.role FROM workspaces w JOIN workspace_members m ON m.workspace_id=w.id WHERE w.id=$1 AND m.user_id=$2",params![workspace,owner]).await?;
        assert_eq!(membership,(slug,"owner".into()));
        assert!(sql::execute(&mut db,"UPDATE image_executions SET failure_kind='unrecognized' WHERE id=$1",params![execution]).await.is_err());
        Ok::<_,anyhow::Error>(())
    }.await;
    sql::execute(
        &mut admin,
        &format!("DROP SCHEMA {schema} CASCADE"),
        params![],
    )
    .await?;
    result
}

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn legacy_baseline_is_rejected_without_changing_its_data() -> anyhow::Result<()> {
    use artifactory_database::{
        PoolSettings, connect, migrate, params, sql, validate, with_options,
    };
    use toasty::migration::{MigrationFile, MigrationSet};

    static LEGACY: MigrationSet = MigrationSet::new(&[MigrationFile::new(
        2026112001,
        "0000_baseline.sql",
        "CREATE TABLE legacy_planning_data(id bigint PRIMARY KEY,value text NOT NULL);
         INSERT INTO legacy_planning_data VALUES(1,'preserve-existing-instance');",
    )]);
    let url = std::env::var("ARTIFACTORY_TEST_DATABASE_URL")?;
    let mut admin = connect(&url, Default::default(), PoolSettings::new(1)).await?;
    let schema = format!("baseline_{}", uuid::Uuid::new_v4().simple());
    sql::execute(&mut admin, &format!("CREATE SCHEMA {schema}"), params![]).await?;
    let result = async {
        let scoped = with_options(&url, &[("search_path", &schema)])?;
        let mut db = connect(&scoped, Default::default(), PoolSettings::new(2)).await?;
        migrate(&db, &LEGACY).await?;
        // 启动校验只比较已应用身份；旧数据不能被新 SQL 重新解释。
        for error in [
            validate(&db, &MIGRATIONS).await.unwrap_err(),
            migrate(&db, &MIGRATIONS).await.unwrap_err(),
        ] {
            assert!(error.to_string().contains("unrecognized database migration"));
        }
        let record: String = sql::scalar(
            &mut db,
            "SELECT value FROM legacy_planning_data WHERE id=1",
            params![],
        ).await?;
        assert_eq!(record, "preserve-existing-instance");
        let version: i64 = sql::scalar(
            &mut db,
            "SELECT id FROM __toasty_migrations",
            params![],
        ).await?;
        assert_eq!(version, 2026112001);
        let created: bool = sql::scalar(
            &mut db,
            "SELECT EXISTS(SELECT 1 FROM pg_class WHERE relnamespace=current_schema()::regnamespace AND relname='planning_intents')",
            params![],
        ).await?;
        assert!(!created, "rejected startup must not create new planning tables");
        Ok::<_, anyhow::Error>(())
    }.await;
    sql::execute(
        &mut admin,
        &format!("DROP SCHEMA {schema} CASCADE"),
        params![],
    )
    .await?;
    result
}
