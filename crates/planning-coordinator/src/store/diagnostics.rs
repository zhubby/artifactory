//! [INPUT]: 依赖规划预算、固定源码、Worker 租约和候选 attempt。
//! [OUTPUT]: 复核诊断资格并生成控制面诊断授权。
//! [POS]: 协调器诊断授权边界，与提案写入各自独立。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{PlanningStore, ToolDisposition, authorized, config};
use anyhow::{Context, Result};
use artifactory_database::sql;
use artifactory_planning_protocol::{Lease, PlanningGrant};
use serde_json::{Value, json};
use uuid::Uuid;

impl PlanningStore {
    pub(super) fn diagnostic_tool(
        &self,
        row: &sql::Record,
        lease: Lease,
        name: &str,
        request_id: Uuid,
        arguments: &Value,
    ) -> Result<ToolDisposition> {
        let life = match authorized(row, &lease) {
            Ok(life) if !life.pending => life,
            _ => {
                return Ok(ToolDisposition::Immediate(
                    json!({"state":"unavailable","reason":"planning_grant_expired"}),
                ));
            }
        };
        let start = name == "acp_start_diagnostic";
        if start {
            if life.calls >= life.max_calls {
                return Ok(ToolDisposition::Immediate(
                    json!({"state":"unavailable","reason":"insufficient_budget"}),
                ));
            }
            let source_digest: Option<String> = row.decode("source_digest")?;
            if source_digest
                .as_deref()
                .is_none_or(|digest| arguments["source_digest"].as_str() != Some(digest))
            {
                return Ok(ToolDisposition::Immediate(
                    json!({"state":"unavailable","reason":"source_changed"}),
                ));
            }
        }
        let intent = config(self, row)?;
        let candidates = intent.context["acp_diagnostics"].as_array();
        let eligible = intent.context["purpose"] == "revision"
            && candidates.is_some_and(|items| {
                if start {
                    let attempt = arguments["attempt_id"].as_str();
                    attempt.is_some()
                        && items
                            .iter()
                            .any(|item| item["attempt_id"].as_str() == attempt)
                } else {
                    !items.is_empty()
                }
            });
        if !eligible {
            return Ok(ToolDisposition::Immediate(
                json!({"state":"unavailable","reason":"attempt_not_eligible"}),
            ));
        }
        let grant = PlanningGrant {
            run_id: lease.run_id,
            generation: lease.generation,
            execution_uid: lease.uid,
            deadline_ms: life.deadline_ms.context("planning deadline missing")?,
            lease_until_ms: life
                .lease_until_ms
                .context("planning lease expiration missing")?,
        };
        Ok(ToolDisposition::Forward(json!({
            "run_id": grant.run_id, "name": name, "request_id": request_id,
            "grant": grant, "arguments": *arguments,
        })))
    }
}
