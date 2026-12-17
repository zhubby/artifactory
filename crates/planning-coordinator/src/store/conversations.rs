//! [INPUT]: 依赖已锁定的运行身份和完成消息。
//! [OUTPUT]: 原子分片大审计。按代次分页读取记录，仅在末页按需附带有效预览。
//! [POS]: 审计数据独立于预算、租约和恢复状态。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{PlanningStore, models};
use anyhow::{Context, Result, ensure};
use artifactory_database::{params, sql};
use artifactory_planning_protocol::{Execution, Lease, ModelConfiguration};
use artifactory_service_transport::crypto;
use serde_json::{Value, json};
use uuid::Uuid;

const EVENT_BYTES: usize = 512 * 1024;
// JSON 再次转义最多放大六倍，分片仍为行封套保留空间。
const CHUNK_BYTES: usize = 64 * 1024;
const PAGE_BYTES: usize = 1024 * 1024;

async fn clear_preview(
    tx: &mut toasty::db::Transaction<'_>,
    run: Uuid,
    generation: i64,
) -> Result<()> {
    sql::execute(
        tx,
        "DELETE FROM planning_reply_previews WHERE run_id=$1 AND generation=$2",
        params![run, generation],
    )
    .await?;
    Ok(())
}

pub(super) async fn open(
    tx: &mut toasty::db::Transaction<'_>,
    execution: &Execution,
    model: &ModelConfiguration,
    digest: Option<&str>,
) -> Result<()> {
    sql::execute(tx, "INSERT INTO planning_conversations(run_id,generation,pod_uid,status,model,source_digest) VALUES($1,$2,$3,'running',$4,$5) ON CONFLICT(run_id,generation) DO NOTHING", params![execution.run_id, execution.generation, &execution.uid, &model.model, digest]).await?;
    Ok(())
}
pub(super) async fn finish(
    tx: &mut toasty::db::Transaction<'_>,
    run: Uuid,
    generation: i64,
    status: &str,
) -> Result<()> {
    sql::execute(tx, "UPDATE planning_conversations SET status=$3,ended_at=coalesce(ended_at,now()) WHERE run_id=$1 AND generation=$2 AND status='running'", params![run,generation,status]).await?;
    clear_preview(tx, run, generation).await
}
pub(super) async fn record(
    tx: &mut toasty::db::Transaction<'_>,
    run: Uuid,
    generation: i64,
    event: Uuid,
    kind: &str,
    payload: &Value,
) -> Result<()> {
    let hash = crypto::hash(serde_json::to_vec(&json!({"kind":kind,"payload":payload}))?);
    let prior: Option<String> = sql::optional_scalar(
        tx,
        "SELECT input_hash FROM planning_messages WHERE run_id=$1 AND generation=$2 AND event_id=$3",
        params![run, generation, event],
    )
    .await?;
    if let Some(prior) = prior {
        ensure!(prior == hash, "conversation event identity reused");
        return Ok(());
    }
    clear_preview(tx, run, generation).await?;
    let sequence:i64=sql::scalar(tx,"SELECT coalesce(max(sequence),0)+1 FROM planning_messages WHERE run_id=$1 AND generation=$2",params![run,generation]).await?;
    let text = serde_json::to_string(payload)?;
    let messages = if kind != "message_chunk" && text.len() > EVENT_BYTES {
        let mut parts = Vec::new();
        let mut rest = text.as_str();
        while !rest.is_empty() {
            let mut end = rest.len().min(CHUNK_BYTES);
            while !rest.is_char_boundary(end) {
                end -= 1;
            }
            parts.push(&rest[..end]);
            rest = &rest[end..];
        }
        parts.iter().enumerate().map(|(index,part)|("message_chunk",json!({"message_id":event,"index":index,"total":parts.len(),"kind":kind,"text":part}))).collect::<Vec<_>>()
    } else {
        vec![(kind, payload.clone())]
    };
    for (index, (kind, payload)) in messages.into_iter().enumerate() {
        // 首片保留原事件身份和完整输入摘要，重放不追加分片。
        models::Message::create()
            .run_id(run)
            .generation(generation)
            .sequence(sequence + i64::try_from(index)?)
            .event_id(if index == 0 { event } else { Uuid::new_v4() })
            .kind(kind)
            .input_hash(hash.clone())
            .payload(toasty::Json(payload))
            .exec(tx)
            .await?;
    }
    Ok(())
}
pub(super) async fn append(
    tx: &mut toasty::db::Transaction<'_>,
    lease: &Lease,
    event: Uuid,
    value: &Value,
) -> Result<()> {
    let kind = value["kind"]
        .as_str()
        .context("conversation kind required")?;
    ensure!(
        matches!(kind, "system" | "message" | "message_chunk"),
        "unsupported conversation kind"
    );
    let content = value
        .get("content")
        .context("conversation content required")?;
    ensure!(
        serde_json::to_vec(content)?.len() <= EVENT_BYTES,
        "conversation event exceeds limit"
    );
    record(tx, lease.run_id, lease.generation, event, kind, content).await
}
impl PlanningStore {
    async fn conversation_scope(&self, value: &Value) -> Result<Uuid> {
        let run = super::id(value, "run_id")?;
        let workspace = super::id(value, "workspace_id")?;
        let project = super::id(value, "project_id")?;
        let valid:bool=sql::scalar(&mut self.pool.clone(),"SELECT EXISTS(SELECT 1 FROM planning_runs WHERE id=$1 AND workspace_id=$2 AND project_id=$3)",params![run,workspace,project]).await?;
        ensure!(valid, "conversation scope rejected");
        Ok(run)
    }
    pub async fn conversations(&self, value: Value) -> Result<Value> {
        let run = self.conversation_scope(&value).await?;
        let rows: Vec<Value> = sql::scalars(
            &mut self.pool.clone(),
            "SELECT to_jsonb(c) FROM planning_conversations c WHERE run_id=$1 ORDER BY generation",
            params![run],
        )
        .await?;
        Ok(json!({"conversations":rows}))
    }
    pub async fn conversation_messages(&self, value: Value) -> Result<Value> {
        let run = self.conversation_scope(&value).await?;
        let generation = value["generation"]
            .as_i64()
            .filter(|g| *g > 0)
            .context("generation required")?;
        let after = value["after"].as_i64().unwrap_or(0);
        let limit = value["limit"].as_i64().unwrap_or(50).clamp(1, 100);
        let rows:Vec<Value>=sql::scalars(&mut self.pool.clone(),"SELECT jsonb_build_object('sequence',sequence,'kind',kind,'payload',payload,'created_at',created_at) FROM planning_messages WHERE run_id=$1 AND generation=$2 AND sequence>$3 ORDER BY sequence LIMIT $4",params![run,generation,after,limit+1]).await?;
        // 对话分页保持独立的 1 MiB 响应预算。
        let mut messages = Vec::new();
        // 预留分页封套、最大游标和分隔符的实际序列化空间。
        let mut bytes = serde_json::to_vec(&json!({"messages":[],"next_cursor":i64::MAX}))?.len();
        let mut more = false;
        for row in rows {
            let size = serde_json::to_vec(&row)?.len() + 1;
            if messages.len() >= limit as usize || bytes + size > PAGE_BYTES {
                more = true;
                break;
            }
            bytes += size;
            messages.push(row);
        }
        let next = if more {
            messages.last().and_then(|row| row["sequence"].as_i64())
        } else {
            None
        };
        let tail = messages
            .last()
            .and_then(|row| row["sequence"].as_i64())
            .unwrap_or(after);
        let mut page = json!({"messages":messages,"next_cursor":next});
        if !more && value["preview"] == true {
            let preview: Option<Value> = sql::optional_scalar(
                &mut self.pool.clone(),
                "SELECT jsonb_build_object('text',p.body,'revision',p.revision)
                 FROM planning_reply_previews p
                 JOIN planning_runs r ON r.id=p.run_id
                 JOIN planning_conversations c USING (run_id,generation)
                 WHERE p.run_id=$1 AND p.generation=$2 AND p.after_sequence=$3
                   AND p.updated_at > clock_timestamp() - interval '10 seconds'
                   AND c.status='running' AND r.status='running'
                   AND (r.lifecycle->>'generation')::bigint=p.generation
                   AND least((r.lifecycle->>'lease_until_ms')::bigint,(r.lifecycle->>'deadline_ms')::bigint)
                       > extract(epoch from clock_timestamp()) * 1000",
                params![run, generation, tail],
            ).await?;
            if let Some(preview) = preview
                && bytes + serde_json::to_vec(&preview)?.len() + 16 <= PAGE_BYTES
            {
                page["preview"] = preview;
            }
        }
        Ok(page)
    }
}
