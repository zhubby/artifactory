//! [INPUT]: 依赖 Worker 租约、固定模型秘密和有序事件。
//! [OUTPUT]: 原子保存用量、会话和脱敏错误。预览校验同一租约，隔离于持久报告。
//! [POS]: Worker 报告的持久边界；失败不能覆盖待接受提案。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;

const MAX_ERROR_BYTES: usize = 2000;
const FALLBACK_ERROR: &str = "Pi planning failed";

fn failure_message(payload: &Value, secrets: &[&str]) -> String {
    let mut message = payload["error"].as_str().unwrap_or("").to_owned();
    let mut redactions = Vec::new();
    for secret in secrets.iter().filter(|secret| !secret.is_empty()) {
        redactions.push((*secret).to_owned());
        // 供应商错误可嵌套 JSON。先脱敏原值和转义值，再截断。
        let escaped = serde_json::to_string(secret).expect("string serialization cannot fail");
        redactions.push(escaped[1..escaped.len() - 1].to_owned());
    }
    redactions.sort_by_key(|secret| std::cmp::Reverse(secret.len()));
    redactions.dedup();
    for secret in redactions {
        message = message.replace(&secret, "[redacted]");
    }
    let clean: String = message
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let mut message = clean.trim().to_owned();
    if message.is_empty() {
        return FALLBACK_ERROR.into();
    }
    let mut end = message.len().min(MAX_ERROR_BYTES);
    while !message.is_char_boundary(end) {
        end -= 1;
    }
    message.truncate(end);
    message
}

impl PlanningStore {
    pub async fn report_event(&self, v: Value) -> Result<Value> {
        let lease: Lease = serde_json::from_value(v["lease"].clone())?;
        let event = id(&v, "event_id")?;
        let mut tx_db = self.pool.clone();
        let mut tx = tx_db.transaction().await?;
        if v["kind"] == "preview" {
            // 高频预览只读取租约列，避免反复加载源码清单与加密意图。
            let row = sql::record(
                &mut tx,
                "SELECT grant_hash,lifecycle,status FROM planning_runs WHERE id=$1 FOR UPDATE",
                params![lease.run_id],
                &[
                    ("grant_hash", Type::String),
                    ("lifecycle", Type::String),
                    ("status", Type::String),
                ],
            )
            .await?;
            let life = authorized(&row, &lease)?;
            ensure!(!life.pending, "proposal awaiting acceptance");
            let payload = &v["payload"];
            let body = payload["text"]
                .as_str()
                .filter(|text| !text.trim().is_empty() && text.len() <= 16 * 1024)
                .context("invalid preview text")?;
            let after = id(payload, "after_event")?;
            let revision = v["sequence"]
                .as_i64()
                .filter(|n| *n > 0)
                .context("preview sequence required")?;
            let body = body.replace(&lease.token, "[redacted]");
            // 只有紧跟最后一条已确认消息的快照有效。迟到请求不能覆盖新正文或复活已完成消息。
            sql::execute(
                &mut tx,
                "INSERT INTO planning_reply_previews(run_id,generation,after_sequence,revision,body)
                 SELECT $1,$2,tail.sequence,$4,$5 FROM (
                   SELECT event_id,sequence FROM planning_messages
                   WHERE run_id=$1 AND generation=$2 ORDER BY sequence DESC LIMIT 1
                 ) tail WHERE tail.event_id=$3
                 ON CONFLICT (run_id,generation) DO UPDATE
                 SET after_sequence=excluded.after_sequence, revision=excluded.revision,
                     body=excluded.body, updated_at=clock_timestamp()
                 WHERE planning_reply_previews.revision < excluded.revision",
                params![lease.run_id, lease.generation, after, revision, body],
            ).await?;
            tx.commit().await?;
            return Ok(json!({"ok":true}));
        }
        let row = locked(&mut tx, lease.run_id).await?;
        let life = authorized(&row, &lease)?;
        let hash = crypto::hash(serde_json::to_vec(&v)?);
        let prior: Option<String> = sql::optional_scalar(
            &mut tx,
            "SELECT input_hash FROM planning_reports WHERE run_id=$1 AND event_id=$2",
            params![lease.run_id, event],
        )
        .await?;
        if let Some(prior) = prior {
            ensure!(prior == hash, "event ID reused");
            return Ok(json!({"ok":true}));
        }
        let kind = v["kind"].as_str().context("event kind required")?;
        ensure!(
            matches!(kind, "usage" | "failed" | "conversation"),
            "unsupported event kind"
        );
        let sequence = v["sequence"].as_i64().context("event sequence required")?;
        if kind == "conversation" {
            conversations::append(&mut tx, &lease, event, &v["payload"]).await?;
        }
        if sequence > row.decode::<i64>("report_sequence")? {
            if kind == "usage" {
                sql::execute(
                    &mut tx,
                    "UPDATE planning_runs SET usage=$2,report_sequence=$3 WHERE id=$1",
                    params![lease.run_id, &v["payload"], sequence],
                )
                .await?;
            }
            if kind == "failed" {
                ensure!(!life.pending, "proposal awaiting acceptance");
                let intent = config(self, &row)?;
                let error = failure_message(&v["payload"], &[&intent.model.api_key, &lease.token]);
                conversations::finish(&mut tx, lease.run_id, lease.generation, "failed").await?;
                sql::execute(
                    &mut tx,
                    "UPDATE planning_runs SET status='failed' WHERE id=$1",
                    params![lease.run_id],
                )
                .await?;
                enqueue(
                    &mut tx,
                    lease.run_id,
                    "failed",
                    json!({"error":error,"calls":life.calls}),
                )
                .await?;
            }
        }
        models::Report::create()
            .run_id(lease.run_id)
            .event_id(event)
            .input_hash(hash)
            .exec(&mut tx)
            .await?;
        tx.commit().await?;
        Ok(json!({"ok":true}))
    }
}
