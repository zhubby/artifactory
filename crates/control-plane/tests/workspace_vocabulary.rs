//! [INPUT]: 依赖隔离 PostgreSQL 和控制平面迁移清单。
//! [OUTPUT]: 验证旧库改名后保留身份、构建快照、审计、通知权限和投递来源。
//! [POS]: 从最后一版租户结构升级的回归入口。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use artifactory_control_plane::store::MIGRATIONS;
use artifactory_database::{PoolSettings, connect, migrate, params, sql, validate, with_options};
use serde_json::{Value, json};
use toasty::migration::MigrationSet;
use uuid::Uuid;

#[tokio::test]
#[ignore = "requires ARTIFACTORY_TEST_DATABASE_URL"]
async fn workspace_migration_keeps_identity_and_notification_authorization() -> anyhow::Result<()> {
    let url = std::env::var("ARTIFACTORY_TEST_DATABASE_URL")?;
    let mut admin = connect(&url, Default::default(), PoolSettings::new(1)).await?;
    let schema = format!("migration_{}", Uuid::new_v4().simple());
    sql::execute(&mut admin, &format!("CREATE SCHEMA {schema}"), params![]).await?;
    let result = async {
        let scoped = with_options(&url, &[("search_path", &schema)])?;
        let mut db = connect(&scoped, Default::default(), PoolSettings::new(2)).await?;
        let migrations = MIGRATIONS.migrations();
        let cutoff = migrations.iter().position(|migration| migration.id() == 2026121101).unwrap();
        migrate(&db, &MigrationSet::new(&migrations[..cutoff])).await?;
        let owner = Uuid::new_v4();
        let member = Uuid::new_v4();
        let workspace = Uuid::new_v4();
        let project = Uuid::new_v4();
        let build = Uuid::new_v4();
        let mut tx = db.transaction().await?;
        sql::execute(&mut tx,
            "INSERT INTO users(id,username,password_hash,role,display_name) VALUES
             ($1,'owner','unused','admin','Owner'),($2,'member','unused','viewer','Member')",
            params![owner, member]).await?;
        sql::execute(&mut tx,
            "INSERT INTO tenants(id,name,slug,owner_id,created_by,creation_key)
             VALUES($1,'Original workspace','original-route',$2,$2,$1)",
            params![workspace, owner]).await?;
        sql::execute(&mut tx,
            "INSERT INTO tenant_members(tenant_id,user_id,role) VALUES($1,$2,'owner'),($1,$3,'member')",
            params![workspace, owner, member]).await?;
        sql::execute(&mut tx,
            "INSERT INTO projects(id,tenant_id,name,repository_url) VALUES($1,$2,'Build project','https://example.com/repo.git')",
            params![project, workspace]).await?;
        sql::execute(&mut tx,
            "WITH r AS (
               INSERT INTO releases(id,project_id,version) VALUES(gen_random_uuid(),$2,'1.2.3') RETURNING id,version
             )
             INSERT INTO builds(id,project_id,requested_ref,status,source_repository_url,release_id,release_version)
             SELECT $1,$2,'main','canceled','https://example.com/repo.git',id,version FROM r",
            params![build, project]).await?;
        sql::execute(&mut tx,
            "INSERT INTO audit_events(tenant_id,actor,action,resource_id,details)
             VALUES($1,$2::text,'tenant_member_added',$3::text,jsonb_build_object('tenant_id',$1::uuid,'scope','tenant'))",
            params![workspace, owner, member]).await?;
        let event: Uuid = sql::scalar(&mut tx,
            "INSERT INTO notification_events(event_key,event_type,category,severity,tenant_id,
                 resource_type,resource_id,aggregate_key,aggregate_version,payload)
             VALUES('permission:test:1','permission.member.changed','permission','warning',$1,
                 'tenant_admin',$1,'permission:test',1,jsonb_build_object('tenant_slug','original-route','scope','tenant'))
             RETURNING id",
            params![workspace]).await?;
        sql::execute(&mut tx,
            "INSERT INTO notification_inbox(user_id,aggregate_key,event_id,category,event_type,severity,
                 tenant_id,resource_type,resource_id,payload,occurred_at,updated_at,content_revision,first_received_revision,read_revision)
             SELECT $1,aggregate_key,id,category,event_type,severity,tenant_id,resource_type,resource_id,
                 payload,occurred_at,occurred_at,1,1,1 FROM notification_events WHERE id=$2",
            params![owner, event]).await?;
        let endpoint: Uuid = sql::scalar(&mut tx,
            "INSERT INTO notification_webhooks(tenant_id,created_by,name,url,secret_encrypted)
             VALUES($1,$2,'Migration endpoint','https://example.org/hooks','unused') RETURNING id",
            params![workspace, owner]).await?;
        let delivery: Uuid = sql::scalar(&mut tx,
            "INSERT INTO notification_deliveries(channel,endpoint_id,generation,event_type)
             VALUES('webhook',$1,1,'notification.test') RETURNING id",
            params![endpoint]).await?;
        tx.commit().await?;

        migrate(&db, &MIGRATIONS).await?;
        validate(&db, &MIGRATIONS).await?;
        let slug: String = sql::scalar(&mut db, "SELECT slug FROM workspaces WHERE id=$1", params![workspace]).await?;
        assert_eq!(slug, "original-route");
        let build_workspace: String = sql::scalar(&mut db,
            "SELECT planning_context->>'workspace_id' FROM builds WHERE id=$1 AND project_id=$2 AND workspace_id=$3",
            params![build, project, workspace]).await?;
        assert_eq!(build_workspace, workspace.to_string());
        let audit: Value = sql::scalar(&mut db,
            "SELECT details FROM audit_events WHERE workspace_id=$1 AND action='workspace_member_added'",
            params![workspace]).await?;
        assert_eq!(audit, json!({"workspace_id":workspace,"scope":"workspace"}));
        let notification: Value = sql::scalar(&mut db,
            "SELECT jsonb_build_object('kind',i.resource_type,'payload',e.payload,'read_revision',i.read_revision,
                 'legacy_webhook_source',e.legacy_webhook_source,
                 'owner_can_read',notification_user_can_read($2,i.workspace_id,i.project_id,i.resource_type,i.resource_id),
                 'member_can_read',notification_user_can_read($3,i.workspace_id,i.project_id,i.resource_type,i.resource_id))
             FROM notification_inbox i JOIN notification_events e ON e.id=i.event_id
             WHERE e.id=$1 AND i.user_id=$2 AND i.aggregate_key='permission:test'",
            params![event, owner, member]).await?;
        assert_eq!(notification, json!({
            "kind":"workspace_admin",
            "payload":{"workspace_slug":"original-route","scope":"workspace"},
            "read_revision":1,
            "legacy_webhook_source":true,
            "owner_can_read":true,
            "member_can_read":false
        }));
        let legacy_delivery: bool = sql::scalar(&mut db,
            "SELECT legacy_webhook_source FROM notification_deliveries WHERE id=$1",
            params![delivery]).await?;
        assert!(legacy_delivery);
        let new_event: bool = sql::scalar(&mut db,
            "INSERT INTO notification_events(event_key,event_type,category,severity,workspace_id,
                 resource_type,resource_id,aggregate_key,aggregate_version,payload)
             VALUES('permission:test:2','permission.member.changed','permission','warning',$1,
                 'workspace_admin',$1,'permission:test',2,'{}') RETURNING legacy_webhook_source",
            params![workspace]).await?;
        assert!(!new_event);
        let new_delivery: bool = sql::scalar(&mut db,
            "INSERT INTO notification_deliveries(channel,endpoint_id,generation,event_type)
             VALUES('webhook',$1,1,'notification.test') RETURNING legacy_webhook_source",
            params![endpoint]).await?;
        assert!(!new_delivery);
        let other_workspace = Uuid::new_v4();
        let mut tx = db.transaction().await?;
        sql::execute(&mut tx,
            "INSERT INTO workspaces(id,name,owner_id,created_by,creation_key) VALUES($1,'测试工作空间',$2,$2,$1)",
            params![other_workspace, owner]).await?;
        sql::execute(&mut tx, "INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,'owner')",
            params![other_workspace, owner]).await?;
        tx.commit().await?;
        let new_slug: String = sql::scalar(&mut db, "SELECT slug FROM workspaces WHERE id=$1", params![other_workspace]).await?;
        assert!(new_slug.starts_with("workspace-"));
        assert!(sql::execute(&mut db,
            "INSERT INTO project_members(workspace_id,project_id,user_id,role) VALUES($1,$2,$3,'viewer')",
            params![other_workspace, project, owner]).await.is_err());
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
