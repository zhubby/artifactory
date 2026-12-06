//! [INPUT]: 内置 Pi 会话、当前设备身份和可续期的 ACP 工单授权。
//! [OUTPUT]: 向会话提供只访问当前授权模型的回环流。
//! [POS]: 内置 Pi 与控制面 mTLS 推理入口之间的边界。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::AcpFailure;
use crate::{client, config::Config, protocol as pb};
use artifactory_emissary_protocol::acp::TaskGrant;
use axum::{
    Router,
    body::{Body, Bytes},
    extract::{DefaultBodyLimit, State},
    http::{HeaderMap, HeaderValue, StatusCode, Uri, header},
    response::{IntoResponse, Response},
    routing::post,
};
use futures::TryStreamExt;
use std::{collections::BTreeMap, time::Duration};
use subtle::ConstantTimeEq;
use tokio::{net::TcpListener, sync::watch, task::JoinHandle, time::timeout};
use tokio_util::sync::CancellationToken;
use tonic::transport::Channel;
use uuid::Uuid;

#[derive(Clone)]
pub struct Scope {
    pub(crate) cfg: Config,
    pub(crate) startup: Uuid,
    pub(crate) session: Uuid,
    pub(crate) grant: Option<watch::Receiver<TaskGrant>>,
}

impl Scope {
    fn request(&self) -> Result<pb::AcpModelRequest, AcpFailure> {
        Ok(pb::AcpModelRequest {
            startup_id: self.startup.to_string(),
            control_session: self.session.to_string(),
            grant_json: self
                .grant
                .as_ref()
                .map(|grant| serde_json::to_string(&*grant.borrow()))
                .transpose()
                .map_err(|_| AcpFailure::Protocol)?
                .unwrap_or_default(),
        })
    }
}

pub(super) struct Bridge {
    env: BTreeMap<String, String>,
    cancel: CancellationToken,
    task: JoinHandle<()>,
}

#[derive(Clone)]
struct Proxy {
    scope: Scope,
    control: pb::control_client::ControlClient<Channel>,
    token: String,
    path: &'static str,
    cancel: CancellationToken,
}

impl Bridge {
    pub(super) async fn start(
        scope: Scope,
        cancel: &CancellationToken,
    ) -> Result<Self, AcpFailure> {
        let mut control = client::control(&scope.cfg)
            .await
            .map_err(|_| AcpFailure::Protocol)?;
        let profile = control
            .get_acp_model(scope.request()?)
            .await
            .map_err(grpc_failure)?
            .into_inner();
        let path = match profile.api.as_str() {
            "openai-completions" => "/v1/chat/completions",
            "openai-responses" => "/v1/responses",
            "anthropic-messages" => "/v1/messages",
            _ => return Err(AcpFailure::Protocol),
        };
        let parameters: serde_json::Value =
            serde_json::from_str(&profile.parameters_json).map_err(|_| AcpFailure::Protocol)?;
        let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
            .await
            .map_err(|_| AcpFailure::Isolation)?;
        let addr = listener.local_addr().map_err(|_| AcpFailure::Isolation)?;
        let token = Uuid::new_v4().simple().to_string();
        let cancel = cancel.child_token();
        let router = Router::new()
            .route(path, post(infer))
            .layer(DefaultBodyLimit::max(2 * 1024 * 1024))
            .with_state(Proxy {
                scope,
                control,
                token: token.clone(),
                path,
                cancel: cancel.clone(),
            });
        let shutdown = cancel.clone();
        let task = tokio::spawn(async move {
            let _ = axum::serve(listener, router)
                .with_graceful_shutdown(shutdown.cancelled_owned())
                .await;
        });
        let env = BTreeMap::from([
            (
                "ARTIFACTORY_PI_MODEL_URL".into(),
                format!("http://{addr}/v1"),
            ),
            ("ARTIFACTORY_PI_MODEL_TOKEN".into(), token),
            (
                "ARTIFACTORY_PI_MODEL_CONFIG".into(),
                serde_json::json!({
                    "api": profile.api, "model": profile.model, "parameters": parameters,
                })
                .to_string(),
            ),
        ]);
        Ok(Self { env, cancel, task })
    }

    pub(super) fn environment(&self) -> &BTreeMap<String, String> {
        &self.env
    }
}

impl Drop for Bridge {
    fn drop(&mut self) {
        self.cancel.cancel();
        self.task.abort();
    }
}

async fn infer(State(proxy): State<Proxy>, uri: Uri, headers: HeaderMap, body: Bytes) -> Response {
    let supplied = headers
        .get(header::AUTHORIZATION)
        .and_then(|header| header.to_str().ok())
        .and_then(|header| header.strip_prefix("Bearer "))
        .or_else(|| {
            headers
                .get("x-api-key")
                .and_then(|header| header.to_str().ok())
        });
    if uri.query().is_some()
        || !supplied.is_some_and(|value| bool::from(value.as_bytes().ct_eq(proxy.token.as_bytes())))
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Ok(scope) = proxy.scope.request() else {
        return StatusCode::FORBIDDEN.into_response();
    };
    let mut control = proxy.control;
    let request = pb::AcpModelCall {
        scope: Some(scope),
        path: proxy.path.into(),
        body: body.to_vec(),
    };
    let mut stream = match tokio::select! {
        _ = proxy.cancel.cancelled() => return StatusCode::SERVICE_UNAVAILABLE.into_response(),
        result = timeout(Duration::from_secs(30), control.request_acp_model(request)) => result,
    } {
        Ok(Ok(response)) => response.into_inner(),
        Ok(Err(status)) => return http_failure(&status).into_response(),
        Err(_) => return StatusCode::GATEWAY_TIMEOUT.into_response(),
    };
    let first = match tokio::select! {
        _ = proxy.cancel.cancelled() => return StatusCode::SERVICE_UNAVAILABLE.into_response(),
        result = stream.message() => result,
    } {
        Ok(Some(chunk)) => chunk,
        Ok(None) => return StatusCode::BAD_GATEWAY.into_response(),
        Err(status) => return http_failure(&status).into_response(),
    };
    let status = u16::try_from(first.status)
        .ok()
        .and_then(|code| StatusCode::from_u16(code).ok())
        .unwrap_or(StatusCode::BAD_GATEWAY);
    if !status.is_success() {
        return status.into_response();
    }
    let data = futures::stream::try_unfold((stream, proxy.cancel), |(mut stream, cancel)| async move {
        tokio::select! {
            _ = cancel.cancelled() => Ok(None),
            result = stream.message() => result.map(|chunk| chunk.map(|chunk| (Bytes::from(chunk.data), (stream, cancel))))
        }
    }).map_err(std::io::Error::other);
    let mut response = (status, Body::from_stream(data)).into_response();
    if let Ok(content_type) = HeaderValue::from_str(&first.content_type) {
        response
            .headers_mut()
            .insert(header::CONTENT_TYPE, content_type);
    }
    response
}

fn http_failure(status: &tonic::Status) -> StatusCode {
    match status.code() {
        tonic::Code::PermissionDenied | tonic::Code::Unauthenticated => StatusCode::FORBIDDEN,
        tonic::Code::ResourceExhausted => StatusCode::TOO_MANY_REQUESTS,
        tonic::Code::InvalidArgument => StatusCode::BAD_REQUEST,
        _ => StatusCode::BAD_GATEWAY,
    }
}

fn grpc_failure(status: tonic::Status) -> AcpFailure {
    match status.code() {
        tonic::Code::PermissionDenied | tonic::Code::Unauthenticated => AcpFailure::Authentication,
        tonic::Code::DeadlineExceeded => AcpFailure::TimedOut,
        _ => AcpFailure::Protocol,
    }
}
