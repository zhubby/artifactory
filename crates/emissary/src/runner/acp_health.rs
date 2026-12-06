//! [INPUT]: 依赖固定配置、本机 ACP 探测和节点会话。
//! [OUTPUT]: 提供适配器目录、实测预检名单和单槽位状态。
//! [POS]: Runner 的 ACP 发布边界，未通过探测时关闭调度准入。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::{
    acp::{self, AcpFailure, LocalAdapter},
    config::Config,
};
use artifactory_emissary_protocol::{
    acp::{CAPABILITY, PREFLIGHT_CAPABILITY},
    acp_capabilities::{
        AcpHealth, AdapterCatalog, AdapterHealth, AdapterInfo, AdapterState, METADATA_KEY,
        PREFLIGHT_ADAPTERS_KEY,
    },
    nodes::MetadataSnapshot,
};
use std::time::{Duration, Instant};
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

const READY_INTERVAL: Duration = Duration::from_secs(300);
const RETRY_INTERVAL: Duration = Duration::from_secs(60);
const READY_MAX_AGE: Duration = Duration::from_secs(360);

struct Adapter {
    config: LocalAdapter,
    info: AdapterInfo,
    preflight: bool,
    state: AdapterState,
    refresh_at: Instant,
}

#[derive(Default)]
pub(super) struct Health {
    adapters: Vec<Adapter>,
    probe: Option<(usize, JoinHandle<Result<acp::AdapterInfo, AcpFailure>>)>,
    busy: bool,
    cleanup_pending: bool,
}

impl Health {
    pub(super) async fn startup(cfg: &Config, cancel: &CancellationToken) -> anyhow::Result<Self> {
        if !matches!(acp::startup_clear(&cfg.root), Ok(true)) {
            eprintln!("ACP startup blocked by pending cleanup");
            return Ok(Self {
                cleanup_pending: true,
                ..Self::default()
            });
        }
        let results =
            futures::future::join_all(cfg.acp.adapters.values().map(|config| async move {
                (
                    config,
                    acp::inspect(&cfg.root, config, cancel.child_token()).await,
                )
            }))
            .await;
        let mut health = Self {
            cleanup_pending: results
                .iter()
                .any(|(_, result)| matches!(result, Err(AcpFailure::Cleanup))),
            ..Self::default()
        };
        for (config, result) in results {
            match result {
                Ok(info) => {
                    let preflight = if config.preflight_mcp
                        && !health.cleanup_pending
                        && !cancel.is_cancelled()
                    {
                        match acp::probe_preflight(cfg, config, cancel.child_token()).await {
                            Ok(verified) => verified == info,
                            Err(AcpFailure::Cleanup) => {
                                health.cleanup_pending = true;
                                false
                            }
                            Err(error) => {
                                eprintln!(
                                    "ACP adapter {} preflight unavailable: {}",
                                    config.id,
                                    error.reason()
                                );
                                false
                            }
                        }
                    } else {
                        false
                    };
                    health.adapters.push(Adapter {
                        config: config.clone(),
                        info: AdapterInfo {
                            id: info.id,
                            adapter_version: info.adapter_version,
                            protocol_version: info.protocol_version,
                            model_origins: config.model_origins(),
                        },
                        preflight,
                        state: AdapterState::Checking,
                        refresh_at: Instant::now(),
                    });
                }
                Err(error) if config.bundled_pi.is_some() && !cancel.is_cancelled() => {
                    return Err(anyhow::Error::new(error).context("start bundled Pi ACP"));
                }
                Err(AcpFailure::Cleanup) => health.cleanup_pending = true,
                Err(error) => {
                    eprintln!("ACP adapter {} unavailable: {}", config.id, error.reason())
                }
            }
        }
        Ok(health)
    }

    pub(super) fn add_metadata(&self, snapshot: &mut MetadataSnapshot) -> anyhow::Result<()> {
        if !self.adapters.is_empty() {
            let catalog = AdapterCatalog {
                adapters: self
                    .adapters
                    .iter()
                    .map(|adapter| adapter.info.clone())
                    .collect(),
            };
            snapshot
                .metadata
                .insert(METADATA_KEY.into(), serde_json::to_value(catalog)?);
            snapshot.capabilities.push(CAPABILITY.into());
            let preflight: Vec<_> = self
                .adapters
                .iter()
                .filter(|adapter| adapter.preflight)
                .map(|adapter| &adapter.info.id)
                .collect();
            if !preflight.is_empty() {
                snapshot.metadata.insert(
                    PREFLIGHT_ADAPTERS_KEY.into(),
                    serde_json::to_value(preflight)?,
                );
                snapshot.capabilities.push(PREFLIGHT_CAPABILITY.into());
            }
        }
        Ok(())
    }

    pub(super) fn health(&self, now: Instant, draining: bool) -> Option<AcpHealth> {
        if self.adapters.is_empty() {
            return None;
        }
        let adapters = self
            .adapters
            .iter()
            .map(|adapter| {
                let state = if self.cleanup_pending || draining {
                    AdapterState::Unavailable
                } else if self.busy || self.probe.is_some() {
                    AdapterState::Busy
                } else if adapter.state == AdapterState::Ready
                    && now >= adapter.refresh_at + (READY_MAX_AGE - READY_INTERVAL)
                {
                    AdapterState::Unavailable
                } else {
                    adapter.state
                };
                AdapterHealth {
                    id: adapter.info.id.clone(),
                    state,
                    free_slots: u8::from(state == AdapterState::Ready),
                }
            })
            .collect();
        Some(AcpHealth { adapters })
    }

    pub(super) fn is_busy(&self) -> bool {
        self.busy || self.probe.is_some() || self.cleanup_pending
    }

    pub(super) fn can_start_task(&self, id: &str, now: Instant, preflight: bool) -> bool {
        if preflight
            && !self
                .adapters
                .iter()
                .any(|adapter| adapter.info.id == id && adapter.preflight)
        {
            return false;
        }
        self.health(now, false).is_some_and(|health| {
            health.adapters.iter().any(|adapter| {
                adapter.id == id && adapter.state == AdapterState::Ready && adapter.free_slots > 0
            })
        })
    }

    pub(super) fn set_busy(&mut self, busy: bool) {
        self.busy = busy;
    }

    pub(super) fn block_cleanup(&mut self) {
        self.cleanup_pending = true;
    }

    pub(super) async fn tick(
        &mut self,
        cfg: &Config,
        startup: Uuid,
        now: Instant,
        session: Option<Uuid>,
        cancel: &CancellationToken,
    ) {
        if self
            .probe
            .as_ref()
            .is_some_and(|(_, job)| job.is_finished())
        {
            self.finish_probe(now).await;
        }
        let Some(session) = session else {
            return;
        };
        if cancel.is_cancelled() || self.busy || self.cleanup_pending || self.probe.is_some() {
            return;
        }
        if let Some((index, adapter)) = self
            .adapters
            .iter()
            .enumerate()
            .filter(|(_, adapter)| now >= adapter.refresh_at)
            .min_by_key(|(_, adapter)| adapter.refresh_at)
        {
            let mut config = adapter.config.clone();
            if config.bundled_pi.is_some() {
                config.model_scope = Some(acp::pi_model::Scope {
                    cfg: cfg.clone(),
                    startup,
                    session,
                    grant: None,
                });
            }
            let cancel = cancel.child_token();
            let root = cfg.root.clone();
            let job =
                tokio::spawn(async move { acp::probe_with_cancel(&root, &config, cancel).await });
            self.probe = Some((index, job));
        }
    }

    pub(super) async fn finish_probe(&mut self, now: Instant) {
        let Some((index, job)) = self.probe.take() else {
            return;
        };
        let adapter = &mut self.adapters[index];
        match job.await {
            Ok(Ok(info))
                if info.id == adapter.info.id
                    && info.adapter_version == adapter.info.adapter_version
                    && info.protocol_version == adapter.info.protocol_version =>
            {
                adapter.state = AdapterState::Ready;
                adapter.refresh_at = now + READY_INTERVAL;
            }
            Ok(result) => {
                self.cleanup_pending = matches!(result, Err(AcpFailure::Cleanup));
                adapter.state = if matches!(result, Err(AcpFailure::Authentication)) {
                    AdapterState::AuthenticationRequired
                } else {
                    AdapterState::Unavailable
                };
                adapter.refresh_at = now + RETRY_INTERVAL;
            }
            Err(_) => {
                self.cleanup_pending = true;
            }
        }
    }
}

#[cfg(test)]
pub(super) fn ready_fixture() -> Health {
    let adapters = (0..artifactory_emissary_protocol::acp::MAX_ADAPTERS)
        .map(|index| {
            let id = format!("adapter-{index}-{}", "a".repeat(22));
            Adapter {
                config: LocalAdapter {
                    id: id.clone(),
                    executable: Default::default(),
                    args: Default::default(),
                    env: Default::default(),
                    model_endpoints: vec!["https://model.example/v1".parse().unwrap()],
                    preflight_mcp: false,
                    bundled_pi: None,
                    model_scope: None,
                    isolation: crate::acp::IsolationLauncher {
                        executable: Default::default(),
                        args: Default::default(),
                    },
                },
                preflight: false,
                info: AdapterInfo {
                    id,
                    adapter_version: "1".repeat(64),
                    protocol_version: 1,
                    model_origins: vec!["https://model.example".into()],
                },
                state: AdapterState::Ready,
                refresh_at: Instant::now() + READY_INTERVAL,
            }
        })
        .collect();
    Health {
        adapters,
        ..Health::default()
    }
}
