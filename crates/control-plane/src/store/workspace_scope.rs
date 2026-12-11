//! [INPUT]: 依赖工作空间成员、项目角色和行锁。
//! [OUTPUT]: 提供当前成员角色、授权锁、资源范围及工作区读取。
//! [POS]: 签名和其他管理写入共用的工作空间边界。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
//! Workspace authority and membership. No request may choose a default workspace implicitly.
use super::ControlStore;
use crate::{
    auth::Auth,
    crypto,
    error::{ApiError, Result},
};
use artifactory_database::{params, sql};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NodeAccessMode {
    Pools,
    Nodes,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NodeAccess {
    pub mode: NodeAccessMode,
    pub ids: Vec<Uuid>,
}

impl ControlStore {
    pub fn for_auth(&self, auth: &Auth) -> Self {
        let mut store = self.clone();
        store.scope = Some(auth.clone());
        store
    }

    pub(crate) fn workspace(&self) -> Result<Uuid> {
        self.scope
            .as_ref()
            .map(|s| s.workspace_id)
            .ok_or(ApiError::WorkspaceRequired)
    }

    pub(crate) fn scoped_projects(&self) -> Option<Vec<Uuid>> {
        self.scope.as_ref().and_then(Auth::visible_projects)
    }

    pub(crate) fn scoped_admin(&self) -> bool {
        self.scope.as_ref().is_some_and(Auth::workspace_admin)
    }

    pub async fn authorize_workspace(&self, auth: &mut Auth, workspace: Uuid) -> Result<()> {
        let roles: Vec<(String, Option<Uuid>, Option<String>)> = sql::tuples(
            &mut self.pool.clone(),
            "SELECT member.role, project.id,
                    CASE WHEN member.role IN ('owner','admin') THEN 'admin' ELSE project.role END
             FROM workspace_members member
             LEFT JOIN LATERAL (
                 SELECT p.id, g.role
                 FROM projects p
                 LEFT JOIN project_members g ON g.project_id=p.id AND g.user_id=member.user_id
                 WHERE p.workspace_id=member.workspace_id
                   AND (member.role IN ('owner','admin') OR g.user_id IS NOT NULL)
             ) project ON true
             WHERE member.workspace_id=$1 AND member.user_id=$2",
            params![workspace, auth.user_id],
        )
        .await?;
        let (role, _, _) = roles.first().ok_or(ApiError::Forbidden)?;
        auth.workspace_id = workspace;
        auth.role = role.clone();
        auth.project_roles = roles
            .into_iter()
            .filter_map(|(_, project, role)| project.zip(role))
            .collect();
        Ok(())
    }

    /// Protect direct-ID endpoints before loading their contents. Lists additionally filter in SQL.
    pub async fn authorize_resource(&self, kind: &str, id: Uuid, auth: &Auth) -> Result<()> {
        let project_sql = match kind {
            "projects" => Some("SELECT id FROM projects WHERE id=$1"),
            "builds" => Some("SELECT project_id FROM builds WHERE id=$1"),
            "jobs" => Some(
                "SELECT b.project_id FROM jobs j JOIN builds b ON b.id=j.build_id WHERE j.id=$1",
            ),
            "attempts" => Some(
                "SELECT b.project_id FROM attempts a JOIN jobs j ON j.id=a.job_id JOIN builds b ON b.id=j.build_id WHERE a.id=$1",
            ),
            "artifacts" => Some(
                "SELECT b.project_id FROM artifacts ar JOIN attempts a ON a.id=ar.attempt_id JOIN jobs j ON j.id=a.job_id JOIN builds b ON b.id=j.build_id WHERE ar.id=$1",
            ),
            "image-executions" => Some("SELECT project_id FROM image_executions WHERE id=$1"),
            "releases" => Some("SELECT project_id FROM releases WHERE id=$1"),
            _ => None,
        };
        if let Some(query) = project_sql {
            let project: Uuid = sql::optional_scalar(&mut self.pool.clone(), query, params![id])
                .await?
                .ok_or(ApiError::NotFound)?;
            // 资源归属在此校验，处理器继续校验各项操作权限。
            if !auth
                .visible_projects()
                .unwrap_or_default()
                .contains(&project)
            {
                return Err(ApiError::Forbidden);
            }
            return Ok(());
        }
        let table = match kind {
            "nodes" => "nodes",
            "pools" => "node_pools",
            "model-profiles" => "model_profiles",
            "emissary-updates" => "emissary_updates",
            "emissary-releases" => "emissary_releases",
            "credentials" => "credentials",
            "storage-credentials" => "storage_credentials",
            _ => return Err(ApiError::Forbidden),
        };
        let owned: bool = sql::scalar(
            &mut self.pool.clone(),
            &format!("SELECT EXISTS(SELECT 1 FROM {table} WHERE id=$1 AND workspace_id=$2)"),
            params![id, auth.workspace_id],
        )
        .await?;
        if !owned {
            return Err(ApiError::NotFound);
        }
        if kind == "nodes" && !auth.workspace_admin() {
            let visible:bool=sql::scalar(&mut self.pool.clone(),"SELECT EXISTS(SELECT 1 FROM projects p WHERE p.id=ANY($2) AND project_node_allowed(p.id,$1))",params![id,auth.visible_projects().unwrap_or_default()]).await?;
            if !visible {
                return Err(ApiError::Forbidden);
            }
        } else if kind != "nodes" && !auth.workspace_admin() {
            return Err(ApiError::Forbidden);
        }
        Ok(())
    }

    pub(crate) async fn authorize_owned(&self, table: &str, id: Uuid) -> Result<()> {
        self.authorize_owned_with(&mut self.pool.clone(), table, id)
            .await
    }

    pub(super) async fn authorize_owned_with(
        &self,
        executor: &mut dyn toasty::db::Executor,
        table: &str,
        id: Uuid,
    ) -> Result<()> {
        // Table is selected by store code, never an HTTP field.
        let owned: bool = sql::scalar(
            executor,
            &format!("SELECT EXISTS(SELECT 1 FROM {table} WHERE id=$1 AND workspace_id=$2)"),
            params![id, self.workspace()?],
        )
        .await?;
        if !owned {
            return Err(ApiError::BadRequest(
                "resource must belong to current workspace".into(),
            ));
        }
        Ok(())
    }

    pub async fn workspaces(&self, user: Uuid) -> Result<Vec<Value>> {
        Ok(sql::scalars(&mut self.pool.clone(),"SELECT jsonb_build_object('id',t.id,'slug',t.slug,'name',t.name,'role',m.role,'owner_id',t.owner_id,'status',t.status,'archived_at',t.archived_at,'created_at',t.created_at) FROM workspaces t JOIN workspace_members m ON m.workspace_id=t.id WHERE m.user_id=$1 ORDER BY t.created_at,t.id",params![user]).await?)
    }

    /// Resolve only a current member's workspace. Unknown and inaccessible slugs are indistinguishable.
    pub async fn workspace_by_slug(&self, user: Uuid, slug: &str) -> Result<Value> {
        sql::optional_scalar(&mut self.pool.clone(), "SELECT jsonb_build_object('id',t.id,'slug',t.slug,'name',t.name,'role',m.role,'owner_id',t.owner_id,'status',t.status,'archived_at',t.archived_at,'created_at',t.created_at) FROM workspaces t JOIN workspace_members m ON m.workspace_id=t.id WHERE m.user_id=$1 AND t.slug=$2", params![user,slug]).await?.ok_or(ApiError::NotFound)
    }

    pub async fn workspace_slug(&self, id: Uuid) -> Result<String> {
        Ok(sql::scalar(
            &mut self.pool.clone(),
            "SELECT slug FROM workspaces WHERE id=$1",
            params![id],
        )
        .await?)
    }

    pub async fn create_workspace(&self, user: Uuid, name: &str, key: Uuid) -> Result<Uuid> {
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        // Serialize retries before creating the default pool, including simultaneous requests.
        sql::execute(
            &mut tx,
            "SELECT pg_advisory_xact_lock(hashtextextended($1,91))",
            params![format!("{user}:{key}")],
        )
        .await?;
        if let Some(id) = sql::optional_scalar::<Uuid>(
            &mut tx,
            "SELECT id FROM workspaces WHERE created_by=$1 AND creation_key=$2",
            params![user, key],
        )
        .await?
        {
            tx.commit().await?;
            return Ok(id);
        }
        let id = Uuid::new_v4();
        sql::execute(
            &mut tx,
            "INSERT INTO workspaces(id,name,owner_id,created_by,creation_key) VALUES($1,$2,$3,$3,$4)",
            params![id, name, user, key],
        )
        .await?;
        sql::execute(
            &mut tx,
            "INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,'owner')",
            params![id, user],
        )
        .await?;
        sql::execute(
            &mut tx,
            "INSERT INTO node_pools(id,workspace_id,name,is_default) VALUES($1,$2,'Default',true)",
            params![Uuid::new_v4(), id],
        )
        .await?;
        tx.commit().await?;
        Ok(id)
    }

    pub(crate) async fn bootstrap_workspace(&self, username: String) -> Result<()> {
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        sql::execute(
            &mut tx,
            "SELECT pg_advisory_xact_lock(724319912)",
            params![],
        )
        .await?;
        let retired: bool = sql::scalar(&mut tx,"SELECT EXISTS(SELECT 1 FROM deleted_workspaces WHERE id='00000000-0000-0000-0000-000000000001')",params![]).await?;
        if retired {
            tx.commit().await?;
            return Ok(());
        }
        let user: Uuid = sql::scalar(
            &mut tx,
            "SELECT id FROM users WHERE username=$1",
            params![username],
        )
        .await?;
        sql::execute(&mut tx,"INSERT INTO workspaces(id,name,owner_id,created_by,creation_key) VALUES('00000000-0000-0000-0000-000000000001','Default',$1,$1,'00000000-0000-0000-0000-000000000001') ON CONFLICT(id) DO NOTHING",params![user]).await?;
        // Only the initial bootstrap account is added. Subsequent startup cannot restore revoked authority.
        sql::execute(&mut tx,"INSERT INTO workspace_members(workspace_id,user_id,role) SELECT id,owner_id,'owner' FROM workspaces t WHERE t.id='00000000-0000-0000-0000-000000000001' AND t.owner_id=$1 AND t.status='active' AND NOT EXISTS(SELECT 1 FROM workspace_members m WHERE m.workspace_id=t.id) ON CONFLICT DO NOTHING",params![user]).await?;
        sql::execute(&mut tx,"INSERT INTO node_pools(id,workspace_id,name,is_default) SELECT '00000000-0000-0000-0000-000000000001',id,'Default',true FROM workspaces t WHERE t.id='00000000-0000-0000-0000-000000000001' AND t.status='active' AND NOT EXISTS(SELECT 1 FROM node_pools p WHERE p.id='00000000-0000-0000-0000-000000000001') ON CONFLICT(id) DO NOTHING",params![]).await?;
        tx.commit().await?;
        Ok(())
    }

    pub async fn workspace_members(&self) -> Result<Vec<Value>> {
        Ok(sql::scalars(&mut self.pool.clone(),"SELECT jsonb_build_object('id',u.id,'user_id',u.id,'username',u.username,'role',m.role,'created_at',m.created_at) FROM workspace_members m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=$1 ORDER BY m.created_at,u.id",params![self.workspace()?]).await?)
    }

    pub async fn add_member(&self, username: &str, role: &str) -> Result<Uuid> {
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        let workspace = self.workspace()?;
        self.lock_admin(&mut tx).await?;
        let user: Uuid = sql::optional_scalar(
            &mut tx,
            "SELECT id FROM users WHERE username=$1",
            params![username],
        )
        .await?
        .ok_or(ApiError::NotFound)?;
        sql::execute(&mut tx,"INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",params![workspace,user,role]).await?;
        tx.commit().await?;
        Ok(user)
    }

    pub(super) async fn lock_admin(&self, tx: &mut toasty::db::Transaction<'_>) -> Result<()> {
        let user = self
            .scope
            .as_ref()
            .ok_or(ApiError::WorkspaceRequired)?
            .user_id;
        sql::execute(
            tx,
            // Serialize membership changes without blocking task inserts' foreign-key locks.
            "SELECT id FROM workspaces WHERE id=$1 FOR NO KEY UPDATE",
            params![self.workspace()?],
        )
        .await?;
        sql::execute(
            tx,
            "SELECT require_active_workspace($1)",
            params![self.workspace()?],
        )
        .await?;
        let allowed:bool=sql::scalar(tx,"SELECT EXISTS(SELECT 1 FROM workspace_members WHERE workspace_id=$1 AND user_id=$2 AND role IN ('owner','admin'))",params![self.workspace()?,user]).await?;
        if !allowed {
            return Err(ApiError::Forbidden);
        }
        Ok(())
    }

    /// Serialize project administration with workspace revocation and other member changes.
    /// Lock the workspace first to keep the same ordering as workspace administration.
    pub(super) async fn lock_project_admin(
        &self,
        tx: &mut toasty::db::Transaction<'_>,
        project: Uuid,
    ) -> Result<bool> {
        let actor = self.scope.as_ref().ok_or(ApiError::WorkspaceRequired)?;
        actor.project(project, "admin")?;
        sql::execute(
            tx,
            "SELECT id FROM workspaces WHERE id=$1 FOR SHARE",
            params![self.workspace()?],
        )
        .await?;
        let found: Option<Uuid> = sql::optional_scalar(
            tx,
            "SELECT id FROM projects WHERE id=$1 AND workspace_id=$2 FOR UPDATE",
            params![project, self.workspace()?],
        )
        .await?;
        if found.is_none() {
            return Err(ApiError::NotFound);
        }
        sql::execute(tx, "SELECT require_active_project($1)", params![project]).await?;
        let role: Option<String> = sql::optional_scalar(
            tx,
            "SELECT CASE WHEN t.role IN ('owner','admin') THEN 'workspace_admin' ELSE m.role END FROM workspace_members t LEFT JOIN project_members m ON m.workspace_id=t.workspace_id AND m.user_id=t.user_id AND m.project_id=$3 WHERE t.workspace_id=$1 AND t.user_id=$2 AND (t.role IN ('owner','admin') OR m.role='admin')",
            params![self.workspace()?, actor.user_id, project],
        )
        .await?;
        match role.as_deref() {
            Some("workspace_admin") => Ok(true),
            Some("admin") => Ok(false),
            _ => Err(ApiError::Forbidden),
        }
    }

    pub async fn change_member(&self, user: Uuid, role: Option<&str>) -> Result<()> {
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        self.lock_admin(&mut tx).await?;
        let owner: Uuid = sql::scalar(
            &mut tx,
            "SELECT owner_id FROM workspaces WHERE id=$1",
            params![self.workspace()?],
        )
        .await?;
        if owner == user {
            return Err(ApiError::Conflict(
                "transfer ownership before changing the owner".into(),
            ));
        }
        if let Some(role) = role {
            sql::execute(
                &mut tx,
                "UPDATE workspace_members SET role=$3 WHERE workspace_id=$1 AND user_id=$2",
                params![self.workspace()?, user, role],
            )
            .await?;
        } else {
            sql::execute(
                &mut tx,
                "DELETE FROM workspace_members WHERE workspace_id=$1 AND user_id=$2",
                params![self.workspace()?, user],
            )
            .await?;
        }
        tx.commit().await?;
        Ok(())
    }

    pub async fn transfer_owner(&self, user: Uuid) -> Result<()> {
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        self.lock_admin(&mut tx).await?;
        let actor = self
            .scope
            .as_ref()
            .ok_or(ApiError::WorkspaceRequired)?
            .user_id;
        let owner: Uuid = sql::scalar(
            &mut tx,
            "SELECT owner_id FROM workspaces WHERE id=$1",
            params![self.workspace()?],
        )
        .await?;
        if owner != actor {
            return Err(ApiError::Forbidden);
        }
        let exists: bool = sql::scalar(
            &mut tx,
            "SELECT EXISTS(SELECT 1 FROM workspace_members WHERE workspace_id=$1 AND user_id=$2)",
            params![self.workspace()?, user],
        )
        .await?;
        if !exists {
            return Err(ApiError::BadRequest(
                "new owner must be a workspace member".into(),
            ));
        }
        sql::execute(
            &mut tx,
            "UPDATE workspace_members SET role='admin' WHERE workspace_id=$1 AND role='owner'",
            params![self.workspace()?],
        )
        .await?;
        sql::execute(
            &mut tx,
            "UPDATE workspace_members SET role='owner' WHERE workspace_id=$1 AND user_id=$2",
            params![self.workspace()?, user],
        )
        .await?;
        sql::execute(
            &mut tx,
            "UPDATE workspaces SET owner_id=$2 WHERE id=$1",
            params![self.workspace()?, user],
        )
        .await?;
        tx.commit().await?;
        Ok(())
    }

    pub async fn invitations(&self) -> Result<Vec<Value>> {
        Ok(sql::scalars(&mut self.pool.clone(),"SELECT to_jsonb(i)-'token_hash' FROM workspace_invitations i WHERE workspace_id=$1 ORDER BY created_at DESC LIMIT 100",params![self.workspace()?]).await?)
    }

    pub async fn invite(&self, role: &str) -> Result<Value> {
        let id = Uuid::new_v4();
        let token = crypto::token();
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        self.lock_admin(&mut tx).await?;
        sql::execute(&mut tx,"INSERT INTO workspace_invitations(id,workspace_id,token_hash,role,created_by) VALUES($1,$2,$3,$4,$5)",params![id,self.workspace()?,crypto::hash(&token),role,self.scope.as_ref().ok_or(ApiError::WorkspaceRequired)?.user_id]).await?;
        tx.commit().await?;
        Ok(json!({"id":id,"token":token,"expires_seconds":259200}))
    }

    pub async fn revoke_invitation(&self, id: Uuid) -> Result<()> {
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        self.lock_admin(&mut tx).await?;
        sql::execute(&mut tx,"UPDATE workspace_invitations SET revoked_at=coalesce(revoked_at,now()) WHERE id=$1 AND workspace_id=$2",params![id,self.workspace()?]).await?;
        tx.commit().await?;
        Ok(())
    }

    pub async fn invitation_preview(&self, token: &str) -> Result<Value> {
        sql::optional_scalar(&mut self.pool.clone(),"SELECT jsonb_build_object('workspace_id',t.id,'workspace_name',t.name,'role',i.role,'expires_at',i.expires_at,'available',i.revoked_at IS NULL AND i.accepted_at IS NULL AND i.expires_at>now()) FROM workspace_invitations i JOIN workspaces t ON t.id=i.workspace_id WHERE i.token_hash=$1",params![crypto::hash(token)]).await?.ok_or(ApiError::NotFound)
    }

    pub async fn accept_invitation(&self, token: &str, user: Uuid) -> Result<Uuid> {
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        let row:Value=sql::optional_scalar(&mut tx,"SELECT to_jsonb(i) FROM workspace_invitations i WHERE token_hash=$1 AND revoked_at IS NULL AND expires_at>now() AND accepted_at IS NULL FOR UPDATE",params![crypto::hash(token)]).await?.ok_or(ApiError::Conflict("invitation expired, revoked or already used".into()))?;
        let workspace = Uuid::parse_str(row["workspace_id"].as_str().ok_or(ApiError::NotFound)?)
            .map_err(anyhow::Error::from)?;
        sql::execute(&mut tx,"INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",params![workspace,user,row["role"].as_str().ok_or(ApiError::NotFound)?]).await?;
        sql::execute(
            &mut tx,
            "UPDATE workspace_invitations SET accepted_at=now(),accepted_by=$2 WHERE token_hash=$1",
            params![crypto::hash(token), user],
        )
        .await?;
        tx.commit().await?;
        Ok(workspace)
    }

    pub async fn project_members(&self, project: Uuid) -> Result<Vec<Value>> {
        Ok(sql::scalars(&mut self.pool.clone(),"SELECT jsonb_build_object('user_id',u.id,'username',u.username,'role',m.role,'created_at',m.created_at) FROM project_members m JOIN users u ON u.id=m.user_id WHERE m.project_id=$1 AND m.workspace_id=$2 ORDER BY m.created_at",params![project,self.workspace()?]).await?)
    }

    pub async fn set_project_member(
        &self,
        project: Uuid,
        user: Uuid,
        role: Option<&str>,
    ) -> Result<()> {
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        self.lock_project_admin(&mut tx, project).await?;
        if let Some(role) = role {
            let member: bool = sql::scalar(
                &mut tx,
                "SELECT EXISTS(SELECT 1 FROM workspace_members WHERE workspace_id=$1 AND user_id=$2)",
                params![self.workspace()?, user],
            )
            .await?;
            if !member {
                return Err(ApiError::BadRequest(
                    "account must already belong to this workspace".into(),
                ));
            }
            sql::execute(&mut tx,"INSERT INTO project_members(workspace_id,project_id,user_id,role) VALUES($1,$2,$3,$4) ON CONFLICT(project_id,user_id) DO UPDATE SET role=excluded.role",params![self.workspace()?,project,user,role]).await?;
        } else {
            sql::execute(
                &mut tx,
                "DELETE FROM project_members WHERE project_id=$1 AND user_id=$2 AND workspace_id=$3",
                params![project, user, self.workspace()?],
            )
            .await?;
        }
        tx.commit().await?;
        Ok(())
    }

    pub async fn set_node_access(&self, project: Uuid, access: &NodeAccess) -> Result<()> {
        if access.ids.len() > 500
            || access
                .ids
                .iter()
                .collect::<std::collections::BTreeSet<_>>()
                .len()
                != access.ids.len()
        {
            return Err(ApiError::BadRequest(
                "invalid or duplicate device grants".into(),
            ));
        }
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        self.lock_admin(&mut tx).await?;
        let (mode, column, table) = match access.mode {
            NodeAccessMode::Pools => ("pools", "pool_ids", "node_pools"),
            NodeAccessMode::Nodes => ("nodes", "node_ids", "nodes"),
        };
        let count: i64 = sql::scalar(
            &mut tx,
            &format!("SELECT count(*) FROM {table} WHERE workspace_id=$1 AND id=ANY($2)"),
            params![self.workspace()?, &access.ids],
        )
        .await?;
        if count as usize != access.ids.len() {
            return Err(ApiError::BadRequest(
                "device grants must belong to this workspace".into(),
            ));
        }
        sql::execute(
            &mut tx,
            &format!(
                "UPDATE projects SET node_access_mode=$3,{column}=$4 WHERE id=$1 AND workspace_id=$2"
            ),
            params![project, self.workspace()?, mode, &access.ids],
        )
        .await?;
        tx.commit().await?;
        Ok(())
    }
}
