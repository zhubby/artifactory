//! [INPUT]: 依赖工单授权的节点探针、源码试跑或维护动作，以及会话撤销信号。
//! [OUTPUT]: 提供单次会话的 MCP 工具及本机证据。
//! [POS]: ACP 适配器通过会话令牌访问固定作用域的工具。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::AcpFailure;
use crate::{config::Config, doctor};
use agent_client_protocol::v1::schema::{HttpHeader, McpServer, McpServerHttp};
use artifactory_emissary_protocol::{
    acp::PREFLIGHT_EVIDENCE_ID,
    maintenance::{Action, EVIDENCE_ID as MAINTENANCE_EVIDENCE_ID, Receipt},
    operations::{ProbeErrorCode, ProbeReport},
    source_trial::{SOURCE_TRIAL_EVIDENCE_ID, SourceTrialInput, SourceTrialObservation},
};
use artifactory_source_checkout::PrepareResponse;
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::post,
};
use serde_json::{Value, json};
use std::{collections::BTreeMap, sync::Arc, time::Duration};
use subtle::ConstantTimeEq;
use tokio::{
    net::TcpListener,
    sync::{mpsc, oneshot},
    task::JoinHandle,
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

const MCP_VERSION: &str = "2025-03-26";
const MCP_NAME: &str = "emissary_preflight";
const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
type Reports = BTreeMap<String, ProbeReport>;

pub(super) struct Tools {
    pub endpoint: String,
    authorization: String,
    cancel: CancellationToken,
    http: JoinHandle<()>,
    evidence_id: &'static str,
    worker: JoinHandle<Result<Observations, AcpFailure>>,
}

#[derive(Clone)]
struct ToolState {
    authorization: String,
    authority: String,
    catalog: ToolCatalog,
    requests: mpsc::Sender<ToolRequest>,
    cancel: CancellationToken,
}

#[derive(Clone)]
enum ToolCatalog {
    Probes(Arc<[String]>),
    SourceTrial,
    Maintenance,
}

struct ToolRequest {
    probe_id: Option<String>,
    reply: oneshot::Sender<Value>,
}

pub(super) struct AuthorizedTrial {
    pub specification: SourceTrialInput,
    pub material: TrialMaterial,
    pub source_digest: String,
}

pub(super) enum TrialMaterial {
    Source(Box<PrepareResponse>),
    Artifact(Box<artifactory_emissary_protocol::acp::StartTask>),
}

pub(super) enum Observations {
    Probes(Reports),
    SourceTrial(Option<SourceTrialObservation>),
    Maintenance(Option<Receipt>),
}

impl Tools {
    pub(super) async fn start(
        cfg: &Config,
        allowed: &[String],
        parent_cancel: &CancellationToken,
    ) -> Result<Self, AcpFailure> {
        let (tools, requests) =
            Self::listen(ToolCatalog::Probes(Arc::from(allowed)), parent_cancel).await?;
        let probe_config = Config {
            tools: cfg.tools.clone(),
            ..Config::default()
        };
        let cancel = tools.cancel.clone();
        Ok(tools.start_worker(async move {
            run_probes(probe_config, cancel, requests)
                .await
                .map(Observations::Probes)
        }))
    }

    pub(super) async fn start_source_trial(
        cfg: &Config,
        trial: AuthorizedTrial,
        parent_cancel: &CancellationToken,
    ) -> Result<Self, AcpFailure> {
        let (tools, requests) = Self::listen(ToolCatalog::SourceTrial, parent_cancel).await?;
        let mut trial_config = Config {
            root: cfg.root.clone(),
            git_ca_file: cfg.git_ca_file.clone(),
            tools: cfg.tools.clone(),
            acp: super::AcpSettings {
                source_trials: cfg.acp.source_trials.clone(),
                ..Default::default()
            },
            ..Default::default()
        };
        if matches!(&trial.material, TrialMaterial::Artifact(_)) {
            trial_config.endpoint.clone_from(&cfg.endpoint);
            trial_config.ca_file.clone_from(&cfg.ca_file);
            trial_config
                .certificate_file
                .clone_from(&cfg.certificate_file);
            trial_config.key_file.clone_from(&cfg.key_file);
        }
        let cancel = tools.cancel.clone();
        Ok(tools.start_worker(async move {
            run_trial(trial_config, trial, cancel, requests)
                .await
                .map(Observations::SourceTrial)
        }))
    }

    pub(super) async fn start_maintenance(
        cfg: &Config,
        id: Uuid,
        action: Action,
        parent_cancel: &CancellationToken,
    ) -> Result<Self, AcpFailure> {
        let (tools, requests) = Self::listen(ToolCatalog::Maintenance, parent_cancel).await?;
        let cfg = Config {
            root: cfg.root.clone(),
            acp: super::AcpSettings {
                maintenance: cfg.acp.maintenance.clone(),
                ..Default::default()
            },
            ..Default::default()
        };
        let cancel = tools.cancel.clone();
        Ok(tools.start_worker(async move {
            Ok(Observations::Maintenance(
                run_maintenance(cfg, id, action, cancel, requests).await,
            ))
        }))
    }
}

struct Listener {
    endpoint: String,
    authorization: String,
    cancel: CancellationToken,
    http: JoinHandle<()>,
    evidence_id: &'static str,
}

impl Tools {
    async fn listen(
        catalog: ToolCatalog,
        parent_cancel: &CancellationToken,
    ) -> Result<(Listener, mpsc::Receiver<ToolRequest>), AcpFailure> {
        let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
            .await
            .map_err(|_| AcpFailure::Isolation)?;
        let authority = listener
            .local_addr()
            .map_err(|_| AcpFailure::Isolation)?
            .to_string();
        let endpoint = format!("http://{authority}/mcp");
        let authorization = format!("Bearer {}", Uuid::new_v4());
        let cancel = parent_cancel.child_token();
        let (capacity, evidence_id) = match &catalog {
            ToolCatalog::Probes(allowed) => (allowed.len(), PREFLIGHT_EVIDENCE_ID),
            ToolCatalog::SourceTrial => (1, SOURCE_TRIAL_EVIDENCE_ID),
            ToolCatalog::Maintenance => (1, MAINTENANCE_EVIDENCE_ID),
        };
        let (requests, receiver) = mpsc::channel(capacity);
        let state = ToolState {
            authorization: authorization.clone(),
            authority,
            catalog,
            requests,
            cancel: cancel.clone(),
        };
        let http = tokio::spawn(async move {
            let app = Router::new()
                .route("/mcp", post(rpc))
                .layer(DefaultBodyLimit::max(8 * 1024))
                .with_state(state);
            let _ = axum::serve(listener, app).await;
        });
        Ok((
            Listener {
                endpoint,
                authorization,
                cancel,
                http,
                evidence_id,
            },
            receiver,
        ))
    }

    pub(super) fn server(&self) -> McpServer {
        McpServer::Http(
            McpServerHttp::new(MCP_NAME, &self.endpoint)
                .headers(vec![HttpHeader::new("Authorization", &self.authorization)]),
        )
    }

    pub(super) fn evidence_id(&self) -> &'static str {
        self.evidence_id
    }

    pub(super) fn revoke(&self) {
        self.cancel.cancel();
    }

    pub(super) async fn close(self) -> Result<Observations, AcpFailure> {
        self.revoke();
        self.http.abort();
        let _ = self.http.await;
        self.worker.await.map_err(|_| AcpFailure::Cleanup)?
    }
}

impl Listener {
    fn start_worker(
        self,
        worker: impl std::future::Future<Output = Result<Observations, AcpFailure>> + Send + 'static,
    ) -> Tools {
        Tools {
            endpoint: self.endpoint,
            authorization: self.authorization,
            cancel: self.cancel,
            http: self.http,
            evidence_id: self.evidence_id,
            worker: tokio::spawn(worker),
        }
    }
}

async fn run_probes(
    cfg: Config,
    cancel: CancellationToken,
    mut requests: mpsc::Receiver<ToolRequest>,
) -> Result<Reports, AcpFailure> {
    let mut reports = Reports::new();
    loop {
        let request = tokio::select! {
            biased;
            _ = cancel.cancelled() => break,
            request = requests.recv() => match request {
                Some(request) => request,
                None => break,
            },
        };
        // 请求断开后仍等待探针清理。重复请求复用实体回执。
        if request.reply.is_closed() {
            continue;
        }
        let Some(id) = request.probe_id else {
            return Err(AcpFailure::Protocol);
        };
        let report = match reports.get(&id) {
            Some(report) => report.clone(),
            None => {
                let report = doctor::probe_report(&cfg, &id, &cancel, PROBE_TIMEOUT).await;
                reports.insert(id.clone(), report.clone());
                report
            }
        };
        let cleanup_failed = report.error_code == Some(ProbeErrorCode::CleanupFailed);
        let _ = request.reply.send(tool_result(json!({
            "evidence_id": PREFLIGHT_EVIDENCE_ID, "probe_id": id, "report": report
        })));
        if cleanup_failed {
            return Err(AcpFailure::Cleanup);
        }
    }
    Ok(reports)
}

async fn run_trial(
    cfg: Config,
    trial: AuthorizedTrial,
    cancel: CancellationToken,
    mut requests: mpsc::Receiver<ToolRequest>,
) -> Result<Option<SourceTrialObservation>, AcpFailure> {
    let mut material = Some(trial.material);
    let mut outcome = None;
    loop {
        let request = tokio::select! {
            biased;
            _ = cancel.cancelled() => break,
            request = requests.recv() => match request {
                Some(request) => request,
                None => break,
            },
        };
        if request.reply.is_closed() {
            continue;
        }
        let result = match material.take() {
            Some(TrialMaterial::Source(material)) => outcome.insert(
                super::run_source_trial(
                    &cfg,
                    &trial.specification,
                    *material,
                    &trial.source_digest,
                    &cancel,
                )
                .await,
            ),
            Some(TrialMaterial::Artifact(start)) => outcome.insert(
                check_artifact(
                    &cfg,
                    &trial.specification,
                    &trial.source_digest,
                    &start,
                    &cancel,
                )
                .await,
            ),
            None => outcome.as_mut().ok_or(AcpFailure::Protocol)?,
        };
        let response = match result {
            Ok(observation) => tool_result(json!({
                "evidence_id": SOURCE_TRIAL_EVIDENCE_ID, "observation": observation
            })),
            Err(AcpFailure::Cleanup) => return Err(AcpFailure::Cleanup),
            Err(error) => tool_error(error.reason()),
        };
        let _ = request.reply.send(response);
    }
    outcome.transpose()
}

async fn check_artifact(
    cfg: &Config,
    specification: &SourceTrialInput,
    source_digest: &str,
    start: &artifactory_emissary_protocol::acp::StartTask,
    cancel: &CancellationToken,
) -> Result<SourceTrialObservation, AcpFailure> {
    let artifact = specification
        .artifact
        .as_ref()
        .ok_or(AcpFailure::InvalidResult)?;
    let recipe = cfg
        .acp
        .source_trials
        .get(&specification.recipe)
        .filter(|recipe| {
            recipe.artifact_smoke.as_ref() == Some(&artifact.scope)
                && recipe
                    .digest()
                    .is_ok_and(|digest| digest == specification.recipe_sha256)
        })
        .ok_or(AcpFailure::InvalidResult)?;
    let material = crate::source::acquire_trial_material(cfg, start, cancel)
        .await
        .map_err(|_| AcpFailure::InvalidResult)?;
    let exit_code = super::run_artifact_check(
        cfg,
        recipe,
        &material.artifact_url,
        artifact.size,
        &artifact.sha256,
        cancel,
    )
    .await?;
    Ok(SourceTrialObservation {
        source_digest: source_digest.into(),
        specification_digest: specification
            .digest()
            .map_err(|_| AcpFailure::InvalidResult)?,
        exit_code,
    })
}

async fn run_maintenance(
    cfg: Config,
    id: Uuid,
    action: Action,
    cancel: CancellationToken,
    mut requests: mpsc::Receiver<ToolRequest>,
) -> Option<Receipt> {
    let mut receipt = None;
    loop {
        let request = tokio::select! {
            biased;
            _ = cancel.cancelled() => break,
            request = requests.recv() => match request {
                Some(request) => request,
                None => break,
            },
        };
        if request.reply.is_closed() {
            continue;
        }
        if receipt.is_none() {
            receipt = super::maintenance::execute(&cfg, id, &action, &cancel)
                .await
                .ok();
        }
        let response = match &receipt {
            Some(receipt) => tool_result(json!({
                "evidence_id": MAINTENANCE_EVIDENCE_ID,
                "receipt": receipt
            })),
            None => tool_error("Managed maintenance did not complete."),
        };
        let _ = request.reply.send(response);
    }
    receipt
}

async fn rpc(
    State(state): State<ToolState>,
    headers: HeaderMap,
    Json(message): Json<Value>,
) -> Response {
    if state.cancel.is_cancelled() {
        return StatusCode::GONE.into_response();
    }
    if headers.contains_key(header::ORIGIN)
        || headers
            .get(header::HOST)
            .is_none_or(|host| host != state.authority.as_str())
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    if !headers
        .get(header::AUTHORIZATION)
        .is_some_and(|value| bool::from(value.as_bytes().ct_eq(state.authorization.as_bytes())))
    {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    if message["jsonrpc"] != "2.0" {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let method = message["method"].as_str();
    let Some(id) = message
        .get("id")
        .filter(|id| id.is_string() || id.is_number())
    else {
        return if method == Some("notifications/initialized") {
            StatusCode::ACCEPTED
        } else {
            StatusCode::BAD_REQUEST
        }
        .into_response();
    };
    let result = match method {
        Some("initialize") => json!({
            "protocolVersion": MCP_VERSION,
            "capabilities": {"tools": {}},
            "serverInfo": {"name": MCP_NAME, "version": "1"}
        }),
        Some("ping") => json!({}),
        Some("tools/list") => json!({"tools": [state.catalog.definition()]}),
        Some("tools/call") => call(&state, &message["params"]).await,
        _ => {
            return Json(json!({"jsonrpc":"2.0","id":id,
            "error":{"code":-32601,"message":"Method not supported"}}))
            .into_response();
        }
    };
    Json(json!({"jsonrpc":"2.0","id":id,"result":result})).into_response()
}

impl ToolCatalog {
    fn definition(&self) -> Value {
        match self {
            Self::Probes(allowed) => json!({
                "name": "probe_tool",
                "description": "Measure availability and version of an authorized native tool.",
                "inputSchema": {
                    "type": "object",
                    "properties": {"id": {"type": "string", "enum": allowed.as_ref()}},
                    "required": ["id"],
                    "additionalProperties": false
                }
            }),
            Self::SourceTrial => json!({
                "name": "run_source_trial",
                "description": "Execute the authorized recipe against the fixed source or candidate artifact and report its exit code.",
                "inputSchema": {"type": "object", "properties": {}, "additionalProperties": false}
            }),
            Self::Maintenance => json!({
                "name": "execute_maintenance",
                "description": "Execute the authorized managed action and read its measured receipt.",
                "inputSchema": {"type": "object", "properties": {}, "additionalProperties": false}
            }),
        }
    }
}

async fn call(state: &ToolState, params: &Value) -> Value {
    let arguments = params.get("arguments");
    let probe_id = match (&state.catalog, params["name"].as_str()) {
        (ToolCatalog::Probes(allowed), Some("probe_tool")) => {
            let Some(id) = arguments
                .and_then(Value::as_object)
                .filter(|args| args.len() == 1)
                .and_then(|args| args.get("id"))
                .and_then(Value::as_str)
                .filter(|id| allowed.iter().any(|allowed| allowed == id))
            else {
                return tool_error("Probe is unavailable for this call.");
            };
            Some(id.into())
        }
        (ToolCatalog::SourceTrial, Some("run_source_trial"))
        | (ToolCatalog::Maintenance, Some("execute_maintenance"))
            if arguments
                .is_none_or(|args| args.as_object().is_some_and(|args| args.is_empty())) =>
        {
            None
        }
        _ => return tool_error("Tool is unavailable for this call."),
    };
    let (reply, result) = oneshot::channel();
    if state
        .requests
        .try_send(ToolRequest { probe_id, reply })
        .is_ok()
        && let Ok(result) = result.await
    {
        return result;
    }
    tool_error("Tool is unavailable for this call.")
}

fn tool_result(evidence: Value) -> Value {
    json!({"content":[{"type":"text","text":evidence.to_string()}], "structuredContent":evidence})
}

fn tool_error(message: &str) -> Value {
    json!({"isError":true,"content":[{"type":"text","text":message}]})
}
