//! [INPUT]: 依赖持久事件租约、项目构建事务与进程停止信号。
//! [OUTPUT]: 批量消费事件，保存规则结果并清理过期历史。
//! [POS]: Control 副本的有界循环，扫描队列并恢复超时任务。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::types::TriggerRule;
use crate::{error::ApiError, state::AppState};
use serde_json::json;
use std::time::Duration;

const EVENTS_PER_TICK: usize = 32;

pub(super) async fn run(state: AppState) {
    let mut interval = tokio::time::interval(Duration::from_secs(1));
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut next_cleanup = tokio::time::Instant::now();
    loop {
        tokio::select! {
            _=state.coordination.stopped()=>break,
            _=interval.tick()=>{},
        }
        if tokio::time::Instant::now() >= next_cleanup {
            if let Err(error) = state.store.prune_webhook_history().await {
                tracing::warn!(%error,"webhook history cleanup deferred");
            }
            next_cleanup = tokio::time::Instant::now() + Duration::from_secs(3600);
        }
        for _ in 0..EVENTS_PER_TICK {
            match tick(&state).await {
                Ok(true) => {}
                Ok(false) => break,
                Err(error) => {
                    tracing::warn!(%error,"webhook consumption deferred");
                    break;
                }
            }
        }
    }
}

/// Consume one durable event. Returns whether an event was claimed.
pub async fn tick(state: &AppState) -> crate::error::Result<bool> {
    if std::env::var("ARTIFACTORY_BUILD_ADMISSION_PAUSED")
        .is_ok_and(|value| value == "true" || value == "1")
    {
        return Ok(false);
    }
    let Some(claimed) = state.store.claim_webhook().await? else {
        return Ok(false);
    };
    let rules: Vec<TriggerRule> =
        serde_json::from_value(claimed["config_snapshot"]["rules"].clone())
            .map_err(anyhow::Error::from)?;
    let mut results = Vec::with_capacity(rules.len());
    for rule in rules {
        match state.store.execute_webhook_rule(&claimed,&rule).await {
            Ok(result)=>results.push(result),
            Err(ApiError::Internal(error))=>return Err(ApiError::Internal(error)),
            Err(error)=>results.push(json!({"rule_id":rule.id,"rule_name":rule.name,"status":"failed","reason":error.to_string(),"version":null,"release_id":null,"build_id":null})),
        }
    }
    let id = serde_json::from_value(claimed["id"].clone()).map_err(anyhow::Error::from)?;
    let generation = claimed["generation"].as_i64().ok_or(ApiError::NotFound)?;
    state
        .store
        .complete_webhook(id, generation, json!(results), None)
        .await?;
    Ok(true)
}
