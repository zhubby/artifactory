//! [INPUT]: 依赖私有 S3、主密钥和网关公共入口。
//! [OUTPUT]: 按对象大小限制核验和推广时长，提供私有签名和绑定交付文件名的网关票据。
//! [POS]: 所有客户端对象流量通过网关，内部校验直连 S3。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::settings::Settings;
use anyhow::{Context, Result, ensure};
use futures::StreamExt;
use rusty_s3::{Bucket, Credentials, S3Action, UrlStyle};
use sha2::{Digest, Sha256};
use std::time::Duration;

pub struct Storage {
    bucket: Bucket,
    public_url: String,
    ticket_key: [u8; 32],
    credentials: Credentials,
    client: reqwest::Client,
    temporary_dir: std::path::PathBuf,
    verifications: tokio::sync::Semaphore,
}

#[derive(serde::Serialize)]
pub struct ResolvedArtifact {
    pub url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub filename: Option<String>,
}

fn valid_delivery_filename(filename: &str) -> bool {
    !filename.is_empty()
        && filename.len() <= 255
        && filename.as_bytes()[0].is_ascii_alphanumeric()
        && filename
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-_.".contains(&byte))
}

impl Storage {
    pub async fn delete_prefix(&self, prefix: &str) -> Result<()> {
        let mut continuation = None;
        loop {
            let mut action = self.bucket.list_objects_v2(Some(&self.credentials));
            action.with_prefix(prefix);
            if let Some(token) = &continuation {
                action.with_continuation_token(token);
            }
            let body = self
                .client
                .get(action.sign(Duration::from_secs(60)))
                .send()
                .await
                .map_err(reqwest::Error::without_url)?
                .error_for_status()
                .map_err(reqwest::Error::without_url)?
                .text()
                .await?;
            let page = rusty_s3::actions::ListObjectsV2::parse_response(&body)?;
            for object in page.contents {
                ensure!(
                    object.key.starts_with(prefix),
                    "object listing escaped prefix"
                );
                self.delete(&object.key).await?;
            }
            continuation = page.next_continuation_token;
            if continuation.is_none() {
                break;
            }
        }
        Ok(())
    }
    pub async fn delete(&self, key: &str) -> Result<()> {
        self.client
            .delete(
                self.bucket
                    .delete_object(Some(&self.credentials), key)
                    .sign(Duration::from_secs(60)),
            )
            .send()
            .await
            .map_err(reqwest::Error::without_url)?
            .error_for_status()
            .map_err(reqwest::Error::without_url)?;
        Ok(())
    }
    pub fn new(settings: &Settings) -> Result<Self> {
        Ok(Self {
            verifications: tokio::sync::Semaphore::new(settings.control.artifact_verifications),
            bucket: Bucket::new(
                settings.s3_endpoint.parse()?,
                UrlStyle::Path,
                settings.s3_bucket.clone(),
                settings.s3_region.clone(),
            )?,
            public_url: settings.public_url.clone(),
            ticket_key: settings.master_key,
            credentials: Credentials::new(&settings.s3_access_key, &settings.s3_secret_key),
            client: reqwest::Client::builder()
                .timeout(Duration::from_secs(300))
                .build()?,
            temporary_dir: settings.data_dir.clone(),
        })
    }

    pub async fn initialize(&self) -> Result<()> {
        let url = self
            .bucket
            .create_bucket(&self.credentials)
            .sign(Duration::from_secs(60));
        let response = self
            .client
            .put(url)
            .send()
            .await
            .map_err(reqwest::Error::without_url)
            .context("object store connection failed")?;
        ensure!(
            response.status().is_success() || response.status().as_u16() == 409,
            "object store bucket initialization failed: {}",
            response.status()
        );
        Ok(())
    }

    fn ticket(&self, key: &str, method: &str, seconds: i64) -> Result<String> {
        self.named_ticket(key, method, seconds, None)
    }
    fn named_ticket(
        &self,
        key: &str,
        method: &str,
        seconds: i64,
        filename: Option<&str>,
    ) -> Result<String> {
        ensure!(
            filename.is_none_or(|name| method == "GET" && valid_delivery_filename(name)),
            "invalid delivery filename"
        );
        let bytes = serde_json::to_vec(
            &serde_json::json!({"key":key,"method":method,"filename":filename,"expires":chrono::Utc::now().timestamp()+seconds}),
        )?;
        let sealed = crate::crypto::seal_context(&self.ticket_key, &bytes, b"artifact-gateway/v1")?;
        let mut url = url::Url::parse(&format!(
            "{}/artifacts/object",
            self.public_url.trim_end_matches('/')
        ))?;
        url.query_pairs_mut().append_pair("ticket", &sealed);
        Ok(url.to_string())
    }
    pub fn upload_url(&self, key: &str) -> Result<String> {
        self.ticket(key, "PUT", 900)
    }
    pub fn download_url(&self, key: &str) -> Result<String> {
        self.ticket(key, "GET", 60)
    }
    pub fn delivery_download_url(&self, key: &str, filename: &str) -> Result<String> {
        self.named_ticket(key, "GET", 60, Some(filename))
    }
    pub fn emissary_download_url(&self, key: &str) -> Result<String> {
        self.ticket(key, "GET", 900)
    }
    pub(crate) fn trial_download_url(&self, key: &str, deadline_ms: i64) -> Result<String> {
        let seconds = deadline_ms / 1000 - chrono::Utc::now().timestamp();
        ensure!(
            (1..=15).contains(&seconds),
            "artifact trial download lease expired"
        );
        self.ticket(key, "GET", seconds)
    }
    pub fn resolve_ticket(&self, ticket: &str, method: &str) -> Result<String> {
        Ok(self.resolve_object_ticket(ticket, method)?.url)
    }
    pub fn resolve_object_ticket(&self, ticket: &str, method: &str) -> Result<ResolvedArtifact> {
        ensure!(ticket.len() <= 8192, "invalid artifact ticket");
        let bytes = crate::crypto::open_context(&self.ticket_key, ticket, b"artifact-gateway/v1")?;
        let value: serde_json::Value = serde_json::from_slice(&bytes)?;
        let expected = value["method"].as_str().unwrap_or("");
        ensure!(
            method == expected || (method == "HEAD" && expected == "GET"),
            "artifact method not authorized"
        );
        let expires = value["expires"].as_i64().unwrap_or(0);
        let remaining = expires - chrono::Utc::now().timestamp();
        ensure!(remaining > 0 && remaining <= 900, "artifact ticket expired");
        let key = value["key"]
            .as_str()
            .ok_or_else(|| anyhow::anyhow!("invalid artifact key"))?;
        let filename = match value.get("filename") {
            None | Some(serde_json::Value::Null) => None,
            Some(serde_json::Value::String(filename))
                if expected == "GET" && valid_delivery_filename(filename) =>
            {
                Some(filename.clone())
            }
            _ => anyhow::bail!("invalid delivery filename"),
        };
        let duration = Duration::from_secs(remaining as u64);
        let url = match method {
            "PUT" => self
                .bucket
                .put_object(Some(&self.credentials), key)
                .sign(duration),
            "HEAD" => self
                .bucket
                .head_object(Some(&self.credentials), key)
                .sign(duration),
            "GET" => self
                .bucket
                .get_object(Some(&self.credentials), key)
                .sign(duration),
            _ => anyhow::bail!("artifact method not authorized"),
        }
        .to_string();
        Ok(ResolvedArtifact { url, filename })
    }

    pub async fn put(&self, key: &str, body: Vec<u8>) -> Result<()> {
        let url = self
            .bucket
            .put_object(Some(&self.credentials), key)
            .sign(Duration::from_secs(60));
        self.client
            .put(url)
            .body(body)
            .send()
            .await
            .map_err(reqwest::Error::without_url)?
            .error_for_status()
            .map_err(|error| error.without_url())?;
        Ok(())
    }

    pub async fn get_log(&self, key: &str) -> Result<Vec<u8>> {
        let url = self
            .bucket
            .get_object(Some(&self.credentials), key)
            .sign(Duration::from_secs(60));
        let mut stream = self
            .client
            .get(url)
            .send()
            .await
            .map_err(reqwest::Error::without_url)?
            .error_for_status()
            .map_err(|error| error.without_url())?
            .bytes_stream();
        let mut bytes = Vec::new();
        while let Some(chunk) = stream.next().await {
            bytes.extend_from_slice(&chunk?);
            ensure!(bytes.len() <= 65536, "oversized log object");
        }
        Ok(bytes)
    }

    pub async fn verify_and_promote(
        &self,
        key: &str,
        final_key: &str,
        expected_size: i64,
        expected_hash: &str,
    ) -> Result<()> {
        use tokio::io::AsyncSeekExt;
        let _permit = self.verifications.acquire().await?;
        let mut verified = tokio::fs::File::from_std(tempfile::tempfile_in(&self.temporary_dir)?);
        self.verify_bytes(key, expected_size, expected_hash, &mut verified)
            .await?;
        verified.seek(std::io::SeekFrom::Start(0)).await?;
        let url = self
            .bucket
            .put_object(Some(&self.credentials), final_key)
            .sign(Duration::from_secs(300));
        self.client
            .put(url)
            .timeout(verification_timeout(expected_size.try_into()?))
            .header(reqwest::header::CONTENT_LENGTH, expected_size)
            .body(reqwest::Body::wrap_stream(
                tokio_util::io::ReaderStream::new(verified),
            ))
            .send()
            .await
            .map_err(reqwest::Error::without_url)?
            .error_for_status()
            .map_err(|error| error.without_url())?;
        Ok(())
    }

    pub(crate) async fn verify_artifact(
        &self,
        key: &str,
        expected_size: i64,
        expected_hash: &str,
    ) -> Result<()> {
        let _permit = self.verifications.acquire().await?;
        self.verify_bytes(key, expected_size, expected_hash, &mut tokio::io::sink())
            .await
    }

    async fn verify_bytes(
        &self,
        key: &str,
        expected_size: i64,
        expected_hash: &str,
        output: &mut (impl tokio::io::AsyncWrite + Unpin),
    ) -> Result<()> {
        use tokio::io::AsyncWriteExt;
        let expected_size = u64::try_from(expected_size)?;
        let url = self
            .bucket
            .get_object(Some(&self.credentials), key)
            .sign(Duration::from_secs(300));
        let response = self
            .client
            .get(url)
            .timeout(verification_timeout(expected_size))
            .send()
            .await
            .map_err(reqwest::Error::without_url)?
            .error_for_status()
            .map_err(reqwest::Error::without_url)?;
        if let Some(size) = response.content_length() {
            ensure!(size == expected_size, "artifact size does not match");
        }
        let mut size = 0_u64;
        let mut digest = Sha256::new();
        let mut stream = response.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(reqwest::Error::without_url)?;
            size += chunk.len() as u64;
            ensure!(size <= expected_size, "artifact exceeds expected size");
            digest.update(&chunk);
            output.write_all(&chunk).await?;
        }
        ensure!(
            size == expected_size && hex::encode(digest.finalize()) == expected_hash,
            "artifact integrity verification failed"
        );
        Ok(())
    }
}

fn verification_timeout(size: u64) -> Duration {
    // 按每秒 1 MiB 估算，给小文件保留原先的五分钟预算。
    Duration::from_secs((size.div_ceil(1024 * 1024) + 60).clamp(300, 3600))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    #[test]
    fn verification_budget_is_bounded_for_small_and_large_objects() {
        assert_eq!(verification_timeout(0).as_secs(), 300);
        assert_eq!(verification_timeout(1024 * 1024 * 1024).as_secs(), 1084);
        assert_eq!(verification_timeout(u64::MAX).as_secs(), 3600);
    }

    #[tokio::test]
    #[ignore = "streams 256 MiB through local object storage and a temporary file"]
    async fn large_candidate_promotes_the_exact_verified_bytes() {
        use axum::{
            Router,
            body::{Body, Bytes},
            response::Response,
            routing::{get, put},
        };
        const PARTS: usize = 256;
        const PART_SIZE: usize = 1024 * 1024;
        let mut digest = Sha256::new();
        for n in 0..PARTS {
            digest.update(vec![n as u8; PART_SIZE]);
        }
        let hash = hex::encode(digest.finalize());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut storage = fixture(&format!("http://{}", listener.local_addr().unwrap()));
        let temp = tempfile::tempdir().unwrap();
        storage.temporary_dir = temp.path().to_owned();
        let expected = hash.clone();
        let router = Router::new()
            .route(
                "/artifacts/incoming",
                get(|| async {
                    let chunks = (0..PARTS).map(|n| {
                        Ok::<_, std::convert::Infallible>(Bytes::from(vec![n as u8; PART_SIZE]))
                    });
                    Response::new(Body::from_stream(futures::stream::iter(chunks)))
                }),
            )
            .route(
                "/artifacts/final",
                put(move |body: Body| async move {
                    let mut chunks = body.into_data_stream();
                    let mut digest = Sha256::new();
                    let mut bytes = 0;
                    while let Some(chunk) = chunks.next().await {
                        let chunk = chunk.unwrap();
                        bytes += chunk.len();
                        digest.update(chunk);
                    }
                    assert_eq!(bytes, PARTS * PART_SIZE);
                    assert_eq!(hex::encode(digest.finalize()), expected);
                }),
            );
        let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        storage
            .verify_and_promote("incoming", "final", (PARTS * PART_SIZE) as i64, &hash)
            .await
            .unwrap();
        assert_eq!(std::fs::read_dir(temp.path()).unwrap().count(), 0);
        server.abort();
    }

    #[tokio::test]
    async fn promotion_uses_the_artifact_budget_on_both_transfers() {
        use axum::{
            Router,
            routing::{get, put},
        };
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut storage = fixture(&format!("http://{}", listener.local_addr().unwrap()));
        // 缩短默认超时，确认读写都采用制品专用预算。
        storage.client = reqwest::Client::builder()
            .timeout(Duration::from_millis(50))
            .build()
            .unwrap();
        let app = Router::new()
            .route(
                "/artifacts/incoming",
                get(|| async {
                    tokio::time::sleep(Duration::from_millis(100)).await;
                    "verified body"
                }),
            )
            .route(
                "/artifacts/final",
                put(|body: String| async move {
                    assert_eq!(body, "verified body");
                    tokio::time::sleep(Duration::from_millis(100)).await;
                }),
            );
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let hash = hex::encode(Sha256::digest(b"verified body"));
        storage
            .verify_and_promote("incoming", "final", 13, &hash)
            .await
            .unwrap();
        server.abort();
    }

    #[tokio::test]
    async fn candidate_integrity_reads_and_validates_the_object_stream() {
        use axum::{Router, body::Body, response::Response, routing::get};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let router = Router::new().route(
                "/artifacts/candidate",
                get(|| async {
                    Response::new(Body::from_stream(futures::stream::iter([
                        Ok::<_, std::convert::Infallible>("can"),
                        Ok("didate"),
                    ])))
                }),
            );
            axum::serve(listener, router).await.unwrap();
        });
        let storage = fixture(&endpoint);
        let hash = hex::encode(Sha256::digest(b"candidate"));
        storage
            .verify_artifact("candidate", 9, &hash)
            .await
            .unwrap();
        assert!(
            storage
                .verify_artifact("candidate", 9, &"0".repeat(64))
                .await
                .is_err()
        );
        assert!(
            storage
                .verify_artifact("candidate", 8, &hash)
                .await
                .is_err()
        );
        assert!(
            storage
                .verify_artifact("candidate", 10, &hash)
                .await
                .is_err()
        );
        server.abort();
    }

    pub(crate) fn fixture(endpoint: &str) -> Storage {
        let mut storage = storage();
        storage.bucket = Bucket::new(
            endpoint.parse().unwrap(),
            UrlStyle::Path,
            "artifacts",
            "us-east-1",
        )
        .unwrap();
        storage
    }

    fn storage() -> Storage {
        Storage {
            bucket: Bucket::new(
                "https://private.invalid:9000".parse().unwrap(),
                UrlStyle::Path,
                "artifacts",
                "us-east-1",
            )
            .unwrap(),
            public_url: "https://build.example.com/".into(),
            ticket_key: [42; 32],
            credentials: Credentials::new("fixture-access", "fixture-secret"),
            client: reqwest::Client::new(),
            temporary_dir: std::env::temp_dir(),
            verifications: tokio::sync::Semaphore::new(1),
        }
    }
    fn ticket(url: &str) -> String {
        url::Url::parse(url)
            .unwrap()
            .query_pairs()
            .find(|(k, _)| k == "ticket")
            .unwrap()
            .1
            .into_owned()
    }
    #[tokio::test]
    async fn gateway_tickets_bind_object_and_method_and_hide_s3() {
        let storage = storage();
        let public = storage.download_url("private/object").unwrap();
        assert!(public.starts_with("https://build.example.com/artifacts/object?ticket="));
        assert!(!public.contains("private.invalid") && !public.contains("fixture-access"));
        let token = ticket(&public);
        for method in ["GET", "HEAD"] {
            let private =
                url::Url::parse(&storage.resolve_ticket(&token, method).unwrap()).unwrap();
            assert_eq!(private.host_str(), Some("private.invalid"));
            assert_eq!(private.path(), "/artifacts/private/object");
            assert!(private.query().unwrap().contains("X-Amz-Signature="));
        }
        assert!(storage.resolve_ticket(&token, "PUT").is_err());
        let upload = ticket(&storage.upload_url("uploads/new").unwrap());
        assert!(storage.resolve_ticket(&upload, "PUT").is_ok());
        assert!(storage.resolve_ticket(&upload, "GET").is_err());
        assert!(storage.resolve_ticket(&upload, "DELETE").is_err());
    }
    #[tokio::test]
    async fn delivery_tickets_bind_the_filename_for_get_and_head() {
        let storage = storage();
        let filename = "sample-server-1.2.3-rc.1-linux-amd64.tar.gz";
        let token = ticket(
            &storage
                .delivery_download_url("objects/signed", filename)
                .unwrap(),
        );
        for method in ["GET", "HEAD"] {
            let resolved = storage.resolve_object_ticket(&token, method).unwrap();
            assert_eq!(resolved.filename.as_deref(), Some(filename));
            assert_eq!(
                url::Url::parse(&resolved.url).unwrap().path(),
                "/artifacts/objects/signed"
            );
        }
        assert!(storage.resolve_object_ticket(&token, "PUT").is_err());
        for invalid in [
            "",
            "../object",
            "a/b",
            "a\\b",
            "a\r\nX:bad",
            "a\"b",
            "中文.zip",
        ] {
            assert!(
                storage
                    .delivery_download_url("objects/signed", invalid)
                    .is_err()
            );
        }
        assert!(
            storage
                .delivery_download_url("object", &"a".repeat(255))
                .is_ok()
        );
        assert!(
            storage
                .delivery_download_url("object", &"a".repeat(256))
                .is_err()
        );
        assert!(
            storage
                .named_ticket("object", "PUT", 60, Some(filename))
                .is_err()
        );
    }
    #[tokio::test]
    async fn gateway_tickets_reject_expiry_tampering_and_other_keys() {
        let storage = storage();
        assert!(
            storage
                .resolve_ticket(
                    &ticket(&storage.ticket("object", "GET", -1).unwrap()),
                    "GET"
                )
                .is_err()
        );
        assert!(
            storage
                .resolve_ticket(
                    &ticket(&storage.ticket("object", "GET", 901).unwrap()),
                    "GET"
                )
                .is_err()
        );
        let valid = ticket(&storage.download_url("object").unwrap());
        let mut changed = valid.as_bytes().to_vec();
        changed[10] = if changed[10] == b'A' { b'B' } else { b'A' };
        assert!(
            storage
                .resolve_ticket(std::str::from_utf8(&changed).unwrap(), "GET")
                .is_err()
        );
        let mut other = storage;
        other.ticket_key = [43; 32];
        assert!(other.resolve_ticket(&valid, "GET").is_err());
    }
}
