-- [INPUT]: 依赖受权构建、源码阶段、ACP 工单及既有规划、设备和归档历史。
-- [OUTPUT]: 投影规划事件、ACP 回执与源码准备摘要。Control 本地核验单独展示。
-- [POS]: 只读取业务事实；不重建已丢失的历史日志。
-- [PROTOCOL]: Update this header on change, then check AGENTS.md
WITH build AS MATERIALIZED (
    SELECT id,workspace_id,status,created_at,finished_at,source_manifest_id,source_preparation_version FROM builds WHERE id=$1 AND workspace_id=$2
), source AS MATERIALIZED (
    SELECT s.id,s.status,s.created_at,s.progress,s.source_execution,s.result,s.pinned_ref_oid,
           CASE WHEN b.source_preparation_version=2 AND s.status='succeeded' THEN
               (SELECT min(r.created_at) FROM planning_runs r WHERE r.build_id=b.id AND r.purpose='initial')
               ELSE coalesce(m.created_at,CASE WHEN s.status IN ('failed','canceled') THEN b.finished_at END) END AS finished_at
    FROM source_tasks s JOIN build b ON s.build_id=b.id
    LEFT JOIN source_manifests m ON m.id=b.source_manifest_id
), runs AS MATERIALIZED (
    SELECT r.id,r.state,r.purpose,r.calls,r.created_at,r.finished_at,r.model_config->>'model' AS model,
           r.source_preparation,r.source_preparation_events
    FROM planning_runs r JOIN build b ON r.build_id=b.id WHERE NOT r.control_verification
), preparation AS MATERIALIZED (
    SELECT r.id,jsonb_strip_nulls(jsonb_build_object(
               'run_id',r.id,'generation',r.source_preparation->'generation',
               'pod_uid',r.source_preparation->'pod_uid','pod_name',r.source_preparation->'pod_name',
               'current_stage',r.source_preparation->'current_stage','current_state',coalesce(r.source_preparation->'current_state',r.source_preparation->'state'),
               'ready_at',r.source_preparation->'ready_at','started_at',r.source_preparation->'started_at',
               'updated_at',r.source_preparation->'updated_at',
               'diagnostic',CASE WHEN r.source_preparation->'diagnostic' IS NOT NULL THEN jsonb_build_object(
                   'stage',r.source_preparation#>'{diagnostic,stage}','code',r.source_preparation#>'{diagnostic,code}') END
           )) AS summary,
           (SELECT coalesce(jsonb_agg(jsonb_build_object(
               'execution',jsonb_build_object('generation',e#>'{execution,generation}','uid',e#>'{execution,uid}','name',e#>'{execution,name}'),
               'progress',jsonb_build_object('sequence',e#>'{progress,sequence}','stage',e#>'{progress,stage}','state',e#>'{progress,state}'),
               'created_at',e->'created_at')),'[]'::jsonb)
            FROM jsonb_array_elements(r.source_preparation_events) e WHERE e->'progress' IS NOT NULL) AS events
    FROM runs r WHERE r.purpose NOT IN ('placement','artifact_verification') ORDER BY r.created_at DESC,r.id DESC LIMIT 1
), jobs AS MATERIALIZED (
    SELECT j.id,j.target,j.created_at FROM jobs j JOIN build b ON j.build_id=b.id
), attempts AS MATERIALIZED (
    SELECT a.id,a.created_at,a.started_at,a.finished_at,a.status,a.plan_revision_id,j.target,n.name AS node
    FROM attempts a JOIN jobs j ON a.job_id=j.id JOIN nodes n ON a.node_id=n.id
), images AS MATERIALIZED (
    SELECT e.id,e.created_at,e.finished_at,e.status,e.plan_revision_id,j.target
    FROM image_executions e JOIN jobs j ON e.job_id=j.id WHERE e.operation='build'
), events AS (
    SELECT 'build/created' AS id,'source' AS stage,'created' AS action,'completed' AS status,b.created_at AS at,
           jsonb_build_object('actor','control') AS details FROM build b
    UNION ALL
    SELECT 'source/queued','source','source_queued','completed',s.created_at,jsonb_build_object('actor','control') FROM source s
    UNION ALL
    SELECT 'source/'||(e->>'attempt')||'/'||(e->>'sequence'),'source','source_'||(e->>'stage'),
           CASE WHEN e->>'state'='completed' THEN 'succeeded' ELSE 'running' END,(e->>'created_at')::timestamptz,
           jsonb_build_object('actor',e->>'pod','attempt',e->'attempt','sequence',e->'sequence')
    FROM source s CROSS JOIN LATERAL jsonb_array_elements(s.progress) e
    UNION ALL
    SELECT 'source/finished','source',CASE WHEN s.status='succeeded' AND (SELECT source_preparation_version FROM build)=2 THEN 'source_resolved' ELSE 'source_finished' END,s.status,s.finished_at,
           jsonb_build_object('actor','source','commit_sha',s.pinned_ref_oid,
               'code',s.result#>'{diagnostic,code}','source_stage',s.result#>'{diagnostic,stage}')
    FROM source s WHERE s.finished_at IS NOT NULL
    UNION ALL
    SELECT 'preparation/'||r.id||'/'||(e#>>'{execution,generation}')||'/'||(e#>>'{progress,sequence}'),
           'source','source_'||(e#>>'{progress,stage}'),
           CASE WHEN e#>>'{progress,state}'='completed' THEN 'succeeded' ELSE 'running' END,
           (e->>'created_at')::timestamptz,
           jsonb_build_object('actor',e#>>'{execution,name}','generation',e#>'{execution,generation}',
               'sequence',e#>'{progress,sequence}','run_id',r.id)
    FROM runs r CROSS JOIN LATERAL jsonb_array_elements(r.source_preparation_events) e
    WHERE e->'progress' IS NOT NULL
    UNION ALL
    SELECT 'preparation/'||r.id||'/'||(e#>>'{execution,generation}')||'/ready','source','source_local_ready','succeeded',
           (e->>'created_at')::timestamptz,
           jsonb_build_object('actor',e#>>'{execution,name}','run_id',r.id,'generation',e#>'{execution,generation}')
    FROM runs r CROSS JOIN LATERAL jsonb_array_elements(r.source_preparation_events) e WHERE e->>'kind'='source_local_ready'
    UNION ALL
    SELECT 'planning/'||r.id||'/'||(e#>>'{execution,generation}')||'/started','planning','planning_started','running',
           (e->>'created_at')::timestamptz,
           jsonb_build_object('actor','planner','run_id',r.id,'generation',e#>'{execution,generation}')
    FROM runs r CROSS JOIN LATERAL jsonb_array_elements(r.source_preparation_events) e WHERE e->>'kind'='planning_started'
    UNION ALL
    SELECT 'planning/'||r.id||'/created','planning','planning_queued','queued',r.created_at,
           jsonb_build_object('actor','planner','purpose',r.purpose,'model',r.model,'run_id',r.id) FROM runs r
    UNION ALL
    SELECT 'planning/'||r.id||'/finished','planning','planning_finished',r.state,r.finished_at,
           jsonb_build_object('actor','planner','purpose',r.purpose,'model',r.model,'calls',r.calls,'run_id',r.id)
    FROM runs r WHERE r.finished_at IS NOT NULL
    UNION ALL
    SELECT 'acp/'||d.id||'/'||e.phase,
           CASE task.kind WHEN 'maintenance' THEN 'dispatch' WHEN 'artifact_smoke' THEN 'artifacts' ELSE 'planning' END,
           'acp_'||task.kind||'_'||e.phase,
           CASE WHEN e.phase='finished' AND d.state='succeeded'
                AND d.source_trial_observation IS NOT NULL
                AND d.source_trial_observation->>'exit_code' IS DISTINCT FROM '0'
                THEN 'failed' ELSE e.status END,e.at,
           jsonb_strip_nulls(jsonb_build_object('task_id',d.id,'adapter_id',d.adapter_id,'state',e.status,
               'purpose',CASE WHEN task.kind<>'diagnostic' THEN task.kind END,
               'target',CASE WHEN task.kind<>'diagnostic' THEN coalesce(d.preflight_target,a.target) END,
               'node_id',CASE WHEN task.kind<>'diagnostic' THEN d.node_id END,
               'artifact_id',d.source_trial#>'{artifact,artifact_id}',
               'source_trial_recipe',d.source_trial->'recipe')) ||
           CASE WHEN e.phase='finished' AND d.state='succeeded' THEN
               jsonb_strip_nulls(jsonb_build_object('summary',d.result->'summary',
                   'evidence_ids',d.result->'evidence_ids','preflight_observation',d.preflight_observation,
                   'source_trial_observation',d.source_trial_observation,
                   'maintenance_observation',d.maintenance_observation))
           ELSE '{}'::jsonb END
    FROM acp_diagnostic_tasks d JOIN build b ON d.build_id=b.id AND d.workspace_id=b.workspace_id
    LEFT JOIN attempts a ON a.id=d.attempt_id
    CROSS JOIN LATERAL (VALUES (CASE
        WHEN d.maintenance IS NOT NULL THEN 'maintenance'
        WHEN d.source_trial->'artifact' IS NOT NULL THEN 'artifact_smoke'
        WHEN d.source_trial IS NOT NULL THEN 'source_trial'
        WHEN d.preflight_target IS NOT NULL THEN 'preflight'
        ELSE 'diagnostic'
    END)) task(kind)
    CROSS JOIN LATERAL (VALUES
        ('queued','queued',d.created_at),
        ('started','running',d.started_at),
        ('finished',d.state,d.finished_at)
    ) e(phase,status,at)
    WHERE e.at IS NOT NULL
    UNION ALL
    SELECT 'acp/'||m.id||'/'||e.phase,'dispatch','acp_maintenance_'||e.phase,e.status,e.at,
           jsonb_strip_nulls(jsonb_build_object('task_id',m.id,'target',m.target,'node_id',d.node_id,
               'adapter_id',d.adapter_id,
               'maintenance_observation',CASE WHEN e.phase='finished' THEN d.maintenance_observation END))
    FROM acp_maintenance_requests m JOIN build b ON b.id=m.build_id
    JOIN acp_diagnostic_tasks d ON d.id=m.task_id AND d.workspace_id=b.workspace_id
    CROSS JOIN LATERAL (VALUES
        ('queued','queued',m.created_at),
        ('started','running',greatest(m.created_at,d.started_at)),
        ('finished',d.state,d.finished_at)
    ) e(phase,status,at)
    WHERE e.at IS NOT NULL AND (e.phase<>'started' OR d.started_at IS NOT NULL)
    UNION ALL
    SELECT 'plan/'||p.id,'planning','plan_accepted','succeeded',p.created_at,
           jsonb_build_object('actor','control','revision',p.revision,'plan_id',p.id)
    FROM plan_revisions p JOIN build b ON p.build_id=b.id
    UNION ALL
    SELECT 'job/'||j.id,'dispatch','target_queued','queued',j.created_at,
           jsonb_build_object('actor','scheduler','target',j.target) FROM jobs j
    UNION ALL
    SELECT 'attempt/'||a.id||'/assigned','dispatch','node_assigned','succeeded',a.created_at,
           jsonb_build_object('actor',a.node,'target',a.target,'attempt_id',a.id,'plan_id',a.plan_revision_id) FROM attempts a
    UNION ALL
    SELECT 'attempt/'||a.id||'/started','execution','execution_started','running',a.started_at,
           jsonb_build_object('actor',a.node,'target',a.target,'attempt_id',a.id,'plan_id',a.plan_revision_id)
    FROM attempts a WHERE a.started_at IS NOT NULL
    UNION ALL
    SELECT 'attempt/'||a.id||'/finished','execution','execution_finished',a.status,a.finished_at,
           jsonb_build_object('actor',a.node,'target',a.target,'attempt_id',a.id,'plan_id',a.plan_revision_id)
    FROM attempts a WHERE a.finished_at IS NOT NULL
    UNION ALL
    SELECT 'step/'||a.id||'/'||s.step_index||'/started','execution','step_started','running',s.started_at,
           jsonb_build_object('actor',a.node,'target',a.target,'step',s.name,'phase',s.phase,'attempt_id',a.id,'plan_id',a.plan_revision_id)
    FROM step_runs s JOIN attempts a ON s.attempt_id=a.id
    UNION ALL
    SELECT 'step/'||a.id||'/'||s.step_index||'/finished','execution','step_finished',s.status,s.finished_at,
           jsonb_build_object('actor',a.node,'target',a.target,'step',s.name,'phase',s.phase,'exit_code',s.exit_code,'attempt_id',a.id,'plan_id',a.plan_revision_id)
    FROM step_runs s JOIN attempts a ON s.attempt_id=a.id WHERE s.finished_at IS NOT NULL
    UNION ALL
    SELECT 'image/'||e.id||'/created','dispatch','image_preparing','queued',e.created_at,
           jsonb_build_object('actor','buildkit','target',e.target,'execution_id',e.id,'plan_id',e.plan_revision_id) FROM images e
    UNION ALL
    SELECT 'image/'||e.id||'/finished','execution','image_finished',e.status,e.finished_at,
           jsonb_build_object('actor','buildkit','target',e.target,'execution_id',e.id,'plan_id',e.plan_revision_id)
    FROM images e WHERE e.finished_at IS NOT NULL
    UNION ALL
    SELECT 'artifact/'||f.id,'artifacts','artifact_registered','succeeded',f.created_at,
           jsonb_build_object('actor','storage','target',a.target,'path',f.path,'sha256',f.sha256,'attempt_id',a.id)
    FROM artifacts f JOIN attempts a ON f.attempt_id=a.id
    UNION ALL
    SELECT 'image-artifact/'||f.id,'artifacts','image_registered','succeeded',f.created_at,
           jsonb_build_object('actor','registry','target',e.target,'digest',f.digest,'execution_id',e.id)
    FROM image_artifacts f JOIN images e ON f.execution_id=e.id
    UNION ALL
    SELECT 'build/finished','build','build_finished',b.status,b.finished_at,
           jsonb_build_object('actor','control') FROM build b WHERE b.finished_at IS NOT NULL
), limited AS MATERIALIZED (
    SELECT * FROM events ORDER BY at DESC,id DESC LIMIT 501
), displayed AS (
    SELECT * FROM limited ORDER BY at DESC,id DESC LIMIT 500
)
SELECT jsonb_build_object(
    'build_id',b.id,
    'generated_at',clock_timestamp(),
    'source',(SELECT jsonb_build_object('status',s.status,'created_at',s.created_at,'finished_at',s.finished_at,
        'attempt',s.source_execution->'attempt','pod',s.source_execution->'name',
        'protocol_version',b.source_preparation_version,
        'preparation',(SELECT p.summary||jsonb_build_object('run_id',p.id,'events',p.events) FROM preparation p),
        'history_available',jsonb_array_length(s.progress)>0 OR EXISTS(SELECT 1 FROM preparation p WHERE p.summary->'generation' IS NOT NULL),
        'diagnostic',coalesce((SELECT p.summary->'diagnostic' FROM preparation p),
            CASE WHEN s.result->'diagnostic' IS NOT NULL THEN jsonb_build_object(
            'stage',s.result#>'{diagnostic,stage}','code',s.result#>'{diagnostic,code}') END)) FROM source s),
    'events',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'stage',stage,'action',action,'status',status,
        'created_at',at,'details',details) ORDER BY at,id) FROM displayed),'[]'::jsonb),
    'truncated',(SELECT count(*)>500 FROM limited)
) FROM build b
