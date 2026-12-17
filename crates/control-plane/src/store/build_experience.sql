-- [INPUT]: 当前构建与同项目、同仓库、同引用的既有执行证据。
-- [OUTPUT]: 每个目标按完成时间检索最近一次符合要求的成功执行。
-- [POS]: 初次规划只接收有限事实。排除历史命令、自由文本和认证材料。
-- [PROTOCOL]: Update this header on change, then check AGENTS.md
WITH matching AS (
    SELECT prior.*,req->>'kind' AS kind,ordinal
    FROM builds cur
    CROSS JOIN LATERAL jsonb_array_elements(cur.target_requirements) WITH ORDINALITY AS requested(req,ordinal)
    CROSS JOIN LATERAL (
        SELECT j.target,j.id AS job,j.target_config,b.number,b.revision_count,b.source_manifest_id,
               b.commit_sha=cur.commit_sha AS same_commit,a.id AS attempt
        FROM builds b
        JOIN jobs j ON j.build_id=b.id AND j.target=req->>'key' AND j.status='succeeded'
        JOIN plan_revisions p ON p.id=j.plan_revision_id AND p.build_id=b.id
            AND p.source_manifest_id=b.source_manifest_id
        JOIN source_manifests s ON s.id=b.source_manifest_id AND s.project_id=b.project_id
            AND s.commit_sha=b.commit_sha
        LEFT JOIN LATERAL (
            SELECT id,status,source_manifest_id,plan_revision_id FROM attempts
            WHERE job_id=j.id AND req->>'kind'='native'
            ORDER BY created_at DESC,id DESC LIMIT 1
        ) a ON true
        LEFT JOIN LATERAL (
            SELECT id,status,source_manifest_id,plan_revision_id,cancel_requested
            FROM image_executions WHERE job_id=j.id AND operation='build' AND req->>'kind'='image'
            ORDER BY created_at DESC,id DESC LIMIT 1
        ) e ON true
        WHERE b.workspace_id=cur.workspace_id AND b.project_id=cur.project_id AND b.id<>cur.id
          AND b.source_repository_url=cur.source_repository_url AND b.requested_ref=cur.requested_ref
          AND b.status='succeeded' AND NOT b.cancel_requested AND b.finished_at<=cur.created_at
          AND b.created_at<=cur.created_at AND EXISTS (
              SELECT 1 FROM jsonb_array_elements(b.target_requirements) old_req WHERE old_req=req
          ) AND (
              (a.status='succeeded' AND a.source_manifest_id=b.source_manifest_id AND a.plan_revision_id=p.id
               AND EXISTS (SELECT 1 FROM artifacts ar WHERE ar.attempt_id=a.id))
              OR (e.status='succeeded' AND NOT e.cancel_requested AND e.source_manifest_id=b.source_manifest_id
               AND e.plan_revision_id=p.id AND EXISTS (
                   SELECT 1 FROM image_artifacts i WHERE i.execution_id=e.id AND i.job_id=j.id))
          )
        ORDER BY b.finished_at DESC,b.id DESC LIMIT 1
    ) prior
    WHERE cur.id=$1
)
SELECT jsonb_strip_nulls(jsonb_build_object(
    'target',m.target,'kind',m.kind,'build_number',m.number,'same_commit',m.same_commit,
    'revisions',m.revision_count,
    'prior_failures',(SELECT jsonb_agg(DISTINCT failure_kind ORDER BY failure_kind)
        FROM (
            SELECT failure_kind FROM attempts WHERE job_id=m.job AND source_manifest_id=m.source_manifest_id AND status IN ('failed','lost')
            UNION ALL
            SELECT failure_kind FROM image_executions WHERE job_id=m.job AND source_manifest_id=m.source_manifest_id AND operation='build' AND status='failed'
        ) f WHERE failure_kind IS NOT NULL),
    'steps',(SELECT jsonb_agg(jsonb_build_object('phase',sr.phase,'tool',step.tool) ORDER BY sr.step_index)
        FROM step_runs sr JOIN LATERAL (
            SELECT split_part(ltrim(m.target_config->'steps'->sr.step_index->>'run'),' ',1) AS tool
        ) step ON true
        WHERE sr.attempt_id=m.attempt AND sr.status='succeeded' AND sr.exit_code=0
          AND sr.step_index BETWEEN 0 AND 11 AND sr.phase IN ('build','sign','verify')
          AND step.tool IN ('cargo','rustup','go','cmake','make','ninja','npm','pnpm','yarn','bun',
              'node','python','python3','pip','gradle','./gradlew','mvn','dotnet','xcodebuild',
              'swift','codesign','hdiutil','msbuild','signtool','flutter','uv','zig'))
)) FROM matching m ORDER BY m.ordinal
