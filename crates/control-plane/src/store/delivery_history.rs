//! [INPUT]: 工作空间、可读项目、交付目录过滤条件与排序。
//! [OUTPUT]: 在同一读快照统计匹配总数和构建状态，按创建时间与 ID 分页。
//! [POS]: 三类目录共用查询边界。仅为所选页读取完整投影。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{ControlStore, dto};
use crate::error::{ApiError, Result};
use artifactory_database::{params, sql};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use uuid::Uuid;

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct HistoryQuery {
    pub project_id: Option<Uuid>,
    limit: Option<i64>,
    offset: Option<i64>,
    order: Option<String>,
    q: Option<String>,
    status: Option<String>,
}

#[derive(Deserialize, Serialize)]
struct Page<T> {
    items: Vec<T>,
    total: i64,
    statuses: Vec<String>,
}

impl HistoryQuery {
    pub(super) fn for_project(project_id: Option<Uuid>) -> Self {
        Self {
            project_id,
            ..Default::default()
        }
    }

    fn legacy(&self) -> bool {
        self.limit.is_none()
            && self.offset.is_none()
            && self.order.is_none()
            && self.q.is_none()
            && self.status.is_none()
    }

    fn statement(&self, scope: &str, projection: &str, builds: bool) -> Result<String> {
        let direction = match self.order.as_deref() {
            None | Some("newest") => "DESC",
            Some("oldest") => "ASC",
            _ => return Err(ApiError::BadRequest("invalid history order".into())),
        };
        if !(1..=100).contains(&self.limit.unwrap_or(20))
            || self.offset.unwrap_or(0) < 0
            || self
                .q
                .as_ref()
                .is_some_and(|q| q.len() > 512 || q.contains('\0'))
            || self
                .status
                .as_ref()
                .is_some_and(|s| !builds || s.len() > 64 || s.contains('\0'))
        {
            return Err(ApiError::BadRequest("invalid history query".into()));
        }
        let statuses = if builds && !self.legacy() {
            "(SELECT jsonb_agg(DISTINCT status ORDER BY status) FROM scoped)"
        } else {
            "NULL::jsonb"
        };
        let total = if self.legacy() {
            "0"
        } else {
            "(SELECT count(*) FROM filtered)"
        };
        Ok(format!(
            "WITH scoped AS ({scope}),
             filtered AS (
                SELECT id,created_at FROM scoped
                WHERE ($4::text='' OR strpos(lower(search),lower($4))>0)
                  AND ($5::text IS NULL OR status=$5)
             ), page AS (
                SELECT id,created_at FROM filtered ORDER BY created_at {direction},id {direction}
                LIMIT $6 OFFSET $7
             )
             SELECT jsonb_build_object(
                'items',coalesce((SELECT jsonb_agg(item ORDER BY page.created_at {direction},page.id {direction})
                    FROM page CROSS JOIN LATERAL ({projection}) AS detail(item)),'[]'),
                'total',{total},'statuses',coalesce({statuses},'[]'))"
        ))
    }

    fn limit(&self) -> i64 {
        self.limit.unwrap_or(if self.legacy() { 100 } else { 20 })
    }

    fn response<T: DeserializeOwned + Serialize>(&self, raw: Value) -> Result<Value> {
        let page: Page<T> = serde_json::from_value(raw).map_err(anyhow::Error::from)?;
        Ok(if self.legacy() {
            json!(page.items)
        } else {
            json!(page)
        })
    }
}

impl ControlStore {
    pub(crate) async fn build_history(&self, query: HistoryQuery) -> Result<Value> {
        let statement = query.statement(
            "SELECT b.id,b.created_at,b.status,
                concat_ws(' ',b.number,b.requested_ref,b.release_version,b.status,b.commit_sha) AS search
             FROM builds b WHERE b.workspace_id=$1 AND b.project_id=ANY($2)
               AND ($3::uuid IS NULL OR b.project_id=$3)",
            "SELECT (to_jsonb(b)-'config_yaml'-'config_snapshot'-'model_config_snapshot')
                || jsonb_build_object('project_name',p.name,'project_slug',p.slug,'targets',
                    (SELECT coalesce(jsonb_agg(jsonb_build_object('id',j.id,'target',j.target,
                        'status',j.status) ORDER BY j.target),'[]') FROM jobs j WHERE j.build_id=b.id))
             FROM builds b JOIN projects p ON p.id=b.project_id WHERE b.id=page.id", true)?;
        let raw = self.history_rows(&query, &statement).await?;
        query.response::<dto::BuildSummary>(raw)
    }

    pub(crate) async fn artifact_history(&self, query: HistoryQuery) -> Result<Value> {
        let statement = query.statement(
            "SELECT ar.id,ar.created_at,NULL::text AS status,
                concat_ws(' ',ar.path,j.target,b.release_version,ar.sha256,b.number,
                   (SELECT ra.delivery_filename FROM release_artifacts ra JOIN releases r ON r.id=ra.release_id
                    WHERE ra.artifact_id=ar.id AND r.status='published' LIMIT 1)) AS search
             FROM artifacts ar JOIN attempts a ON a.id=ar.attempt_id JOIN jobs j ON j.id=a.job_id
             JOIN builds b ON b.id=j.build_id WHERE b.workspace_id=$1 AND b.project_id=ANY($2)
               AND ($3::uuid IS NULL OR b.project_id=$3)",
            "SELECT (to_jsonb(ar)-'object_key') || jsonb_build_object('target',j.target,'build_id',b.id,
                 'project_name',p.name,'project_id',p.id,'release_id',b.release_id,'release_version',b.release_version,
                 'delivery_filename',(SELECT ra.delivery_filename FROM release_artifacts ra
                    JOIN releases r ON r.id=ra.release_id WHERE ra.artifact_id=ar.id AND r.status='published' LIMIT 1))
             FROM artifacts ar JOIN attempts a ON a.id=ar.attempt_id JOIN jobs j ON j.id=a.job_id
             JOIN builds b ON b.id=j.build_id JOIN projects p ON p.id=b.project_id WHERE ar.id=page.id", false)?;
        let raw = self.history_rows(&query, &statement).await?;
        query.response::<dto::ArtifactSummary>(raw)
    }

    async fn history_rows(&self, query: &HistoryQuery, statement: &str) -> Result<Value> {
        Ok(sql::scalar(
            &mut self.pool.clone(),
            statement,
            params![
                self.workspace()?,
                self.scoped_projects().unwrap_or_default(),
                query.project_id,
                query.q.as_deref().unwrap_or("").trim(),
                query.status.as_deref(),
                query.limit(),
                query.offset.unwrap_or(0)
            ],
        )
        .await?)
    }

    pub(crate) async fn image_catalog(
        &self,
        visible: &[Uuid],
        query: HistoryQuery,
    ) -> Result<Value> {
        let statement = query.statement(
            "SELECT i.id,i.created_at,NULL::text AS status,
                concat_ws(' ',e.spec->>'name',i.repository,i.digest,j.target,b.release_version,b.number) AS search
             FROM image_artifacts i JOIN image_executions e ON e.id=i.execution_id JOIN jobs j ON j.id=i.job_id
             JOIN builds b ON b.id=j.build_id WHERE i.workspace_id=$1 AND i.project_id=ANY($2)
               AND ($3::uuid IS NULL OR i.project_id=$3)",
            "SELECT to_jsonb(i)||jsonb_build_object('target',j.target,'build_id',j.build_id,'build_number',b.number,
                'project_slug',p.slug,'release_id',b.release_id,'release_version',b.release_version,
                'release_status',r.status,'name',e.spec->>'name','registry',$8::text)
             FROM image_artifacts i JOIN image_executions e ON e.id=i.execution_id JOIN jobs j ON j.id=i.job_id
             JOIN builds b ON b.id=j.build_id JOIN projects p ON p.id=i.project_id
             JOIN releases r ON r.id=b.release_id WHERE i.id=page.id", false)?;
        let raw = sql::scalar(
            &mut self.pool.clone(),
            &statement,
            params![
                self.workspace()?,
                visible,
                query.project_id,
                query.q.as_deref().unwrap_or("").trim(),
                query.status.as_deref(),
                query.limit(),
                query.offset.unwrap_or(0),
                Self::catalog_registry()
            ],
        )
        .await?;
        query.response::<Value>(raw)
    }
}
