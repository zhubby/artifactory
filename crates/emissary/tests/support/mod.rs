//! [INPUT]: 依赖共享mTLS材料、HTTP Git、Hello事务回调和日志存储。
//! [OUTPUT]: 提供控制与终端夹具、绑定工单的试跑材料和模型流。
//! [POS]: Emissary 集成测试共享支持；诊断不输出配置和命令。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
//! Loopback mTLS peer for runtime lifecycle tests; no business scheduler is simulated.
#![allow(dead_code, reason = "共享夹具由独立集成测试按需调用")]
use artifactory_emissary::{config::Config, protocol as pb};
mod tls;
use std::{
    collections::{HashMap, HashSet},
    future::Future,
    path::Path,
    pin::Pin,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    time::Duration,
};
pub use tls::TlsMaterial;
use tokio::sync::mpsc;
use tokio_stream::wrappers::ReceiverStream;
use tokio_util::sync::CancellationToken;
use tonic::{Request, Response, Status, Streaming};

pub type HelloHook = Arc<
    dyn Fn(pb::EmissaryEvent) -> Pin<Box<dyn Future<Output = Result<(), Status>> + Send>>
        + Send
        + Sync,
>;

type AcpModelProfile =
    Arc<dyn Fn(&pb::AcpModelRequest) -> Result<pb::AcpModelReply, Status> + Send + Sync>;
type AcpModelStream =
    Arc<dyn Fn(&pb::AcpModelCall) -> Result<Vec<pb::AcpModelChunk>, Status> + Send + Sync>;

#[derive(Clone)]
struct AcpModelHooks {
    profile: AcpModelProfile,
    stream: AcpModelStream,
}

fn acp_model_hooks<T>(
    hooks: &Mutex<Option<AcpModelHooks>>,
    request: &Request<T>,
) -> Result<AcpModelHooks, Status> {
    if request.peer_certs().is_none() {
        return Err(Status::unauthenticated("client certificate required"));
    }
    hooks
        .lock()
        .expect("model hook mutex poisoned")
        .clone()
        .ok_or_else(|| Status::unimplemented("fixture model unavailable"))
}

pub struct Connection {
    pub hello: pb::EmissaryEvent,
    pub commands: mpsc::Sender<pb::Command>,
    pub events: mpsc::Receiver<pb::EmissaryEvent>,
}
impl Connection {
    pub async fn event(&mut self, kind: &str) -> pb::EmissaryEvent {
        tokio::time::timeout(Duration::from_secs(15), async {
            loop {
                let event = self
                    .events
                    .recv()
                    .await
                    .expect("runtime disconnected before event");
                if event.kind == kind {
                    return event;
                }
            }
        })
        .await
        .expect("runtime event timed out")
    }
    pub async fn closed(&mut self) {
        tokio::time::timeout(Duration::from_secs(15), async {
            while self.events.recv().await.is_some() {}
        })
        .await
        .expect("runtime did not disconnect");
    }
}
#[derive(Clone)]
struct Peer {
    connected: mpsc::Sender<Connection>,
    terminals: mpsc::Sender<TerminalConnection>,
    logs: Arc<Mutex<HashMap<String, Vec<u8>>>>,
    ack_delay: Duration,
    metrics: Arc<TransportMetrics>,
    materials: Arc<Mutex<HashMap<String, String>>>,
    trial_material: Arc<Mutex<Option<TrialMaterial>>>,
    hello_hook: Arc<Mutex<Option<HelloHook>>>,
    acp_model: Arc<Mutex<Option<AcpModelHooks>>>,
}

struct TrialMaterial {
    request: pb::TrialMaterialRequest,
    reply: pb::SourceMaterialReply,
}

pub struct TerminalConnection {
    pub hello: pb::TerminalFrame,
    pub commands: mpsc::Sender<Result<pb::TerminalFrame, Status>>,
    pub events: mpsc::Receiver<pb::TerminalFrame>,
}

#[tonic::async_trait]
impl pb::terminal_server::Terminal for Peer {
    type ConnectStream = ReceiverStream<Result<pb::TerminalFrame, Status>>;

    async fn connect(
        &self,
        request: Request<Streaming<pb::TerminalFrame>>,
    ) -> Result<Response<Self::ConnectStream>, Status> {
        if request.extensions().get::<tonic::transport::server::TlsConnectInfo<tonic::transport::server::TcpConnectInfo>>()
            .and_then(|info| info.peer_certs()).is_none() {
            return Err(Status::unauthenticated("client certificate required"));
        }
        let mut incoming = request.into_inner();
        let hello = incoming
            .message()
            .await?
            .ok_or_else(|| Status::invalid_argument("terminal hello required"))?;
        let (commands, response) = mpsc::channel(64);
        let (events, receiver) = mpsc::channel(64);
        self.terminals
            .send(TerminalConnection {
                hello,
                commands,
                events: receiver,
            })
            .await
            .map_err(|_| Status::unavailable("fixture completed"))?;
        tokio::spawn(async move {
            while let Ok(Some(frame)) = incoming.message().await {
                if events.send(frame).await.is_err() {
                    break;
                }
            }
        });
        Ok(Response::new(ReceiverStream::new(response)))
    }
}

#[derive(Default)]
pub struct TransportMetrics {
    pub tcp_accepted: AtomicUsize,
    pub accepted: AtomicUsize,
    pub tls_rejected: AtomicUsize,
    pub last_tls_error: Mutex<Option<String>>,
    pub log_batches: AtomicUsize,
    pub fail_next_log: AtomicBool,
}
#[tonic::async_trait]
impl pb::control_server::Control for Peer {
    type RequestAcpModelStream =
        tokio_stream::Iter<std::vec::IntoIter<Result<pb::AcpModelChunk, Status>>>;

    async fn get_acp_model(
        &self,
        request: Request<pb::AcpModelRequest>,
    ) -> Result<Response<pb::AcpModelReply>, Status> {
        let hooks = acp_model_hooks(&self.acp_model, &request)?;
        (hooks.profile)(request.get_ref()).map(Response::new)
    }

    async fn request_acp_model(
        &self,
        request: Request<pb::AcpModelCall>,
    ) -> Result<Response<Self::RequestAcpModelStream>, Status> {
        let hooks = acp_model_hooks(&self.acp_model, &request)?;
        let chunks = (hooks.stream)(request.get_ref())?;
        let frames: Vec<_> = chunks.into_iter().map(Ok).collect();
        Ok(Response::new(tokio_stream::iter(frames)))
    }

    async fn acquire_trial_material(
        &self,
        request: Request<pb::TrialMaterialRequest>,
    ) -> Result<Response<pb::SourceMaterialReply>, Status> {
        if request.extensions().get::<tonic::transport::server::TlsConnectInfo<tonic::transport::server::TcpConnectInfo>>()
            .and_then(|info| info.peer_certs()).is_none() {
            return Err(Status::unauthenticated("client certificate required"));
        }
        let mut material = self
            .trial_material
            .lock()
            .expect("trial material mutex poisoned");
        if material
            .as_ref()
            .is_none_or(|trial| &trial.request != request.get_ref())
        {
            return Err(Status::permission_denied(
                "trial material is not authorized",
            ));
        }
        Ok(Response::new(material.take().unwrap().reply))
    }

    async fn renew_emissary_asset(
        &self,
        _: Request<pb::EmissaryAssetRenewRequest>,
    ) -> Result<Response<pb::EmissaryAssetRenewReply>, Status> {
        Err(Status::unimplemented("fixture renewal unsupported"))
    }

    async fn acquire_source_material(
        &self,
        request: Request<pb::SourceMaterialRequest>,
    ) -> Result<Response<pb::SourceMaterialReply>, Status> {
        if request.extensions().get::<tonic::transport::server::TlsConnectInfo<tonic::transport::server::TcpConnectInfo>>()
            .and_then(|info|info.peer_certs()).is_none() { return Err(Status::unauthenticated("client certificate required")); }
        let input = request.into_inner();
        let material = self
            .materials
            .lock()
            .expect("source materials mutex poisoned")
            .get(&input.source_digest)
            .cloned()
            .ok_or_else(|| Status::permission_denied("source manifest is not authorized"))?;
        Ok(Response::new(pb::SourceMaterialReply {
            material_json: material,
            artifact_url: String::new(),
        }))
    }
    async fn acquire_signing_material(
        &self,
        _: Request<pb::SigningMaterialRequest>,
    ) -> Result<Response<pb::SigningMaterialReply>, Status> {
        Err(Status::unimplemented("test peer has no signing materials"))
    }
    async fn record_signing_evidence(
        &self,
        _: Request<pb::SigningEvidenceRequest>,
    ) -> Result<Response<pb::SigningEvidenceReply>, Status> {
        Err(Status::unimplemented(
            "test peer has no signing evidence store",
        ))
    }

    type ConnectStream = ReceiverStream<Result<pb::Command, Status>>;
    async fn connect(
        &self,
        request: Request<Streaming<pb::EmissaryEvent>>,
    ) -> Result<Response<Self::ConnectStream>, Status> {
        if request.extensions().get::<tonic::transport::server::TlsConnectInfo<tonic::transport::server::TcpConnectInfo>>()
            .and_then(|info|info.peer_certs()).is_none() {
            return Err(Status::unauthenticated("client certificate required"));
        }
        let mut incoming = request.into_inner();
        let hello = incoming
            .message()
            .await?
            .ok_or_else(|| Status::invalid_argument("hello required"))?;
        let hook = self
            .hello_hook
            .lock()
            .map_err(|_| Status::internal("hello hook unavailable"))?
            .clone();
        if let Some(hook) = hook {
            hook(hello.clone()).await?;
        }
        let (commands, mut input) = mpsc::channel(32);
        let (events, receiver) = mpsc::channel(128);
        let (output, response) = mpsc::channel(64);
        self.connected
            .send(Connection {
                hello: hello.clone(),
                commands,
                events: receiver,
            })
            .await
            .map_err(|_| Status::unavailable("test completed"))?;
        let ack_delay = self.ack_delay;
        tokio::spawn(async move {
            let mut next = Some(hello);
            loop {
                let event = if let Some(event) = next.take() {
                    event
                } else {
                    tokio::select! {
                        result = incoming.message()=>match result {Ok(Some(event))=>event,_=>break},
                        command = input.recv()=>{match command {Some(command)=>if output.send(Ok(command)).await.is_err(){break},None=>break} continue;},
                        _=output.closed()=>break,
                    }
                };
                let command = if event.kind == "accept" {
                    Some(pb::Command {
                        kind: "start".into(),
                        attempt_id: event.attempt_id.clone(),
                        lease_token: event.lease_token.clone(),
                        request_id: event.command_id.clone(),
                        lease_seconds: 90,
                        ..Default::default()
                    })
                } else if event.sequence > 0 {
                    Some(pb::Command {
                        kind: "event_ack".into(),
                        attempt_id: event.attempt_id.clone(),
                        ack_sequence: event.sequence,
                        ..Default::default()
                    })
                } else {
                    None
                };
                let payload: serde_json::Value =
                    serde_json::from_str(&event.payload_json).unwrap_or_default();
                if matches!(event.kind.as_str(), "hello" | "heartbeat") {
                    if !payload["ota"].is_null()
                        && output
                            .send(Ok(pb::Command {
                                kind: "emissary_health".into(),
                                request_id: event.command_id.clone(),
                                ..Default::default()
                            }))
                            .await
                            .is_err()
                    {
                        break;
                    }
                    if let Some(active) = payload["active_attempts"].as_array() {
                        for attempt in active {
                            if output
                                .send(Ok(pb::Command {
                                    kind: "renew".into(),
                                    attempt_id: attempt["attempt_id"].as_str().unwrap().into(),
                                    lease_token: attempt["lease_token"].as_str().unwrap().into(),
                                    request_id: event.command_id.clone(),
                                    lease_seconds: 90,
                                    ..Default::default()
                                }))
                                .await
                                .is_err()
                            {
                                return;
                            }
                        }
                    }
                }
                if let Some(command) = command {
                    tokio::time::sleep(ack_delay).await;
                    if output.send(Ok(command)).await.is_err() {
                        break;
                    }
                }
                if events.send(event).await.is_err() {
                    break;
                }
            }
        });
        Ok(Response::new(ReceiverStream::new(response)))
    }
    async fn upload_logs(
        &self,
        request: Request<Streaming<pb::LogChunk>>,
    ) -> Result<Response<pb::LogAck>, Status> {
        self.metrics.log_batches.fetch_add(1, Ordering::SeqCst);
        if self.metrics.fail_next_log.swap(false, Ordering::SeqCst) {
            return Err(Status::unavailable("injected log transport failure"));
        }
        let mut stream = request.into_inner();
        let mut sequence = 0;
        while let Some(chunk) = stream.message().await? {
            self.logs
                .lock()
                .expect("logs mutex poisoned")
                .entry(chunk.attempt_id)
                .or_default()
                .extend(chunk.data);
            sequence = chunk.sequence;
        }
        Ok(Response::new(pb::LogAck {
            through_sequence: sequence,
        }))
    }
    async fn prepare_artifact(
        &self,
        _: Request<pb::ArtifactRequest>,
    ) -> Result<Response<pb::UploadTicket>, Status> {
        Err(Status::unimplemented("no artifacts in lifecycle fixture"))
    }
    async fn complete_artifact(
        &self,
        _: Request<pb::CompleteArtifactRequest>,
    ) -> Result<Response<pb::ArtifactRecord>, Status> {
        Err(Status::unimplemented("no artifacts in lifecycle fixture"))
    }
}
pub struct Fixture {
    pub cfg: Config,
    pub connections: mpsc::Receiver<Connection>,
    pub terminals: mpsc::Receiver<TerminalConnection>,
    pub metrics: Arc<TransportMetrics>,
    tls: TlsMaterial,
    hello_hook: Arc<Mutex<Option<HelloHook>>>,
    #[cfg_attr(
        windows,
        allow(
            dead_code,
            reason = "Windows runtime 的源码用例仅在 Unix 编译，native_service 跨平台使用此夹具"
        )
    )]
    materials: Arc<Mutex<HashMap<String, String>>>,
    trial_material: Arc<Mutex<Option<TrialMaterial>>>,
    acp_model: Arc<Mutex<Option<AcpModelHooks>>>,
    #[cfg(unix)]
    logs: Arc<Mutex<HashMap<String, Vec<u8>>>>,
    cancel: CancellationToken,
    server: tokio::task::JoinHandle<()>,
}
impl Fixture {
    pub async fn start(
        directory: &Path,
        versions: &[&'static rustls::SupportedProtocolVersion],
    ) -> Self {
        Self::with_ack_delay(directory, versions, Duration::ZERO).await
    }
    pub async fn with_ack_delay(
        directory: &Path,
        versions: &[&'static rustls::SupportedProtocolVersion],
        ack_delay: Duration,
    ) -> Self {
        let tls = TlsMaterial::generate().unwrap();
        let mut cfg = Config {
            emissary_id: uuid::Uuid::new_v4().to_string(),
            root: directory.join("managed"),
            allow_http_uploads: true,
            ..Default::default()
        };
        tls.write_config(directory, &mut cfg).unwrap();
        let control_tls = tls.control_config(versions).unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = listener.local_addr().unwrap().to_string();
        let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(control_tls));
        let metrics = Arc::new(TransportMetrics::default());
        let accepted = metrics.clone();
        let incoming = futures::stream::unfold(
            (listener, acceptor, accepted),
            |(listener, acceptor, accepted)| async move {
                loop {
                    let (socket, _) = listener.accept().await.unwrap();
                    accepted.tcp_accepted.fetch_add(1, Ordering::SeqCst);
                    match acceptor.accept(socket).await {
                        Ok(tls) => {
                            accepted.accepted.fetch_add(1, Ordering::SeqCst);
                            return Some((
                                Ok::<_, std::io::Error>(tls),
                                (listener, acceptor, accepted),
                            ));
                        }
                        Err(error) => {
                            accepted.tls_rejected.fetch_add(1, Ordering::SeqCst);
                            *accepted
                                .last_tls_error
                                .lock()
                                .expect("TLS diagnostics mutex poisoned") = Some(error.to_string());
                        }
                    }
                }
            },
        );
        let (connected, connections) = mpsc::channel(8);
        let (terminals, terminal_connections) = mpsc::channel(8);
        let logs = Arc::new(Mutex::new(HashMap::new()));
        let materials = Arc::new(Mutex::new(HashMap::new()));
        let trial_material = Arc::new(Mutex::new(None));
        let hello_hook = Arc::new(Mutex::new(None));
        let acp_model = Arc::new(Mutex::new(None));
        let peer = Peer {
            connected,
            terminals,
            logs: logs.clone(),
            ack_delay,
            metrics: metrics.clone(),
            materials: materials.clone(),
            trial_material: trial_material.clone(),
            hello_hook: hello_hook.clone(),
            acp_model: acp_model.clone(),
        };
        let cancel = CancellationToken::new();
        let shutdown = cancel.clone();
        let server = tokio::spawn(async move {
            tonic::transport::Server::builder()
                .add_service(pb::control_server::ControlServer::new(peer.clone()))
                .add_service(pb::terminal_server::TerminalServer::new(peer))
                .serve_with_incoming_shutdown(incoming, shutdown.cancelled())
                .await
                .unwrap();
        });
        cfg.endpoint = endpoint;
        Self {
            cfg,
            connections,
            terminals: terminal_connections,
            metrics,
            tls,
            hello_hook,
            materials,
            trial_material,
            acp_model,
            #[cfg(unix)]
            logs,
            cancel,
            server,
        }
    }
    pub fn tls(&self) -> TlsMaterial {
        self.tls.clone()
    }
    pub fn set_hello_hook(&self, hook: HelloHook) {
        *self.hello_hook.lock().expect("hello hook mutex poisoned") = Some(hook);
    }
    pub fn set_acp_model(&self, profile: AcpModelProfile, stream: AcpModelStream) {
        *self.acp_model.lock().expect("model hook mutex poisoned") =
            Some(AcpModelHooks { profile, stream });
    }
    pub fn authorize_trial_material(
        &self,
        task: &pb::acp::StartTask,
        material: &artifactory_source_checkout::PrepareResponse,
    ) {
        *self
            .trial_material
            .lock()
            .expect("trial material mutex poisoned") = Some(TrialMaterial {
            request: pb::TrialMaterialRequest {
                grant_json: serde_json::to_string(&task.grant).unwrap(),
                source_digest: task.source_digest.clone(),
                input_digest: task.input_digest.clone(),
            },
            reply: pb::SourceMaterialReply {
                material_json: serde_json::to_string(material).unwrap(),
                artifact_url: String::new(),
            },
        });
    }
    #[cfg_attr(
        windows,
        allow(
            dead_code,
            reason = "Windows runtime 的源码用例仅在 Unix 编译，native_service 跨平台使用此夹具"
        )
    )]
    pub async fn source_manifest(&self, repository: &Path, commit: &str) -> String {
        let material = source_material(repository, commit, self.cancel.clone()).await;
        let manifest = material.manifest.as_ref().unwrap();
        self.materials
            .lock()
            .expect("source materials mutex poisoned")
            .insert(
                manifest.digest.clone(),
                serde_json::to_string(&material).unwrap(),
            );
        serde_json::to_string(manifest).unwrap()
    }
    pub async fn connection(&mut self) -> Connection {
        self.connection_after(Duration::from_secs(30)).await
    }
    pub async fn connection_after(&mut self, timeout: Duration) -> Connection {
        match tokio::time::timeout(timeout, self.connections.recv()).await {
            Ok(connection) => connection.expect("mTLS fixture connection channel closed"),
            Err(_) => {
                self.connection_diagnostics();
                panic!("runtime did not establish an mTLS control connection within {timeout:?}");
            }
        }
    }
    fn connection_diagnostics(&self) {
        eprintln!(
            "mTLS fixture transport: tcp_accepted={} tls_accepted={} tls_rejected={} last_tls_error={:?} server_finished={}",
            self.metrics.tcp_accepted.load(Ordering::SeqCst),
            self.metrics.accepted.load(Ordering::SeqCst),
            self.metrics.tls_rejected.load(Ordering::SeqCst),
            self.metrics
                .last_tls_error
                .lock()
                .expect("TLS diagnostics mutex poisoned"),
            self.server.is_finished(),
        );
        let mut system = sysinfo::System::new();
        system.refresh_processes_specifics(
            sysinfo::ProcessesToUpdate::All,
            true,
            sysinfo::ProcessRefreshKind::nothing().without_tasks(),
        );
        let root = sysinfo::Pid::from_u32(std::process::id());
        let mut descendants = HashSet::from([root]);
        loop {
            let children = system
                .processes()
                .iter()
                .filter(|(pid, process)| {
                    !descendants.contains(*pid)
                        && process
                            .parent()
                            .is_some_and(|parent| descendants.contains(&parent))
                })
                .map(|(pid, _)| *pid)
                .collect::<Vec<_>>();
            if children.is_empty() {
                break;
            }
            descendants.extend(children);
        }
        let mut processes = system
            .processes()
            .iter()
            .filter(|(pid, _)| descendants.contains(*pid))
            .collect::<Vec<_>>();
        processes.sort_unstable_by_key(|(pid, _)| pid.as_u32());
        for (pid, process) in processes {
            eprintln!(
                "mTLS fixture startup process: {}",
                serde_json::json!({
                    "pid": pid.as_u32(),
                    "parent_pid": process.parent().map(|parent| parent.as_u32()),
                    "name": process.name().to_string_lossy(),
                    "status": process.status().to_string(),
                    "run_seconds": process.run_time(),
                }),
            );
        }
    }
    #[cfg(unix)]
    pub fn logs(&self, id: &str) -> Vec<u8> {
        self.logs
            .lock()
            .expect("logs mutex poisoned")
            .get(id)
            .cloned()
            .unwrap_or_default()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        eprintln!(
            "mTLS fixture: connections={} log_batches={} tcp_accepted={} tls_rejected={}",
            self.metrics.accepted.load(Ordering::SeqCst),
            self.metrics.log_batches.load(Ordering::SeqCst),
            self.metrics.tcp_accepted.load(Ordering::SeqCst),
            self.metrics.tls_rejected.load(Ordering::SeqCst),
        );
        self.cancel.cancel();
        self.server.abort();
    }
}

#[cfg_attr(
    windows,
    allow(
        dead_code,
        reason = "Windows runtime 的源码用例仅在 Unix 编译，native_service 跨平台使用此夹具"
    )
)]
pub async fn source_material(
    repository: &Path,
    commit: &str,
    cancel: CancellationToken,
) -> artifactory_source_checkout::PrepareResponse {
    use artifactory_source_checkout::{PrepareResponse, SourceManifest, SourceRepository};
    let app = axum::Router::new()
        .fallback(axum::routing::any(source_backend))
        .with_state(repository.to_owned());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app)
            .with_graceful_shutdown(cancel.cancelled_owned())
            .await
            .unwrap();
    });
    let repository_url = format!("http://{address}/git");
    let manifest = SourceManifest::new(
        uuid::Uuid::new_v4(),
        vec![SourceRepository {
            path: String::new(),
            upstream_url: repository_url.clone(),
            commit_sha: commit.to_owned(),
            tags: Default::default(),
            lfs_objects: Vec::new(),
        }],
    )
    .unwrap();
    PrepareResponse {
        source_id: manifest.id,
        repository_url,
        reference: commit.to_owned(),
        pinned_ref_oid: Some(commit.to_owned()),
        frozen_tags: Default::default(),
        manifest: Some(manifest),
        credentials: Vec::new(),
        completed_result: None,
    }
}

async fn source_backend(
    axum::extract::State(repository): axum::extract::State<std::path::PathBuf>,
    method: axum::http::Method,
    uri: axum::http::Uri,
    headers: axum::http::HeaderMap,
    body: axum::body::Bytes,
) -> (axum::http::StatusCode, axum::http::HeaderMap, Vec<u8>) {
    use std::io::Write;
    let output = tokio::task::spawn_blocking(move || {
        let mut child = std::process::Command::new("git")
            .args(["-c", "safe.directory=*", "http-backend"])
            .env("GIT_PROJECT_ROOT", repository.parent().unwrap())
            .env("GIT_HTTP_EXPORT_ALL", "1")
            .env(
                "PATH_INFO",
                format!(
                    "/{}/{}",
                    repository.file_name().unwrap().to_string_lossy(),
                    uri.path().trim_start_matches("/git/")
                ),
            )
            .env("REQUEST_METHOD", method.as_str())
            .env("QUERY_STRING", uri.query().unwrap_or(""))
            .env(
                "CONTENT_TYPE",
                headers
                    .get("content-type")
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or(""),
            )
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        child.stdin.take().unwrap().write_all(&body).unwrap();
        child.wait_with_output().unwrap()
    })
    .await
    .unwrap();
    assert!(output.status.success());
    let split = output
        .stdout
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .unwrap();
    let mut headers = axum::http::HeaderMap::new();
    let mut status = axum::http::StatusCode::OK;
    for line in String::from_utf8_lossy(&output.stdout[..split]).lines() {
        if let Some((name, value)) = line.split_once(':') {
            if name.eq_ignore_ascii_case("content-type") {
                headers.insert("content-type", value.trim().parse().unwrap());
            }
            if name.eq_ignore_ascii_case("status") {
                status = axum::http::StatusCode::from_u16(
                    value.split_whitespace().next().unwrap().parse().unwrap(),
                )
                .unwrap();
            }
        }
    }
    (status, headers, output.stdout[split + 4..].to_vec())
}
