//! [INPUT]: 依赖账户、个人令牌表和安全通知。
//! [OUTPUT]: 查询令牌摘要和身份，同步 Registry 签发与吊销，原子写入令牌、审计和通知。
//! [POS]: 账户存储边界，业务请求通过工作空间鉴权单独解析角色。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{ControlStore, dto::PersonalTokenSummary};
use crate::error::{ApiError, Result};
use artifactory_database::{params, sql};
use uuid::Uuid;

pub(crate) struct PersonalTokenIdentity {
    pub user_id: Uuid,
    pub username: String,
}

impl ControlStore {
    pub(crate) async fn personal_tokens(&self, user: Uuid) -> Result<Vec<PersonalTokenSummary>> {
        Ok(sql::scalars(
            &mut self.pool.clone(),
            "SELECT to_jsonb(t) FROM (
                SELECT id, name, created_at, expires_at, revoked_at
                FROM personal_access_tokens WHERE user_id=$1
            ) t ORDER BY created_at DESC, id DESC",
            params![user],
        )
        .await?)
    }

    pub(crate) async fn create_personal_token(
        &self,
        user: Uuid,
        id: Uuid,
        name: &str,
        hash: &str,
        days: u16,
    ) -> Result<()> {
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        sql::execute(
            &mut tx,
            "INSERT INTO personal_access_tokens (id,user_id,name,token_hash,expires_at)
             VALUES ($1,$2,$3,$4,now()+make_interval(days => $5::int))",
            params![id, user, name, hash, i32::from(days)],
        )
        .await?;
        token_event(&mut tx, user, id, "api_token_created", "token_created").await?;
        tx.commit().await?;
        Ok(())
    }

    pub(crate) async fn revoke_personal_token(&self, user: Uuid, id: Uuid) -> Result<()> {
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        let changed: Option<Uuid> = sql::optional_scalar(
            &mut tx,
            "UPDATE personal_access_tokens SET revoked_at=clock_timestamp()
             WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL RETURNING id",
            params![id, user],
        )
        .await?;
        if changed.is_some() {
            token_event(&mut tx, user, id, "api_token_revoked", "token_revoked").await?;
        } else {
            let owned: bool = sql::scalar(
                &mut tx,
                "SELECT EXISTS (SELECT 1 FROM personal_access_tokens WHERE id=$1 AND user_id=$2)",
                params![id, user],
            )
            .await?;
            if !owned {
                return Err(ApiError::NotFound);
            }
        }
        tx.commit().await?;
        Ok(())
    }

    pub(crate) async fn authenticate_personal_token(
        &self,
        hash: &str,
    ) -> Result<Option<PersonalTokenIdentity>> {
        use toasty::stmt::Type;
        let row = sql::optional_record(
            &mut self.pool.clone(),
            "SELECT u.id,u.username
             FROM personal_access_tokens t JOIN users u ON u.id=t.user_id
             WHERE t.token_hash=$1 AND t.revoked_at IS NULL AND t.expires_at>clock_timestamp()",
            params![hash],
            &[("id", Type::Uuid), ("username", Type::String)],
        )
        .await?;
        Ok(row
            .map(|row| {
                Ok::<_, artifactory_database::Error>(PersonalTokenIdentity {
                    user_id: row.decode("id")?,
                    username: row.decode("username")?,
                })
            })
            .transpose()?)
    }

    pub(crate) async fn with_active_personal_token<T>(
        &self,
        user: Uuid,
        hash: &str,
        issue: impl FnOnce(jiff::Timestamp) -> Result<T>,
    ) -> Result<T> {
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        let expires_at = sql::optional_scalar(
            &mut tx,
            "SELECT expires_at FROM personal_access_tokens
             WHERE user_id=$1 AND token_hash=$2 AND revoked_at IS NULL
               AND expires_at>clock_timestamp() FOR SHARE",
            params![user, hash],
        )
        .await?
        .ok_or(ApiError::Unauthorized)?;
        let result = issue(expires_at)?;
        tx.commit().await?;
        Ok(result)
    }
}

async fn token_event(
    tx: &mut dyn toasty::db::Executor,
    user: Uuid,
    id: Uuid,
    action: &str,
    status: &str,
) -> Result<()> {
    sql::execute(
        tx,
        "INSERT INTO audit_events (actor, action, resource_id) VALUES ($1,$2,$3)",
        params![user.to_string(), action, id.to_string()],
    )
    .await?;
    sql::execute(
        tx,
        "SELECT notification_emit('account.security.changed','account','info',NULL,NULL,
          'account_safe',$1,'account-token:'||$2,jsonb_build_object('status',$3::text),
          ARRAY[$1],true,false)",
        params![user, id.to_string(), status],
    )
    .await?;
    Ok(())
}
