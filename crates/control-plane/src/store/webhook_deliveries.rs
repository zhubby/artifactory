//! [INPUT]: 依赖网关封套、提供方验签和加密配置。
//! [OUTPUT]: 限额接收并去重，领取事件租约，清理三十天历史。
//! [POS]: 完成后清除原文密文，租约失败可恢复。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::ControlStore;
use crate::{
    crypto,
    error::{ApiError, Result},
    webhooks::{providers, types::Envelope},
};
use artifactory_database::{params, sql};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use uuid::Uuid;

const MAX_PENDING_DELIVERIES: i64 = 1000;
const MAX_PENDING_PAYLOAD_BYTES: i64 = 64 * 1024 * 1024;
const MAX_DAILY_DELIVERIES: i64 = 10_000;
const MAX_DAILY_RETAINED_BYTES: i64 = 64 * 1024 * 1024;

impl ControlStore {
    pub async fn receive_webhook(&self, input: &Envelope, key: &[u8; 32]) -> Result<Value> {
        if input.version != 1
            || input.body_base64.len() > 700_000
            || input.headers.len() > 16
            || input
                .headers
                .iter()
                .any(|(k, v)| k.len() > 100 || v.len() > 4096 || k.to_ascii_lowercase() != *k)
        {
            return Err(ApiError::BadRequest("invalid webhook envelope".into()));
        }
        let body = STANDARD
            .decode(&input.body_base64)
            .map_err(|_| ApiError::BadRequest("invalid webhook encoding".into()))?;
        if body.len() > 512 * 1024 {
            return Err(ApiError::BadRequest("webhook body exceeds limit".into()));
        }
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        // 接收只固定配置快照。消费时持锁复核修订与当前授权。
        let config:Value=sql::optional_scalar(&mut tx,"SELECT to_jsonb(c) FROM project_build_triggers c JOIN projects p ON p.id=c.project_id JOIN workspaces t ON t.id=c.workspace_id WHERE c.endpoint_id=$1 AND c.enabled AND p.status='active' AND t.status='active'",params![input.endpoint_id]).await?.ok_or(ApiError::NotFound)?;
        let secret = crypto::open_context(
            key,
            config["secret_ciphertext"]
                .as_str()
                .ok_or(ApiError::NotFound)?,
            input.endpoint_id.as_bytes(),
        )?;
        let provider = config["provider"].as_str().ok_or(ApiError::NotFound)?;
        if !providers::verify(provider, &secret, &input.headers, &body) {
            return Err(ApiError::Unauthorized);
        }
        let event =
            providers::normalize(provider, &input.headers, &body).map_err(ApiError::BadRequest)?;
        let event_bytes = serde_json::to_vec(&event)
            .map_err(anyhow::Error::from)?
            .len();
        let config_snapshot = config["config"].clone();
        let config_bytes = serde_json::to_vec(&config_snapshot)
            .map_err(anyhow::Error::from)?
            .len();
        let retained_bytes = body.len() + event_bytes + config_bytes;
        if retained_bytes > 2 * 1024 * 1024 {
            return Err(ApiError::BadRequest(
                "webhook event exceeds storage limit".into(),
            ));
        }
        let delivery_key = providers::delivery_key(provider, &input.headers, &body)
            .map_err(ApiError::BadRequest)?;
        let digest = crypto::hash(&body);
        let prior:Option<Value>=sql::optional_scalar(&mut tx,"SELECT jsonb_build_object('id',id,'digest',payload_digest) FROM webhook_deliveries WHERE endpoint_id=$1 AND delivery_key=$2",params![input.endpoint_id,&delivery_key]).await?;
        if let Some(prior) = prior {
            if prior["digest"] != digest {
                return Err(ApiError::Conflict(
                    "delivery identity has different content".into(),
                ));
            }
            tx.commit().await?;
            return Ok(json!({"id":prior["id"],"accepted":true}));
        }
        sql::execute(
            &mut tx,
            "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 97))",
            params![input.endpoint_id],
        )
        .await?;
        let prior: Option<Value> = sql::optional_scalar(&mut tx,
            "SELECT jsonb_build_object('id',id,'digest',payload_digest) FROM webhook_deliveries WHERE endpoint_id=$1 AND delivery_key=$2",
            params![input.endpoint_id,&delivery_key],
        )
        .await?;
        if let Some(prior) = prior {
            if prior["digest"] != digest {
                return Err(ApiError::Conflict(
                    "delivery identity has different content".into(),
                ));
            }
            tx.commit().await?;
            return Ok(json!({"id":prior["id"],"accepted":true}));
        }
        let (pending_count, pending_bytes): (i64, i64) = sql::tuple(
            &mut tx,
            "SELECT count(*),coalesce(sum(payload_bytes),0) FROM webhook_deliveries WHERE endpoint_id=$1 AND status IN ('queued','processing')",
            params![input.endpoint_id],
        )
        .await?;
        if pending_count >= MAX_PENDING_DELIVERIES
            || pending_bytes + body.len() as i64 > MAX_PENDING_PAYLOAD_BYTES
        {
            return Err(ApiError::TooManyRequests(5));
        }
        let (daily_count, daily_bytes): (i64, i64) = sql::tuple(
            &mut tx,
            "SELECT count(*),coalesce(sum(retained_bytes),0) FROM webhook_deliveries WHERE endpoint_id=$1 AND received_at>=clock_timestamp()-interval '24 hours'",
            params![input.endpoint_id],
        )
        .await?;
        if daily_count >= MAX_DAILY_DELIVERIES
            || daily_bytes + retained_bytes as i64 > MAX_DAILY_RETAINED_BYTES
        {
            return Err(ApiError::TooManyRequests(60));
        }
        let id = Uuid::new_v4();
        let workspace: Uuid =
            serde_json::from_value(config["workspace_id"].clone()).map_err(anyhow::Error::from)?;
        let project: Uuid =
            serde_json::from_value(config["project_id"].clone()).map_err(anyhow::Error::from)?;
        // 只保存认证所需头的摘要信息，秘密头不进入历史。
        let headers: std::collections::BTreeMap<_, _> = input
            .headers
            .iter()
            .filter(|(k, _)| !matches!(k.as_str(), "x-gitlab-token" | "authorization" | "cookie"))
            .collect();
        let inserted:Option<Uuid>=sql::optional_scalar(&mut tx,"INSERT INTO webhook_deliveries(id,endpoint_id,project_id,workspace_id,provider,delivery_key,payload_digest,payload_ciphertext,payload_bytes,retained_bytes,headers,event,config_revision,binding_generation,authorization_generation,config_snapshot) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) ON CONFLICT(endpoint_id,delivery_key) DO NOTHING RETURNING id",params![id,input.endpoint_id,project,workspace,provider,&delivery_key,&digest,crypto::seal_context(key,&body,id.as_bytes())?,body.len() as i32,retained_bytes as i32,json!(headers),json!(event),config["revision"].as_i64().unwrap(),config["binding_generation"].as_i64().unwrap(),config["authorization_generation"].as_i64().unwrap(),config_snapshot]).await?;
        let accepted = if let Some(id) = inserted {
            id
        } else {
            let (id,old):(Uuid,String)=sql::tuple(&mut tx,"SELECT id,payload_digest FROM webhook_deliveries WHERE endpoint_id=$1 AND delivery_key=$2",params![input.endpoint_id,&delivery_key]).await?;
            if old != digest {
                return Err(ApiError::Conflict(
                    "delivery identity has different content".into(),
                ));
            }
            id
        };
        tx.commit().await?;
        Ok(json!({"id":accepted,"accepted":true}))
    }

    pub async fn webhook_events(&self, project: Uuid) -> Result<Vec<Value>> {
        Ok(sql::scalars(&mut self.pool.clone(),"SELECT jsonb_build_object('id',id,'event',event->>'event','action',event->>'action','status',status,'reason',reason,'received_at',received_at,'runs',results) FROM webhook_deliveries WHERE project_id=$1 AND workspace_id=$2 ORDER BY received_at DESC,id DESC LIMIT 100",params![project,self.workspace()?]).await?)
    }

    pub async fn retry_webhook(&self, project: Uuid, delivery: Uuid) -> Result<()> {
        let mut db = self.pool.clone();
        let mut tx = db.transaction().await?;
        self.lock_project_admin(&mut tx, project).await?;
        let count=sql::execute(&mut tx,"UPDATE webhook_deliveries d SET status='queued',reason=NULL,attempts=0,generation=d.generation+1,lease_expires_at=NULL,completed_at=NULL,config_revision=c.revision,binding_generation=c.binding_generation,authorization_generation=c.authorization_generation,config_snapshot=c.config FROM project_build_triggers c WHERE d.id=$1 AND d.project_id=$2 AND d.workspace_id=$3 AND c.project_id=d.project_id AND c.enabled AND d.status IN ('completed','failed')",params![delivery,project,self.workspace()?]).await?;
        if count != 1 {
            return Err(ApiError::Conflict(
                "event is processing or endpoint is disabled".into(),
            ));
        }
        tx.commit().await?;
        Ok(())
    }

    pub async fn claim_webhook(&self) -> Result<Option<Value>> {
        Ok(sql::optional_scalar(&mut self.pool.clone(),"WITH exhausted AS (UPDATE webhook_deliveries SET status='failed',reason='attempts_exhausted',completed_at=clock_timestamp(),lease_expires_at=NULL,payload_ciphertext='' WHERE status='processing' AND lease_expires_at<clock_timestamp() AND attempts>=10 RETURNING id), due AS (SELECT id FROM webhook_deliveries WHERE (status='queued' OR (status='processing' AND lease_expires_at<clock_timestamp())) AND attempts<10 ORDER BY received_at,id LIMIT 1 FOR UPDATE SKIP LOCKED) UPDATE webhook_deliveries d SET status='processing',attempts=attempts+1,generation=generation+1,lease_expires_at=clock_timestamp()+interval '60 seconds' FROM due WHERE d.id=due.id RETURNING to_jsonb(d)-'payload_ciphertext'-'headers'",params![]).await?)
    }

    pub async fn complete_webhook(
        &self,
        id: Uuid,
        generation: i64,
        results: Value,
        reason: Option<&str>,
    ) -> Result<()> {
        sql::execute(&mut self.pool.clone(),"UPDATE webhook_deliveries SET status='completed',results=$3,reason=$4,completed_at=now(),lease_expires_at=NULL,payload_ciphertext='' WHERE id=$1 AND generation=$2 AND status='processing' AND lease_expires_at>clock_timestamp()",params![id,generation,results,reason]).await?;
        Ok(())
    }

    pub async fn prune_webhook_history(&self) -> Result<()> {
        sql::execute(&mut self.pool.clone(),
            "WITH expired AS (SELECT id FROM webhook_deliveries WHERE status IN ('completed','failed') AND completed_at<clock_timestamp()-interval '30 days' ORDER BY completed_at,id LIMIT 1000 FOR UPDATE SKIP LOCKED) DELETE FROM webhook_deliveries d USING expired WHERE d.id=expired.id",
            params![],
        )
        .await?;
        Ok(())
    }
}
