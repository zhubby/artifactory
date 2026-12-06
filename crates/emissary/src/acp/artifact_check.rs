//! [INPUT]: 依赖工单授权的制品下载票据、字节数、SHA-256 与本机配方。
//! [OUTPUT]: 验证制品字节，运行隔离配方并返回退出码。
//! [POS]: 节点核验的下载、临时文件与进程回收边界。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{AcpFailure, SourceTrialRecipe};
use crate::{config::Config, source};
use artifactory_emissary_protocol::ota::valid_digest;
use futures::StreamExt;
use reqwest::{Client, StatusCode, header, redirect::Policy};
use sha2::{Digest, Sha256};
use std::{path::Path, time::Duration};
use tokio::{fs::OpenOptions, io::AsyncWriteExt};
use tokio_util::sync::CancellationToken;
use url::Url;

const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(45);
const MAX_ARTIFACT_SIZE: u64 = 20 << 30;

/// 核验当前工单指定的制品，再用管理员登记的配方检查其行为。
pub async fn run_artifact_check(
    cfg: &Config,
    recipe: &SourceTrialRecipe,
    url: &str,
    size: u64,
    sha256: &str,
    cancel: &CancellationToken,
) -> Result<Option<i32>, AcpFailure> {
    let url = gateway_url(url)?;
    if recipe.artifact_smoke.is_none()
        || !(1..=MAX_ARTIFACT_SIZE).contains(&size)
        || !valid_digest(sha256)
    {
        return Err(AcpFailure::InvalidResult);
    }
    if cancel.is_cancelled() {
        return Err(AcpFailure::Canceled);
    }
    let client = Client::builder()
        .redirect(Policy::none())
        .timeout(DOWNLOAD_TIMEOUT)
        .build()
        .map_err(|_| AcpFailure::Isolation)?;
    run_check(cfg, recipe, &client, url, size, sha256, cancel).await
}

fn gateway_url(url: &str) -> Result<Url, AcpFailure> {
    let url = source::validate_url(url, false).map_err(|_| AcpFailure::InvalidResult)?;
    let mut query = url.query_pairs();
    if !url.path().ends_with("/artifacts/object")
        || url.fragment().is_some()
        || !query
            .next()
            .is_some_and(|(key, value)| key == "ticket" && !value.is_empty())
        || query.next().is_some()
    {
        return Err(AcpFailure::InvalidResult);
    }
    Ok(url)
}

async fn run_check(
    cfg: &Config,
    recipe: &SourceTrialRecipe,
    client: &Client,
    url: Url,
    size: u64,
    sha256: &str,
    cancel: &CancellationToken,
) -> Result<Option<i32>, AcpFailure> {
    let root = cfg.root.join("acp-sessions");
    crate::config::private_dir(&root).map_err(|_| AcpFailure::Isolation)?;
    let root = root.canonicalize().map_err(|_| AcpFailure::Isolation)?;
    let mut base = tempfile::Builder::new()
        .prefix("artifact-check-")
        .tempdir_in(&root)
        .map_err(|_| AcpFailure::Isolation)?;
    base.disable_cleanup(true);
    let workspace = base.path().join("artifact");
    let artifact = workspace.join("candidate");
    let outcome = async {
        crate::config::private_dir(&workspace).map_err(|_| AcpFailure::Isolation)?;
        download(client, url, &artifact, size, sha256, cancel).await?;
        let status = recipe
            .run(base.path(), &workspace, Some(&artifact), cancel)
            .await?;
        Ok(status.code())
    }
    .await;
    if matches!(outcome, Err(AcpFailure::Cleanup)) {
        return outcome;
    }
    crate::cleanup::remove_dir_all(base.path()).map_err(|_| AcpFailure::Cleanup)?;
    outcome
}

async fn download(
    client: &Client,
    url: Url,
    destination: &Path,
    size: u64,
    sha256: &str,
    cancel: &CancellationToken,
) -> Result<(), AcpFailure> {
    let response = tokio::select! {
        biased;
        _ = cancel.cancelled() => return Err(AcpFailure::Canceled),
        result = client.get(url).header(header::ACCEPT_ENCODING, "identity").send() => {
            result.map_err(download_error)?
        },
    };
    if response.status() != StatusCode::OK
        || response
            .content_length()
            .is_some_and(|length| length != size)
        || response
            .headers()
            .get(header::CONTENT_ENCODING)
            .is_some_and(|encoding| encoding != "identity")
    {
        return Err(AcpFailure::InvalidResult);
    }
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    options.mode(0o600);
    let mut file = options
        .open(destination)
        .await
        .map_err(|_| AcpFailure::Isolation)?;
    let mut body = response.bytes_stream();
    let mut received = 0;
    let mut hash = Sha256::new();
    loop {
        let chunk = tokio::select! {
            biased;
            _ = cancel.cancelled() => return Err(AcpFailure::Canceled),
            chunk = body.next() => chunk,
        };
        let Some(chunk) = chunk else { break };
        let chunk = chunk.map_err(download_error)?;
        received += chunk.len() as u64;
        if received > size {
            return Err(AcpFailure::InvalidResult);
        }
        hash.update(&chunk);
        file.write_all(&chunk)
            .await
            .map_err(|_| AcpFailure::Isolation)?;
    }
    if received != size || hex::encode(hash.finalize()) != sha256 {
        return Err(AcpFailure::InvalidResult);
    }
    file.flush().await.map_err(|_| AcpFailure::Isolation)?;
    Ok(())
}

fn download_error(error: reqwest::Error) -> AcpFailure {
    if error.is_timeout() {
        AcpFailure::TimedOut
    } else {
        AcpFailure::InvalidResult
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::acp::IsolationLauncher;
    use std::sync::Arc;
    use tokio::{io::AsyncReadExt, net::TcpListener, task::JoinHandle};

    async fn gateway() -> (Client, Url, JoinHandle<()>) {
        let cert = rcgen::generate_simple_self_signed(vec!["127.0.0.1".into()]).unwrap();
        let server = rustls::ServerConfig::builder_with_provider(Arc::new(
            rustls::crypto::ring::default_provider(),
        ))
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(
            vec![cert.cert.der().clone()],
            rustls::pki_types::PrivatePkcs8KeyDer::from(cert.signing_key.serialize_der()).into(),
        )
        .unwrap();
        let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(server));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = gateway_url(&format!(
            "https://{}/artifacts/object?ticket=fixture",
            listener.local_addr().unwrap()
        ))
        .unwrap();
        let task = tokio::spawn(async move {
            loop {
                let (connection, _) = listener.accept().await.unwrap();
                let mut connection = acceptor.accept(connection).await.unwrap();
                let mut request = Vec::new();
                while !request.ends_with(b"\r\n\r\n") {
                    request.push(connection.read_u8().await.unwrap());
                }
                let response = if request.starts_with(b"GET /artifacts/object?ticket=fixture ") {
                    "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n3\r\ncan\r\n6\r\ndidate\r\n0\r\n\r\n"
                } else {
                    "HTTP/1.1 302 Found\r\nLocation: /artifacts/object?ticket=fixture\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                };
                let _ = connection.write_all(response.as_bytes()).await;
                let _ = connection.shutdown().await;
            }
        });
        let client = Client::builder()
            .add_root_certificate(reqwest::Certificate::from_der(cert.cert.der().as_ref()).unwrap())
            .redirect(Policy::none())
            .timeout(Duration::from_secs(2))
            .no_proxy()
            .build()
            .unwrap();
        (client, url, task)
    }

    #[tokio::test]
    async fn downloaded_candidate_runs_after_digest_validation_and_is_cleaned_up() {
        let (client, url, task) = gateway().await;
        let root = tempfile::tempdir().unwrap();
        let cfg = Config {
            root: root.path().into(),
            ..Default::default()
        };
        let recipe = SourceTrialRecipe {
            executable: "/bin/sh".into(),
            args: vec![
                "-c".into(),
                r#"test "$(/bin/cat "$ARTIFACTORY_CANDIDATE_ARTIFACT")" = candidate && exit 19; exit 5"#.into(),
            ],
            isolation: IsolationLauncher {
                executable: "/bin/sh".into(),
                args: vec!["-c".into(), r#"shift 5; exec "$@""#.into(), "fixture".into()],
            },
            timeout_seconds: 2,
            revision_step: false,
            artifact_smoke: Some(artifactory_emissary_protocol::source_trial::ArtifactRecipeScope {
                project_id: uuid::Uuid::new_v4(),
                path: "candidate".into(),
            }),
        };
        let cancel = CancellationToken::new();
        let hash = hex::encode(Sha256::digest(b"candidate"));
        assert_eq!(
            run_check(&cfg, &recipe, &client, url.clone(), 9, &hash, &cancel).await,
            Ok(Some(19))
        );
        assert_eq!(
            run_check(&cfg, &recipe, &client, url.clone(), 8, &hash, &cancel).await,
            Err(AcpFailure::InvalidResult)
        );
        assert_eq!(
            run_check(
                &cfg,
                &recipe,
                &client,
                url.clone(),
                9,
                &"0".repeat(64),
                &cancel
            )
            .await,
            Err(AcpFailure::InvalidResult)
        );
        let mut redirect = url.clone();
        redirect.set_query(Some("ticket=redirect"));
        assert_eq!(
            run_check(&cfg, &recipe, &client, redirect, 9, &hash, &cancel).await,
            Err(AcpFailure::InvalidResult)
        );
        cancel.cancel();
        assert_eq!(
            run_check(&cfg, &recipe, &client, url, 9, &hash, &cancel).await,
            Err(AcpFailure::Canceled)
        );
        assert_eq!(
            std::fs::read_dir(root.path().join("acp-sessions"))
                .unwrap()
                .count(),
            0
        );
        task.abort();
    }

    #[test]
    fn candidate_url_requires_an_https_gateway_ticket() {
        for url in [
            "http://example.test/artifacts/object?ticket=fixture",
            "https://example.test/unrelated?ticket=fixture",
            "https://example.test/artifacts/object?ticket=fixture&ticket=second",
            "https://example.test/artifacts/object?ticket=fixture#fragment",
            "https://name@example.test/artifacts/object?ticket=fixture",
        ] {
            assert_eq!(gateway_url(url), Err(AcpFailure::InvalidResult));
        }
    }
}
