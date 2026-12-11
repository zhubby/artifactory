-- [INPUT]: 依赖业务库现有迁移历史及工作空间边界约束。
-- [OUTPUT]: 改名工作空间表、列及约束，迁移通知和审计的业务术语。
-- [POS]: 原位迁移业务库，沿用已有 UUID、slug 和引用。
-- [PROTOCOL]: Update this header on change, then check AGENTS.md

-- 工作空间表和归属列。
ALTER TABLE deleted_tenants RENAME TO deleted_workspaces;
ALTER TABLE tenant_invitations RENAME TO workspace_invitations;
ALTER TABLE tenant_members RENAME TO workspace_members;
ALTER TABLE tenants RENAME TO workspaces;

ALTER TABLE acp_diagnostic_tasks RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE api_tokens RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE artifacts RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE attempt_events RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE attempts RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE audit_events RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE build_trigger_rule_revisions RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE build_trigger_runs RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE builds RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE credentials RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE deleted_projects RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE emissary_releases RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE emissary_updates RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE enrollment_tokens RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE image_artifacts RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE image_credentials RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE image_executions RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE jobs RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE lifecycle_operations RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE log_chunks RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE model_profiles RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE node_operations RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE node_pools RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE nodes RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE notification_events RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE notification_inbox RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE notification_webhooks RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE plan_revisions RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE planning_events RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE planning_runs RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE project_build_triggers RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE project_members RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE project_node_grants RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE project_pool_grants RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE projects RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE publish_attempts RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE releases RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE signing_credentials RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE signing_evidence RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE signing_profiles RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE signing_versions RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE source_manifests RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE source_tasks RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE step_runs RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE storage_credentials RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE workspace_invitations RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE workspace_members RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE terminal_sessions RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE uploads RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE webhook_deliveries RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE workspace_tasks RENAME COLUMN tenant_id TO workspace_id;

-- 约束、独立索引和触发器的名称。
ALTER TABLE acp_diagnostic_tasks RENAME CONSTRAINT acp_diagnostic_tasks_tenant_id_fkey TO acp_diagnostic_tasks_workspace_id_fkey;
ALTER TABLE api_tokens RENAME CONSTRAINT api_tokens_tenant_id_fkey TO api_tokens_workspace_id_fkey;
ALTER TABLE artifacts RENAME CONSTRAINT artifacts_tenant_id_fkey TO artifacts_workspace_id_fkey;
ALTER TABLE attempt_events RENAME CONSTRAINT attempt_events_tenant_id_fkey TO attempt_events_workspace_id_fkey;
ALTER TABLE attempts RENAME CONSTRAINT attempts_tenant_id_fkey TO attempts_workspace_id_fkey;
ALTER TABLE attempts RENAME CONSTRAINT attempts_tenant_identity TO attempts_workspace_identity;
ALTER TABLE audit_events RENAME CONSTRAINT audit_events_tenant_id_fkey TO audit_events_workspace_id_fkey;
ALTER TABLE build_trigger_rule_revisions RENAME CONSTRAINT build_trigger_rule_revisions_tenant_id_project_id_fkey TO build_trigger_rule_revisions_workspace_id_project_id_fkey;
ALTER TABLE build_trigger_runs RENAME CONSTRAINT build_trigger_runs_tenant_id_project_id_fkey TO build_trigger_runs_workspace_id_project_id_fkey;
ALTER TABLE build_trigger_runs RENAME CONSTRAINT build_trigger_runs_tenant_id_project_id_release_id_fkey TO build_trigger_runs_workspace_id_project_id_release_id_fkey;
ALTER TABLE builds RENAME CONSTRAINT builds_tenant_id_fkey TO builds_workspace_id_fkey;
ALTER TABLE builds RENAME CONSTRAINT builds_tenant_id_project_id_release_id_fkey TO builds_workspace_id_project_id_release_id_fkey;
ALTER TABLE credentials RENAME CONSTRAINT credentials_tenant_id_fkey TO credentials_workspace_id_fkey;
ALTER TABLE deleted_projects RENAME CONSTRAINT deleted_projects_tenant_id_slug_key TO deleted_projects_workspace_id_slug_key;
ALTER TABLE deleted_workspaces RENAME CONSTRAINT deleted_tenants_pkey TO deleted_workspaces_pkey;
ALTER TABLE deleted_workspaces RENAME CONSTRAINT deleted_tenants_slug_key TO deleted_workspaces_slug_key;
ALTER TABLE emissary_releases RENAME CONSTRAINT emissary_releases_tenant_id_fkey TO emissary_releases_workspace_id_fkey;
ALTER TABLE emissary_releases RENAME CONSTRAINT emissary_releases_tenant_id_manifest_hash_key TO emissary_releases_workspace_id_manifest_hash_key;
ALTER TABLE emissary_releases RENAME CONSTRAINT emissary_releases_tenant_id_version_key TO emissary_releases_workspace_id_version_key;
ALTER TABLE emissary_updates RENAME CONSTRAINT emissary_updates_tenant_id_fkey TO emissary_updates_workspace_id_fkey;
ALTER TABLE enrollment_tokens RENAME CONSTRAINT enrollment_tokens_tenant_id_fkey TO enrollment_tokens_workspace_id_fkey;
ALTER TABLE image_artifacts RENAME CONSTRAINT image_artifacts_tenant_id_fkey TO image_artifacts_workspace_id_fkey;
ALTER TABLE image_credentials RENAME CONSTRAINT image_credentials_tenant_id_fkey TO image_credentials_workspace_id_fkey;
ALTER TABLE image_executions RENAME CONSTRAINT image_executions_tenant_id_fkey TO image_executions_workspace_id_fkey;
ALTER TABLE jobs RENAME CONSTRAINT jobs_tenant_id_fkey TO jobs_workspace_id_fkey;
ALTER TABLE log_chunks RENAME CONSTRAINT log_chunks_tenant_id_fkey TO log_chunks_workspace_id_fkey;
ALTER TABLE model_profiles RENAME CONSTRAINT model_profiles_tenant_id_fkey TO model_profiles_workspace_id_fkey;
ALTER TABLE model_profiles RENAME CONSTRAINT model_profiles_tenant_id_name_key TO model_profiles_workspace_id_name_key;
ALTER TABLE node_operations RENAME CONSTRAINT node_operations_tenant_id_fkey TO node_operations_workspace_id_fkey;
ALTER TABLE node_operations RENAME CONSTRAINT node_operations_tenant_id_node_id_request_id_key TO node_operations_workspace_id_node_id_request_id_key;
ALTER TABLE node_pools RENAME CONSTRAINT node_pools_tenant_id_fkey TO node_pools_workspace_id_fkey;
ALTER TABLE node_pools RENAME CONSTRAINT node_pools_tenant_id_name_key TO node_pools_workspace_id_name_key;
ALTER TABLE nodes RENAME CONSTRAINT nodes_tenant_id_fkey TO nodes_workspace_id_fkey;
ALTER TABLE notification_webhooks RENAME CONSTRAINT notification_webhooks_tenant_id_fkey TO notification_webhooks_workspace_id_fkey;
ALTER TABLE plan_revisions RENAME CONSTRAINT plan_revisions_tenant_id_fkey TO plan_revisions_workspace_id_fkey;
ALTER TABLE planning_events RENAME CONSTRAINT planning_events_tenant_id_fkey TO planning_events_workspace_id_fkey;
ALTER TABLE planning_runs RENAME CONSTRAINT planning_runs_tenant_id_fkey TO planning_runs_workspace_id_fkey;
ALTER TABLE project_build_triggers RENAME CONSTRAINT project_build_triggers_tenant_id_project_id_fkey TO project_build_triggers_workspace_id_project_id_fkey;
ALTER TABLE project_members RENAME CONSTRAINT project_members_tenant_id_user_id_fkey TO project_members_workspace_id_user_id_fkey;
ALTER TABLE projects RENAME CONSTRAINT projects_tenant_id_fkey TO projects_workspace_id_fkey;
ALTER TABLE projects RENAME CONSTRAINT projects_tenant_identity TO projects_workspace_identity;
ALTER TABLE publish_attempts RENAME CONSTRAINT publish_attempts_tenant_id_fkey TO publish_attempts_workspace_id_fkey;
ALTER TABLE releases RENAME CONSTRAINT releases_tenant_id_fkey TO releases_workspace_id_fkey;
ALTER TABLE releases RENAME CONSTRAINT releases_tenant_id_project_id_id_key TO releases_workspace_id_project_id_id_key;
ALTER TABLE signing_credentials RENAME CONSTRAINT signing_credentials_tenant_id_fkey TO signing_credentials_workspace_id_fkey;
ALTER TABLE signing_credentials RENAME CONSTRAINT signing_credentials_tenant_id_id_key TO signing_credentials_workspace_id_id_key;
ALTER TABLE signing_credentials RENAME CONSTRAINT signing_credentials_tenant_id_name_key TO signing_credentials_workspace_id_name_key;
ALTER TABLE signing_evidence RENAME CONSTRAINT signing_evidence_tenant_id_attempt_id_fkey TO signing_evidence_workspace_id_attempt_id_fkey;
ALTER TABLE signing_profiles RENAME CONSTRAINT signing_profiles_tenant_id_credential_id_fkey TO signing_profiles_workspace_id_credential_id_fkey;
ALTER TABLE signing_profiles RENAME CONSTRAINT signing_profiles_tenant_id_fkey TO signing_profiles_workspace_id_fkey;
ALTER TABLE signing_versions RENAME CONSTRAINT signing_versions_tenant_id_credential_id_fkey TO signing_versions_workspace_id_credential_id_fkey;
ALTER TABLE signing_versions RENAME CONSTRAINT signing_versions_tenant_id_id_key TO signing_versions_workspace_id_id_key;
ALTER TABLE source_manifests RENAME CONSTRAINT source_manifests_tenant_id_project_id_fkey TO source_manifests_workspace_id_project_id_fkey;
ALTER TABLE source_manifests RENAME CONSTRAINT source_manifests_tenant_id_project_id_id_key TO source_manifests_workspace_id_project_id_id_key;
ALTER TABLE source_tasks RENAME CONSTRAINT source_tasks_tenant_id_project_id_fkey TO source_tasks_workspace_id_project_id_fkey;
ALTER TABLE step_runs RENAME CONSTRAINT step_runs_tenant_id_fkey TO step_runs_workspace_id_fkey;
ALTER TABLE storage_credentials RENAME CONSTRAINT storage_credentials_tenant_id_fkey TO storage_credentials_workspace_id_fkey;
ALTER TABLE workspace_invitations RENAME CONSTRAINT tenant_invitations_accepted_by_fkey TO workspace_invitations_accepted_by_fkey;
ALTER TABLE workspace_invitations RENAME CONSTRAINT tenant_invitations_created_by_fkey TO workspace_invitations_created_by_fkey;
ALTER TABLE workspace_invitations RENAME CONSTRAINT tenant_invitations_pkey TO workspace_invitations_pkey;
ALTER TABLE workspace_invitations RENAME CONSTRAINT tenant_invitations_role_check TO workspace_invitations_role_check;
ALTER TABLE workspace_invitations RENAME CONSTRAINT tenant_invitations_tenant_id_fkey TO workspace_invitations_workspace_id_fkey;
ALTER TABLE workspace_invitations RENAME CONSTRAINT tenant_invitations_token_hash_key TO workspace_invitations_token_hash_key;
ALTER TABLE workspace_members RENAME CONSTRAINT tenant_members_pkey TO workspace_members_pkey;
ALTER TABLE workspace_members RENAME CONSTRAINT tenant_members_role_check TO workspace_members_role_check;
ALTER TABLE workspace_members RENAME CONSTRAINT tenant_members_tenant_id_fkey TO workspace_members_workspace_id_fkey;
ALTER TABLE workspace_members RENAME CONSTRAINT tenant_members_user_id_fkey TO workspace_members_user_id_fkey;
ALTER TABLE workspace_members RENAME CONSTRAINT tenant_owner_check TO workspace_owner_check;
ALTER TABLE workspaces RENAME CONSTRAINT tenant_owner_check TO workspace_owner_check;
ALTER TABLE workspaces RENAME CONSTRAINT tenants_created_by_creation_key_key TO workspaces_created_by_creation_key_key;
ALTER TABLE workspaces RENAME CONSTRAINT tenants_created_by_fkey TO workspaces_created_by_fkey;
ALTER TABLE workspaces RENAME CONSTRAINT tenants_name_check TO workspaces_name_check;
ALTER TABLE workspaces RENAME CONSTRAINT tenants_owner_id_fkey TO workspaces_owner_id_fkey;
ALTER TABLE workspaces RENAME CONSTRAINT tenants_pkey TO workspaces_pkey;
ALTER TABLE workspaces RENAME CONSTRAINT tenants_slug_format TO workspaces_slug_format;
ALTER TABLE workspaces RENAME CONSTRAINT tenants_status_check TO workspaces_status_check;
ALTER TABLE uploads RENAME CONSTRAINT uploads_tenant_id_fkey TO uploads_workspace_id_fkey;
ALTER TABLE webhook_deliveries RENAME CONSTRAINT webhook_deliveries_tenant_id_project_id_fkey TO webhook_deliveries_workspace_id_project_id_fkey;

ALTER INDEX api_tokens_tenant RENAME TO api_tokens_workspace;
ALTER INDEX artifacts_tenant RENAME TO artifacts_workspace;
ALTER INDEX attempt_events_tenant RENAME TO attempt_events_workspace;
ALTER INDEX attempts_tenant RENAME TO attempts_workspace;
ALTER INDEX audit_tenant RENAME TO audit_workspace;
ALTER INDEX builds_tenant RENAME TO builds_workspace;
ALTER INDEX credentials_tenant RENAME TO credentials_workspace;
ALTER INDEX emissary_releases_tenant RENAME TO emissary_releases_workspace;
ALTER INDEX emissary_updates_tenant RENAME TO emissary_updates_workspace;
ALTER INDEX enrollment_tokens_tenant RENAME TO enrollment_tokens_workspace;
ALTER INDEX invitations_tenant RENAME TO invitations_workspace;
ALTER INDEX jobs_tenant RENAME TO jobs_workspace;
ALTER INDEX log_chunks_tenant RENAME TO log_chunks_workspace;
ALTER INDEX model_profiles_tenant RENAME TO model_profiles_workspace;
ALTER INDEX node_pools_tenant RENAME TO node_pools_workspace;
ALTER INDEX nodes_tenant RENAME TO nodes_workspace;
ALTER INDEX plan_revisions_tenant RENAME TO plan_revisions_workspace;
ALTER INDEX planning_events_tenant RENAME TO planning_events_workspace;
ALTER INDEX planning_runs_tenant RENAME TO planning_runs_workspace;
ALTER INDEX projects_tenant RENAME TO projects_workspace;
ALTER INDEX projects_tenant_slug_key RENAME TO projects_workspace_slug_key;
ALTER INDEX publish_attempts_tenant RENAME TO publish_attempts_workspace;
ALTER INDEX releases_tenant RENAME TO releases_workspace;
ALTER INDEX step_runs_tenant RENAME TO step_runs_workspace;
ALTER INDEX storage_credentials_tenant_created_idx RENAME TO storage_credentials_workspace_created_idx;
ALTER INDEX tenant_default_pool RENAME TO workspace_default_pool;
ALTER INDEX tenant_one_owner RENAME TO workspace_one_owner;
ALTER INDEX tenants_slug_key RENAME TO workspaces_slug_key;
ALTER INDEX uploads_tenant RENAME TO uploads_workspace;

ALTER TRIGGER tenant_immutable ON api_tokens RENAME TO workspace_immutable;
ALTER TRIGGER tenant_derive ON artifacts RENAME TO workspace_derive;
ALTER TRIGGER tenant_ref_upload ON artifacts RENAME TO workspace_ref_upload;
ALTER TRIGGER tenant_derive ON attempt_events RENAME TO workspace_derive;
ALTER TRIGGER tenant_derive ON attempts RENAME TO workspace_derive;
ALTER TRIGGER tenant_ref_node_id ON attempts RENAME TO workspace_ref_node_id;
ALTER TRIGGER tenant_ref_plan_revision_id ON attempts RENAME TO workspace_ref_plan_revision_id;
ALTER TRIGGER tenant_derive ON builds RENAME TO workspace_derive;
ALTER TRIGGER tenant_ref_current_plan_id ON builds RENAME TO workspace_ref_current_plan_id;
ALTER TRIGGER tenant_ref_source_credential_id ON builds RENAME TO workspace_ref_source_credential_id;
ALTER TRIGGER tenant_immutable ON credentials RENAME TO workspace_immutable;
ALTER TRIGGER tenant_link ON device_commands RENAME TO workspace_link;
ALTER TRIGGER tenant_immutable ON emissary_releases RENAME TO workspace_immutable;
ALTER TRIGGER tenant_derive ON emissary_updates RENAME TO workspace_derive;
ALTER TRIGGER tenant_ref_pool_id ON emissary_updates RENAME TO workspace_ref_pool_id;
ALTER TRIGGER tenant_ref_release_id ON emissary_updates RENAME TO workspace_ref_release_id;
ALTER TRIGGER tenant_ref_retry_of ON emissary_updates RENAME TO workspace_ref_retry_of;
ALTER TRIGGER tenant_derive ON enrollment_tokens RENAME TO workspace_derive;
ALTER TRIGGER image_tenant_guard ON image_credentials RENAME TO image_workspace_guard;
ALTER TRIGGER image_tenant_guard ON image_executions RENAME TO image_workspace_guard;
ALTER TRIGGER tenant_derive ON jobs RENAME TO workspace_derive;
ALTER TRIGGER tenant_ref_plan_revision_id ON jobs RENAME TO workspace_ref_plan_revision_id;
ALTER TRIGGER tenant_derive ON log_chunks RENAME TO workspace_derive;
ALTER TRIGGER tenant_immutable ON model_profiles RENAME TO workspace_immutable;
ALTER TRIGGER tenant_immutable ON node_pools RENAME TO workspace_immutable;
ALTER TRIGGER tenant_ref_emissary_target_release ON node_pools RENAME TO workspace_ref_emissary_target_release;
ALTER TRIGGER tenant_derive ON nodes RENAME TO workspace_derive;
ALTER TRIGGER tenant_ref_emissary_target_release ON nodes RENAME TO workspace_ref_emissary_target_release;
ALTER TRIGGER tenant_link ON placement_rounds RENAME TO workspace_link;
ALTER TRIGGER tenant_derive ON plan_revisions RENAME TO workspace_derive;
ALTER TRIGGER tenant_ref_run_id ON plan_revisions RENAME TO workspace_ref_run_id;
ALTER TRIGGER tenant_derive ON planning_events RENAME TO workspace_derive;
ALTER TRIGGER tenant_derive ON planning_runs RENAME TO workspace_derive;
ALTER TRIGGER tenant_ref_project_id ON project_members RENAME TO workspace_ref_project_id;
ALTER TRIGGER tenant_ref_node_id ON project_node_grants RENAME TO workspace_ref_node_id;
ALTER TRIGGER tenant_ref_project_id ON project_node_grants RENAME TO workspace_ref_project_id;
ALTER TRIGGER tenant_ref_pool_id ON project_pool_grants RENAME TO workspace_ref_pool_id;
ALTER TRIGGER tenant_ref_project_id ON project_pool_grants RENAME TO workspace_ref_project_id;
ALTER TRIGGER tenant_immutable ON projects RENAME TO workspace_immutable;
ALTER TRIGGER tenant_ref_credential_id ON projects RENAME TO workspace_ref_credential_id;
ALTER TRIGGER tenant_ref_model_profile_id ON projects RENAME TO workspace_ref_model_profile_id;
ALTER TRIGGER tenant_derive ON publish_attempts RENAME TO workspace_derive;
ALTER TRIGGER tenant_link ON release_artifacts RENAME TO workspace_link;
ALTER TRIGGER tenant_derive ON releases RENAME TO workspace_derive;
ALTER TRIGGER tenant_derive ON source_manifests RENAME TO workspace_derive;
ALTER TRIGGER tenant_derive ON source_tasks RENAME TO workspace_derive;
ALTER TRIGGER tenant_ref_credential_id ON source_tasks RENAME TO workspace_ref_credential_id;
ALTER TRIGGER tenant_derive ON step_runs RENAME TO workspace_derive;
ALTER TRIGGER notifications_tenant_member ON workspace_members RENAME TO notifications_workspace_member;
ALTER TRIGGER tenant_owner_check ON workspace_members RENAME TO workspace_owner_check;
ALTER TRIGGER notifications_cleanup_tenant ON workspaces RENAME TO notifications_cleanup_workspace;
ALTER TRIGGER random_tenant_slug ON workspaces RENAME TO random_workspace_slug;
ALTER TRIGGER tenant_owner_check ON workspaces RENAME TO workspace_owner_check;
ALTER TRIGGER tenant_derive ON uploads RENAME TO workspace_derive;

-- 触发器保留函数 OID，函数体更新下列固定函数中的表、列、JSON 键及业务术语。
ALTER FUNCTION assign_random_tenant_slug() RENAME TO assign_random_workspace_slug;
ALTER FUNCTION check_link_tenants() RENAME TO check_link_workspaces;
ALTER FUNCTION check_tenant_reference() RENAME TO check_workspace_reference;
ALTER FUNCTION derive_tenant() RENAME TO derive_workspace;
ALTER FUNCTION image_tenant_guard() RENAME TO image_workspace_guard;
ALTER FUNCTION immutable_tenant() RENAME TO immutable_workspace;
ALTER FUNCTION require_active_tenant(uuid) RENAME TO require_active_workspace;
ALTER FUNCTION verify_tenant_owner() RENAME TO verify_workspace_owner;

DO $rename_workspace$
DECLARE
    migration_function regprocedure;
    original_body text;
BEGIN
    FOREACH migration_function IN ARRAY ARRAY[
        'assign_build_number()'::regprocedure,
        'assign_random_workspace_slug()'::regprocedure,
        'assign_route_slug()'::regprocedure,
        'build_node_allowed(uuid, uuid)'::regprocedure,
        'check_link_workspaces()'::regprocedure,
        'check_workspace_reference()'::regprocedure,
        'derive_workspace()'::regprocedure,
        'freeze_build_access()'::regprocedure,
        'freeze_signing_defaults()'::regprocedure,
        'image_workspace_guard()'::regprocedure,
        'immutable_workspace()'::regprocedure,
        'notification_admin_audience(uuid, uuid)'::regprocedure,
        'notification_business_change()'::regprocedure,
        'notification_cleanup_resource()'::regprocedure,
        'notification_context(uuid, uuid)'::regprocedure,
        'notification_emit(text, text, text, uuid, uuid, text, uuid, text, jsonb, uuid[], boolean, boolean)'::regprocedure,
        'notification_scan_anomalies()'::regprocedure,
        'notification_user_can_read(uuid, uuid, uuid, text, uuid)'::regprocedure,
        'ota_release_admission()'::regprocedure,
        'project_node_allowed(uuid, uuid)'::regprocedure,
        'release_contract_guard()'::regprocedure,
        'release_delivery_scope()'::regprocedure,
        'require_active_project(uuid)'::regprocedure,
        'require_active_workspace(uuid)'::regprocedure,
        'source_execution_scope()'::regprocedure,
        'source_task_scope()'::regprocedure,
        'sync_project_grants()'::regprocedure,
        'verify_workspace_owner()'::regprocedure,
        'workspace_admission()'::regprocedure
    ] LOOP
        SELECT prosrc INTO STRICT original_body FROM pg_catalog.pg_proc WHERE oid = migration_function;
        EXECUTE replace(
            pg_get_functiondef(migration_function),
            original_body,
            replace(original_body, 'tenant', 'workspace')
        );
    END LOOP;
END;
$rename_workspace$;

-- 权限分类和业务快照。通知 ID、关联键、版本及阅读状态沿用原值。
-- CloudEvents 接收方按 source 和 id 去重。切换前创建的事件与测试投递沿用原 source。
ALTER TABLE notification_events ADD COLUMN legacy_webhook_source boolean NOT NULL DEFAULT true;
ALTER TABLE notification_events ALTER COLUMN legacy_webhook_source SET DEFAULT false;
ALTER TABLE notification_deliveries ADD COLUMN legacy_webhook_source boolean NOT NULL DEFAULT true;
ALTER TABLE notification_deliveries ALTER COLUMN legacy_webhook_source SET DEFAULT false;

CREATE FUNCTION pg_temp.rename_workspace_notification_context(value jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
    SELECT (value - 'tenant_id' - 'tenant_name' - 'tenant_slug')
        || CASE WHEN value ? 'tenant_id' THEN jsonb_build_object('workspace_id', value->'tenant_id') ELSE '{}'::jsonb END
        || CASE WHEN value ? 'tenant_name' THEN jsonb_build_object('workspace_name', value->'tenant_name') ELSE '{}'::jsonb END
        || CASE WHEN value ? 'tenant_slug' THEN jsonb_build_object('workspace_slug', value->'tenant_slug') ELSE '{}'::jsonb END
        || CASE WHEN value->>'scope'='tenant' THEN '{"scope":"workspace"}'::jsonb ELSE '{}'::jsonb END
$$;

UPDATE notification_events
SET resource_type = CASE resource_type WHEN 'tenant_admin' THEN 'workspace_admin' WHEN 'tenant' THEN 'workspace' ELSE resource_type END,
    payload = pg_temp.rename_workspace_notification_context(payload)
WHERE resource_type IN ('tenant', 'tenant_admin')
   OR payload ?| ARRAY['tenant_id', 'tenant_name', 'tenant_slug']
   OR payload->>'scope'='tenant';

UPDATE notification_inbox
SET resource_type = CASE resource_type WHEN 'tenant_admin' THEN 'workspace_admin' WHEN 'tenant' THEN 'workspace' ELSE resource_type END,
    payload = pg_temp.rename_workspace_notification_context(payload)
WHERE resource_type IN ('tenant', 'tenant_admin')
   OR payload ?| ARRAY['tenant_id', 'tenant_name', 'tenant_slug']
   OR payload->>'scope'='tenant';

UPDATE audit_events
SET action = regexp_replace(action, '^tenant([_.])', 'workspace\1')
WHERE action ~ '^tenant[_.]';

UPDATE audit_events
SET details = pg_temp.rename_workspace_notification_context(details)
WHERE details ?| ARRAY['tenant_id', 'tenant_name', 'tenant_slug']
   OR details->>'scope'='tenant';

UPDATE terminal_sessions SET reason='workspace_draining' WHERE reason='tenant_draining';
UPDATE audit_events
SET details = jsonb_set(details, '{reason}', '"workspace_draining"')
WHERE action='terminal_closed' AND details->>'reason'='tenant_draining';

-- 已持久化的构建访问快照继续使用原工作空间 UUID。
UPDATE builds
SET planning_context = (planning_context - 'tenant_id') || jsonb_build_object('workspace_id', planning_context->'tenant_id')
WHERE planning_context ? 'tenant_id';

DROP FUNCTION pg_temp.rename_workspace_notification_context(jsonb);
