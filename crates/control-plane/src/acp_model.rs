//! [INPUT]: 依赖设备 mTLS 会话、租户模型配置和 ACP 工单授权。
//! [OUTPUT]: 提供有界的模型元数据和推理流，供应商密钥仅用于服务端请求。
//! [POS]: 受管 Pi 与模型供应商之间的代理边界。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::{
    crypto, grpc,
    protocol::{AcpModelCall, AcpModelChunk, AcpModelReply, AcpModelRequest},
    state::AppState,
    store::{
        acp::Task,
        acp_model::{MANAGED_PI_ID, ModelProfile, ModelSession, model_origin},
    },
};
use artifactory_emissary_protocol::acp::TaskGrant;
use futures::{Stream, StreamExt};
use reqwest::{Client, Url};
use serde_json::{Value, json};
use std::{pin::Pin, time::Duration};
use tonic::{Request, Response, Status};
use uuid::Uuid;
use zeroize::Zeroizing;

const INPUT_BYTES: usize = 2 * 1024 * 1024;
const OUTPUT_BYTES: usize = 2 * 1024 * 1024;
const CHUNK_BYTES: usize = 32 * 1024;
const PROBE_REQUEST_TIMEOUT: Duration = Duration::from_secs(15);
const REVALIDATE_INTERVAL: Duration = Duration::from_secs(2);

pub(crate) type ModelStream = Pin<Box<dyn Stream<Item = Result<AcpModelChunk, Status>> + Send>>;

struct Access {
    scope: ModelSession,
    grant: Option<TaskGrant>,
}

impl Access {
    fn parse(node: Uuid, request: AcpModelRequest) -> Result<Self, Status> {
        let AcpModelRequest {
            startup_id,
            control_session,
            grant_json,
        } = request;
        let invalid = || Status::invalid_argument("invalid ACP model scope");
        let scope = ModelSession {
            node,
            startup: startup_id.parse().map_err(|_| invalid())?,
            session: control_session.parse().map_err(|_| invalid())?,
        };
        let grant = if grant_json.is_empty() {
            None
        } else {
            if grant_json.len() > 1024 {
                return Err(invalid());
            }
            let grant: TaskGrant = serde_json::from_str(&grant_json).map_err(|_| invalid())?;
            if grant.node_id != node
                || grant.startup_id != scope.startup
                || grant.control_session != scope.session
            {
                return Err(denied());
            }
            Some(grant)
        };
        Ok(Self { scope, grant })
    }

    async fn validate(
        &self,
        state: &AppState,
        continuing: bool,
    ) -> Result<(ModelProfile, Url, i64, Option<Task>), Status> {
        let (profile, origins) = state
            .store
            .acp_model_profile(self.scope)
            .await
            .map_err(grpc::internal)?
            .ok_or_else(denied)?;
        let url = model_url(&profile)?;
        let origin = url.origin().ascii_serialization();
        if !origins
            .as_array()
            .is_some_and(|origins| origins.iter().any(|value| value == &origin))
        {
            return Err(denied());
        }
        let now = chrono::Utc::now().timestamp_millis();
        let (until, task) = if let Some(grant) = &self.grant {
            let task = state
                .store
                .acp_task(grant.task_id)
                .await
                .map_err(grpc::internal)?
                .filter(|task| {
                    task.adapter_id == MANAGED_PI_ID
                        && !task.terminal()
                        && task.grant(grant.expires_at_ms) == *grant
                        && (continuing || grant.expires_at_ms > now)
                        && grant.expires_at_ms <= task.expires_at_ms
                        && task.expires_at_ms > now
                })
                .ok_or_else(denied)?;
            crate::acp::authorize_task(state, &task)
                .await
                .map_err(|_| denied())?
                .ok_or_else(denied)?;
            (task.deadline_ms, Some(task))
        } else {
            (now + PROBE_REQUEST_TIMEOUT.as_millis() as i64, None)
        };
        Ok((profile, url, until, task))
    }

    async fn check_profile(&self, state: &AppState, id: Uuid, revision: i32) -> Result<(), Status> {
        let (profile, _, _, _) = self.validate(state, true).await?;
        if profile.id != id || profile.revision != revision {
            return Err(denied());
        }
        Ok(())
    }
}

fn denied() -> Status {
    Status::permission_denied("ACP model access is unavailable or expired")
}

fn model_path(api: &str) -> Result<&'static str, Status> {
    match api {
        "openai-completions" => Ok("v1/chat/completions"),
        "openai-responses" => Ok("v1/responses"),
        "anthropic-messages" => Ok("v1/messages"),
        _ => Err(Status::failed_precondition(
            "unsupported ACP model protocol",
        )),
    }
}

fn model_url(profile: &ModelProfile) -> Result<Url, Status> {
    let path = model_path(&profile.api)?;
    let base = profile.base_url.trim_end_matches('/');
    if model_origin(base).is_none() {
        return Err(Status::failed_precondition("invalid ACP model endpoint"));
    }
    let suffix = if base.ends_with("/v1") {
        path.trim_start_matches("v1/")
    } else {
        path
    };
    Url::parse(&format!("{base}/{suffix}"))
        .map_err(|_| Status::failed_precondition("invalid ACP model endpoint"))
}

fn provider_body(
    profile: &ModelProfile,
    path: &str,
    data: &[u8],
    task: bool,
) -> Result<Vec<u8>, Status> {
    if path.strip_prefix('/').unwrap_or(path) != model_path(&profile.api)?
        || data.len() > INPUT_BYTES
    {
        return Err(Status::invalid_argument("invalid ACP model request"));
    }
    let mut value: Value =
        serde_json::from_slice(data).map_err(|_| Status::invalid_argument("invalid model body"))?;
    if value["model"] != profile.model
        || !value
            .as_object()
            .is_some_and(|body| !body.contains_key("base_url") && !body.contains_key("api_key"))
    {
        return Err(Status::invalid_argument("invalid ACP model identity"));
    }
    if task {
        let compatible_tools = value.get("tools").is_none_or(|tools| {
            tools.as_array().is_some_and(|tools| {
                tools.iter().all(|tool| {
                    if profile.api == "anthropic-messages" {
                        tool.get("type").is_none_or(|kind| kind == "custom")
                            && tool["input_schema"].is_object()
                    } else {
                        tool["type"] == "function"
                    }
                })
            })
        });
        if !compatible_tools
            || value.get("previous_response_id").is_some()
            || value.get("conversation").is_some()
            || value.get("store").is_some_and(|store| store != false)
        {
            return Err(Status::invalid_argument("unsupported ACP model options"));
        }
        if profile.api == "openai-responses" {
            value["store"] = json!(false);
        }
        // 转发重新编码的对象，使供应商看到同一份已校验字段。
        return serde_json::to_vec(&value).map_err(grpc::internal);
    }
    // 探测只发送固定证据，设备会话不能借用探测额度发送自定义提示。
    let prompt = concat!(
        "The installed SDK 12 differs from required SDK 13. ",
        "Return exactly this JSON object and nothing else: ",
        "{\"summary\":\"SDK version mismatch\",\"evidence_ids\":[\"probe-1\"],\"recommendations\":[]}"
    );
    let mut probe = json!({
        "model": profile.model,
        "stream": true,
    });
    if profile.api == "openai-responses" {
        probe["input"] = json!(prompt);
        probe["max_output_tokens"] = json!(1024);
        probe["store"] = json!(false);
    } else {
        probe["messages"] = json!([{"role":"user","content":prompt}]);
        let max_tokens_field =
            if profile.parameters["compat"]["max_tokens_field"] == "max_completion_tokens" {
                "max_completion_tokens"
            } else {
                "max_tokens"
            };
        probe[max_tokens_field] = json!(1024);
    }
    serde_json::to_vec(&probe).map_err(grpc::internal)
}

pub(crate) async fn describe(
    state: &AppState,
    request: Request<AcpModelRequest>,
) -> Result<Response<AcpModelReply>, Status> {
    let node = grpc::identity(state, &request).await?;
    let access = Access::parse(node, request.into_inner())?;
    let (profile, _, _, _) = access.validate(state, false).await?;
    Ok(Response::new(AcpModelReply {
        api: profile.api,
        model: profile.model,
        parameters_json: profile.parameters.to_string(),
    }))
}

pub(crate) async fn infer(
    state: &AppState,
    request: Request<AcpModelCall>,
) -> Result<Response<ModelStream>, Status> {
    let node = grpc::identity(state, &request).await?;
    let request = request.into_inner();
    let access = Access::parse(
        node,
        request
            .scope
            .ok_or_else(|| Status::invalid_argument("ACP model scope required"))?,
    )?;
    let (profile, url, until, task) = access.validate(state, false).await?;
    let body = provider_body(
        &profile,
        &request.path,
        &request.body,
        access.grant.is_some(),
    )?;
    let origin = url.origin().ascii_serialization();
    if !state
        .store
        .reserve_acp_model(
            access.scope,
            access.grant.as_ref(),
            task.as_ref(),
            &profile,
            &origin,
        )
        .await
        .map_err(grpc::internal)?
    {
        return Err(Status::resource_exhausted(
            "ACP model call is unavailable or exceeds budget",
        ));
    }
    let client = state
        .coordination
        .acp_model_http
        .get_or_try_init(|| async {
            Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .retry(reqwest::retry::never())
                .connect_timeout(Duration::from_secs(8))
                .build()
        })
        .await
        .map_err(|_| Status::unavailable("ACP model client unavailable"))?;
    let key = Zeroizing::new(
        String::from_utf8(
            crypto::open(&state.settings.master_key, &profile.key_ciphertext)
                .map_err(grpc::internal)?,
        )
        .map_err(|_| Status::failed_precondition("invalid ACP model credential"))?,
    );
    let duration = u64::try_from(until - chrono::Utc::now().timestamp_millis())
        .ok()
        .filter(|duration| *duration > 0)
        .map(Duration::from_millis)
        .ok_or_else(denied)?;
    let upstream = client
        .post(url)
        .body(body)
        .header("content-type", "application/json")
        .timeout(duration);
    let upstream = if profile.api == "anthropic-messages" {
        upstream
            .header("x-api-key", key.as_str())
            .header("anthropic-version", "2023-06-01")
    } else {
        upstream.bearer_auth(key.as_str())
    };
    let sending = upstream.send();
    tokio::pin!(sending);
    let mut tick = tokio::time::interval(REVALIDATE_INTERVAL);
    tick.tick().await;
    let response = loop {
        tokio::select! {
            biased;
            _ = tick.tick() => access.check_profile(state, profile.id, profile.revision).await?,
            response = &mut sending => break response
                .map_err(|_| Status::unavailable("ACP model provider unavailable"))?,
        }
    };
    let status = response.status().as_u16().into();
    let content_type = response
        .headers()
        .get("content-type")
        .and_then(|value| value.to_str().ok())
        .map_or_else(String::new, str::to_owned);
    let state = state.clone();
    let output = async_stream::try_stream! {
        yield AcpModelChunk { status, content_type, data: Vec::new() };
        if !(200..300).contains(&status) {
            return;
        }
        let mut bytes = 0;
        let mut stream = response.bytes_stream();
        loop {
            let event = tokio::select! {
                biased;
                _ = tick.tick() => None,
                event = stream.next() => Some(event),
            };
            let Some(event) = event else {
                access.check_profile(&state, profile.id, profile.revision).await?;
                continue;
            };
            let Some(chunk) = event else { break };
            let chunk = chunk.map_err(|_| Status::unavailable("ACP model response interrupted"))?;
            bytes += chunk.len();
            if bytes > OUTPUT_BYTES {
                Err(Status::resource_exhausted("ACP model response exceeds budget"))?;
            }
            for data in chunk.chunks(CHUNK_BYTES) {
                yield AcpModelChunk { data: data.to_vec(), ..Default::default() };
            }
        }
    };
    Ok(Response::new(Box::pin(output)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn profile() -> ModelProfile {
        ModelProfile {
            id: Uuid::new_v4(),
            revision: 1,
            api: "openai-completions".into(),
            base_url: "https://model.example/v1".into(),
            model: "workspace-model".into(),
            key_ciphertext: "fixture".into(),
            parameters: json!({"compat":{"max_tokens_field":"max_completion_tokens"}}),
            max_calls: 1,
        }
    }

    #[test]
    fn readiness_uses_a_fixed_prompt_and_model_endpoint() {
        let profile = profile();
        assert_eq!(
            model_url(&profile).unwrap().as_str(),
            "https://model.example/v1/chat/completions"
        );
        let sent = provider_body(
            &profile,
            "/v1/chat/completions",
            br#"{"model":"workspace-model","messages":[{"role":"user","content":"arbitrary"}]}"#,
            false,
        )
        .unwrap();
        let sent: Value = serde_json::from_slice(&sent).unwrap();
        assert!(!sent.to_string().contains("arbitrary"));
        assert!(sent.to_string().contains("probe-1"));
        assert_eq!(sent["max_completion_tokens"], 1024);
        assert!(provider_body(&profile, "/v1/models", b"{}", false).is_err());
    }

    #[test]
    fn task_requires_the_workspace_model_and_rejects_hosted_tools() {
        let mut profile = profile();
        profile.api = "openai-responses".into();
        let body = br#"{"model":"workspace-model","input":"evidence","store":false}"#;
        let forwarded = provider_body(&profile, "/v1/responses", body, true).unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&forwarded).unwrap(),
            serde_json::from_slice::<Value>(body).unwrap(),
        );
        for body in [
            br#"{"model":"foreign-model"}"#.as_slice(),
            br#"{"model":"workspace-model","tools":[{"type":"web_search"}]}"#,
            br#"{"model":"workspace-model","previous_response_id":"foreign"}"#,
        ] {
            assert!(provider_body(&profile, "/v1/responses", body, true).is_err());
        }
    }
}
