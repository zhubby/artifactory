//! [INPUT]: 依赖工作空间管理员会话、审计记录和工作空间资源目录。
//! [OUTPUT]: 提供带名称投影的审计记录、分页及完整筛选选项。
//! [POS]: 审计只读查询边界，兼容旧版最近 200 条记录接口。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{ControlStore, dto};
use crate::error::{ApiError, Result};
use artifactory_database::{params, sql};
use serde::Deserialize;

const AUDIT_SQL: &str = include_str!("audit.sql");

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct AuditQuery {
    limit: Option<i64>,
    offset: Option<i64>,
    q: Option<String>,
    action: Option<String>,
    actor: Option<String>,
    resource_type: Option<String>,
    days: Option<i32>,
}

impl AuditQuery {
    pub(crate) fn is_empty(&self) -> bool {
        self.limit.is_none()
            && self.offset.is_none()
            && self.q.is_none()
            && self.action.is_none()
            && self.actor.is_none()
            && self.resource_type.is_none()
            && self.days.is_none()
    }
}

impl ControlStore {
    pub async fn audit_events(&self) -> Result<Vec<dto::AuditEvent>> {
        Ok(self.read_audit(AuditQuery::default(), 200, 0).await?.items)
    }

    pub(crate) async fn audit_page(&self, query: AuditQuery) -> Result<dto::AuditPage> {
        let limit = query.limit.unwrap_or(20);
        let offset = query.offset.unwrap_or(0);
        if !(1..=100).contains(&limit)
            || offset < 0
            || !(0..=3650).contains(&query.days.unwrap_or(0))
            || [&query.q, &query.action, &query.actor, &query.resource_type]
                .into_iter()
                .flatten()
                .any(|term| term.len() > 256)
        {
            return Err(ApiError::BadRequest("invalid audit query".into()));
        }
        self.read_audit(query, limit, offset).await
    }

    async fn read_audit(
        &self,
        query: AuditQuery,
        limit: i64,
        offset: i64,
    ) -> Result<dto::AuditPage> {
        self.scope
            .as_ref()
            .ok_or(ApiError::WorkspaceRequired)?
            .session_role("admin")?;
        Ok(sql::scalar(
            &mut self.pool.clone(),
            AUDIT_SQL,
            params![
                self.workspace()?,
                query.q.as_deref().map(str::trim),
                query.action,
                query.actor,
                query.resource_type,
                query.days.unwrap_or(0),
                limit,
                offset
            ],
        )
        .await?)
    }
}
