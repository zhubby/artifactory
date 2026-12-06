//! [INPUT]: 依赖规划预算、Worker 租约、固定源码和候选制品身份。
//! [OUTPUT]: 复核节点任务的阶段和资源范围，签发控制面授权。
//! [POS]: 协调器 ACP 授权边界，与提案写入各自独立。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{PlanningStore, ToolDisposition, authorized, config};
use anyhow::{Context, Result};
use artifactory_database::sql;
use artifactory_planning_protocol::{Lease, PlanningGrant};
use serde_json::{Value, json};
use uuid::Uuid;

pub(super) fn check_verification_proposal(context: &Value, arguments: &Value) -> Result<()> {
    use anyhow::ensure;
    let artifact = &context["artifact"];
    ensure!(
        artifact["artifact_id"].is_string() && artifact["artifact_id"] == arguments["artifact_id"],
        "artifact verification identity changed"
    );
    let fields = arguments
        .as_object()
        .context("invalid artifact verification proposal")?;
    ensure!(
        match artifact["rule"].as_str() {
            Some("identity-v1") => fields.len() == 1,
            Some("native-smoke-v1") => fields.len() == 2 && uuid(&arguments["task_id"]).is_some(),
            _ => false,
        },
        "invalid artifact verification evidence"
    );
    Ok(())
}

fn uuid(value: &Value) -> Option<Uuid> {
    value
        .as_str()?
        .parse::<Uuid>()
        .ok()
        .filter(|id| !id.is_nil())
}

impl PlanningStore {
    pub(super) fn acp_tool(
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
        let start = name != "acp_get_diagnostic";
        if start {
            if life.calls >= life.max_calls {
                return Ok(ToolDisposition::Immediate(
                    json!({"state":"unavailable","reason":"insufficient_budget"}),
                ));
            }
            let source_digest: Option<String> = row.decode("source_digest")?;
            if !matches!(name, "acp_start_maintenance" | "acp_start_artifact_smoke")
                && source_digest
                    .as_deref()
                    .is_none_or(|digest| arguments["source_digest"].as_str() != Some(digest))
            {
                return Ok(ToolDisposition::Immediate(
                    json!({"state":"unavailable","reason":"source_changed"}),
                ));
            }
        }
        let intent = config(self, row)?;
        let preflight = intent.context["purpose"] == "initial";
        let (eligible, reason) = if intent.context["purpose"] == "artifact_verification" {
            let artifact = &intent.context["artifact"];
            let eligible = artifact["rule"] == "native-smoke-v1"
                && uuid(&artifact["artifact_id"]).is_some()
                && match name {
                    "acp_get_diagnostic" => uuid(&arguments["task_id"]).is_some(),
                    "acp_start_artifact_smoke" => {
                        arguments["artifact_id"] == artifact["artifact_id"]
                    }
                    _ => false,
                };
            (eligible, "artifact_verification_not_eligible")
        } else if intent.context["purpose"] == "placement" {
            (
                name == "acp_get_diagnostic"
                    || name == "acp_start_maintenance"
                        && arguments["target"].as_str().is_some_and(|target| {
                            intent.context["placement_task"]["targets"]
                                .get(target)
                                .is_some()
                        }),
                "maintenance_not_eligible",
            )
        } else if preflight
            && matches!(
                name,
                "acp_start_preflight" | "acp_start_source_trial" | "acp_get_diagnostic"
            )
        {
            let targets = intent.context["acp_preflight"]["targets"].as_array();
            let target = arguments["target"].as_str();
            (
                targets.is_some_and(|targets| {
                    if start {
                        target.is_some()
                            && targets.iter().any(|item| item.as_str() == target)
                            && arguments["revision"].is_null()
                    } else {
                        !targets.is_empty()
                    }
                }),
                "preflight_not_eligible",
            )
        } else {
            let candidates = intent.context["acp_diagnostics"].as_array();
            let attempt = if name == "acp_start_source_trial" {
                arguments["revision"]["attempt_id"].as_str()
            } else {
                arguments["attempt_id"].as_str()
            };
            (
                matches!(
                    name,
                    "acp_start_diagnostic" | "acp_start_source_trial" | "acp_get_diagnostic"
                ) && intent.context["purpose"] == "revision"
                    && candidates.is_some_and(|items| {
                        if start {
                            attempt.is_some()
                                && items
                                    .iter()
                                    .any(|item| item["attempt_id"].as_str() == attempt)
                        } else {
                            !items.is_empty()
                        }
                    }),
                "attempt_not_eligible",
            )
        };
        if !eligible {
            return Ok(ToolDisposition::Immediate(
                json!({"state":"unavailable","reason":reason}),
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
