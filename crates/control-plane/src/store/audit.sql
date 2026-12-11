-- [INPUT]: 依赖工作空间审计记录、账户和工作空间资源目录。
-- [OUTPUT]: 返回真实总数、按审计编号倒序的分页及完整筛选选项。
-- [POS]: 统一查询时刻与名称投影，隔离跨工作空间资源。
-- [PROTOCOL]: Update this header on change, then check AGENTS.md
WITH events AS (
    SELECT a.id,a.actor,a.action,a.resource_id,a.details,a.created_at,a.workspace_id,
        CASE
            WHEN normalized.action LIKE 'api_token_%' THEN 'api_token'
            WHEN normalized.action='emissary_pool_policy_changed' OR normalized.action LIKE 'pool_%' THEN 'pool'
            WHEN normalized.action IN ('enrollment_token_created','node_installation_created') THEN 'enrollment_token'
            WHEN normalized.action LIKE 'node_operation_%' THEN 'node_operation'
            WHEN normalized.action='emissary_node_target_changed' OR normalized.action LIKE 'node_%' THEN 'node'
            WHEN normalized.action LIKE 'credential_%' THEN 'credential'
            WHEN normalized.action LIKE 'storage_credential_%' THEN 'storage_credential'
            WHEN normalized.action LIKE 'project_%' THEN 'project'
            WHEN normalized.action LIKE 'workspace_member_%' OR normalized.action='workspace_owner_transferred' THEN 'member'
            WHEN normalized.action LIKE 'release_%' THEN 'release'
            WHEN normalized.action LIKE 'build_%' THEN 'build'
            WHEN normalized.action LIKE 'job_%' THEN 'job'
            WHEN normalized.action LIKE 'artifact_%' THEN 'artifact'
            WHEN normalized.action LIKE 'model_profile_%' THEN 'model_profile'
            WHEN normalized.action LIKE 'image_credential_%' THEN 'image_credential'
            WHEN normalized.action LIKE 'emissary_update_%' THEN 'emissary_update'
            WHEN normalized.action LIKE 'emissary_release_%' THEN 'emissary_release'
            WHEN normalized.action LIKE 'terminal_%' THEN 'terminal'
            WHEN normalized.action='signing_enabled_changed' THEN
                CASE a.details->>'resource'
                    WHEN 'credentials' THEN 'signing_credential'
                    WHEN 'versions' THEN 'signing_version'
                    WHEN 'profiles' THEN 'signing_profile'
                    ELSE 'unknown'
                END
            WHEN normalized.action='signing_version_created' OR normalized.action LIKE 'signing_credential_%' THEN 'signing_credential'
            WHEN normalized.action='signing_profile_created' THEN 'signing_profile'
            WHEN normalized.action='signing_material_acquired' THEN 'signing_version'
            WHEN normalized.action='signing_output_verified' THEN 'attempt'
            WHEN normalized.action LIKE 'workspace_%' THEN 'workspace'
            WHEN normalized.action IN ('password_changed','login','login_failed') THEN 'account'
            ELSE 'unknown'
        END AS resource_type,
        CASE WHEN a.actor ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            THEN a.actor::uuid END AS actor_uuid,
        CASE WHEN a.resource_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            THEN a.resource_id::uuid END AS resource_uuid
    FROM audit_events a
    CROSS JOIN LATERAL (SELECT replace(a.action,'.','_') AS action) normalized
    WHERE a.workspace_id=$1
), operators AS (
    SELECT e.*,
        COALESCE(NULLIF(u.display_name,''),u.username,n.name) AS actor_name,
        CASE
            WHEN e.actor IN ('publisher','terminal-runtime','enrollment','anonymous','emissary','system') THEN 'system'
            WHEN e.action IN ('signing_material_acquired','signing_output_verified') THEN 'node'
            WHEN u.id IS NOT NULL THEN 'user'
            WHEN n.id IS NOT NULL THEN 'node'
            ELSE 'unknown'
        END AS actor_type
    FROM events e
    LEFT JOIN users u ON u.id=e.actor_uuid
        AND e.action NOT IN ('signing_material_acquired','signing_output_verified')
    LEFT JOIN nodes n ON n.id=e.actor_uuid AND n.workspace_id=e.workspace_id AND u.id IS NULL
), resolved AS (
    SELECT e.id,e.actor,e.action,e.resource_id,e.details,e.created_at,
        e.actor_name,e.actor_type,e.resource_type,
        COALESCE(
            CASE WHEN e.action IN ('pool_deleted','credential_deleted','storage_credential_disabled')
                     THEN NULLIF(e.details->>'name','')
                 WHEN e.action IN ('pool_renamed','node_renamed')
                     THEN NULLIF(e.details->>'new_name','')
            END,
            CASE e.resource_type
                WHEN 'api_token' THEN tok.name
                WHEN 'pool' THEN pool.name
                WHEN 'enrollment_token' THEN enroll_pool.name
                WHEN 'node' THEN node.name
                WHEN 'node_operation' THEN op_node.name
                WHEN 'credential' THEN cred.name
                WHEN 'storage_credential' THEN storage.name
                WHEN 'project' THEN project.name
                WHEN 'member' THEN COALESCE(NULLIF(member.display_name,''),member.username)
                WHEN 'release' THEN CASE WHEN release.id IS NOT NULL
                    THEN concat_ws(' / ',release_project.name,release.version) END
                WHEN 'build' THEN CASE WHEN build.id IS NOT NULL
                    THEN concat_ws(' / ',build_project.name,'#'||build.number::text) END
                WHEN 'job' THEN job.target
                WHEN 'artifact' THEN artifact.path
                WHEN 'model_profile' THEN model.name
                WHEN 'image_credential' THEN image.name
                WHEN 'emissary_release' THEN emissary.version
                WHEN 'emissary_update' THEN CASE WHEN update_record.id IS NOT NULL
                    THEN concat_ws(' / ',update_node.name,update_release.version) END
                WHEN 'terminal' THEN terminal_node.name
                WHEN 'signing_credential' THEN signing.name
                WHEN 'signing_version' THEN version_credential.name
                WHEN 'signing_profile' THEN profile.name
                WHEN 'attempt' THEN attempt_job.target
                WHEN 'workspace' THEN workspace.name
                WHEN 'account' THEN e.actor_name
            END,
            CASE WHEN e.action='release_created' THEN NULLIF(e.details->>'version','')
                WHEN e.action='emissary_release_imported' THEN NULLIF(e.details->>'tag','')
                WHEN e.action='storage_credential_created' THEN NULLIF(e.details->>'name','')
                WHEN e.resource_type='signing_profile' THEN e.resource_id
            END
        ) AS resource_name
    FROM operators e
    LEFT JOIN api_tokens tok ON e.resource_type='api_token' AND tok.id=e.resource_uuid AND tok.workspace_id=e.workspace_id
    LEFT JOIN node_pools pool ON e.resource_type='pool' AND pool.id=e.resource_uuid AND pool.workspace_id=e.workspace_id
    LEFT JOIN enrollment_tokens enroll ON e.resource_type='enrollment_token' AND enroll.id=e.resource_uuid AND enroll.workspace_id=e.workspace_id
    LEFT JOIN node_pools enroll_pool ON enroll_pool.id=enroll.pool_id AND enroll_pool.workspace_id=e.workspace_id
    LEFT JOIN nodes node ON e.resource_type='node' AND node.id=e.resource_uuid AND node.workspace_id=e.workspace_id
    LEFT JOIN node_operations operation ON e.resource_type='node_operation' AND operation.id=e.resource_uuid AND operation.workspace_id=e.workspace_id
    LEFT JOIN nodes op_node ON op_node.id=operation.node_id AND op_node.workspace_id=e.workspace_id
    LEFT JOIN credentials cred ON e.resource_type='credential' AND cred.id=e.resource_uuid AND cred.workspace_id=e.workspace_id
    LEFT JOIN storage_credentials storage ON e.resource_type='storage_credential' AND storage.id=e.resource_uuid AND storage.workspace_id=e.workspace_id
    LEFT JOIN projects project ON e.resource_type='project' AND project.id=e.resource_uuid AND project.workspace_id=e.workspace_id
    LEFT JOIN users member ON e.resource_type='member' AND member.id=e.resource_uuid
    LEFT JOIN releases release ON e.resource_type='release' AND release.id=e.resource_uuid AND release.workspace_id=e.workspace_id
    LEFT JOIN projects release_project ON release_project.id=release.project_id AND release_project.workspace_id=e.workspace_id
    LEFT JOIN builds build ON e.resource_type='build' AND build.id=e.resource_uuid AND build.workspace_id=e.workspace_id
    LEFT JOIN projects build_project ON build_project.id=build.project_id AND build_project.workspace_id=e.workspace_id
    LEFT JOIN jobs job ON e.resource_type='job' AND job.id=e.resource_uuid AND job.workspace_id=e.workspace_id
    LEFT JOIN artifacts artifact ON e.resource_type='artifact' AND artifact.id=e.resource_uuid AND artifact.workspace_id=e.workspace_id
    LEFT JOIN model_profiles model ON e.resource_type='model_profile' AND model.id=e.resource_uuid AND model.workspace_id=e.workspace_id
    LEFT JOIN image_credentials image ON e.resource_type='image_credential' AND image.id=e.resource_uuid AND image.workspace_id=e.workspace_id
    LEFT JOIN emissary_releases emissary ON e.resource_type='emissary_release' AND emissary.id=e.resource_uuid AND emissary.workspace_id=e.workspace_id
    LEFT JOIN emissary_updates update_record ON e.resource_type='emissary_update' AND update_record.id=e.resource_uuid AND update_record.workspace_id=e.workspace_id
    LEFT JOIN nodes update_node ON update_node.id=update_record.node_id AND update_node.workspace_id=e.workspace_id
    LEFT JOIN emissary_releases update_release ON update_release.id=update_record.release_id AND update_release.workspace_id=e.workspace_id
    LEFT JOIN terminal_sessions terminal ON e.resource_type='terminal' AND terminal.id=e.resource_uuid AND terminal.workspace_id=e.workspace_id
    LEFT JOIN nodes terminal_node ON terminal_node.id=terminal.node_id AND terminal_node.workspace_id=e.workspace_id
    LEFT JOIN signing_credentials signing ON e.resource_type='signing_credential' AND signing.id=e.resource_uuid AND signing.workspace_id=e.workspace_id
    LEFT JOIN signing_versions version ON e.resource_type='signing_version' AND version.id=e.resource_uuid AND version.workspace_id=e.workspace_id
    LEFT JOIN signing_credentials version_credential ON version_credential.id=version.credential_id AND version_credential.workspace_id=e.workspace_id
    LEFT JOIN signing_profiles profile ON e.resource_type='signing_profile' AND profile.name=e.resource_id AND profile.workspace_id=e.workspace_id
    LEFT JOIN attempts attempt ON e.resource_type='attempt' AND attempt.id=e.resource_uuid AND attempt.workspace_id=e.workspace_id
    LEFT JOIN jobs attempt_job ON attempt_job.id=attempt.job_id AND attempt_job.workspace_id=e.workspace_id
    LEFT JOIN workspaces workspace ON e.resource_type='workspace' AND workspace.id=e.resource_uuid AND workspace.id=e.workspace_id
    WHERE ($3::text IS NULL OR e.action=$3)
        AND ($4::text IS NULL OR e.actor=$4)
        AND ($5::text IS NULL OR e.resource_type=$5)
        AND ($6::integer=0 OR e.created_at>=statement_timestamp()-make_interval(days=>$6))
), filtered AS (
    SELECT * FROM resolved
    WHERE $2::text IS NULL OR $2='' OR
        strpos(lower(concat_ws(' ',action,actor,actor_name,resource_id,resource_name,resource_type)),lower($2))>0
)
SELECT jsonb_build_object(
    'items',COALESCE((SELECT jsonb_agg(to_jsonb(page) ORDER BY page.id DESC) FROM
        (SELECT * FROM filtered ORDER BY id DESC LIMIT $7 OFFSET $8) page),'[]'::jsonb),
    'total',(SELECT count(*) FROM filtered),
    'actions',COALESCE((SELECT jsonb_agg(DISTINCT action ORDER BY action) FROM events),'[]'::jsonb),
    'actors',COALESCE((SELECT jsonb_agg(to_jsonb(actor) ORDER BY actor.name NULLS LAST,actor.id)
        FROM (SELECT actor AS id,max(actor_name) AS name FROM operators GROUP BY actor) actor),'[]'::jsonb),
    'resource_types',COALESCE((SELECT jsonb_agg(DISTINCT resource_type ORDER BY resource_type) FROM events),'[]'::jsonb)
)
