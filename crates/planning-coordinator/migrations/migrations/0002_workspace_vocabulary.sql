-- [INPUT]: 依赖规划基线中的项目归属与运行。
-- [OUTPUT]: 工作空间命名用于项目归属、运行和复合外键。
-- [POS]: 原位迁移规划库，保留项目 UUID 和运行关联。
-- [PROTOCOL]: Update this header on change, then check AGENTS.md
ALTER TABLE planning_project_tenants RENAME TO planning_project_workspaces;
ALTER TABLE planning_project_workspaces RENAME COLUMN tenant_id TO workspace_id;
ALTER TABLE planning_runs RENAME COLUMN tenant_id TO workspace_id;

ALTER TABLE planning_project_workspaces RENAME CONSTRAINT planning_project_tenants_pkey TO planning_project_workspaces_pkey;
ALTER TABLE planning_project_workspaces RENAME CONSTRAINT planning_project_tenants_project_id_tenant_id_key TO planning_project_workspaces_project_id_workspace_id_key;
ALTER TABLE planning_runs RENAME CONSTRAINT planning_runs_project_id_tenant_id_fkey TO planning_runs_project_id_workspace_id_fkey;
ALTER INDEX planning_runs_tenant RENAME TO planning_runs_workspace;
