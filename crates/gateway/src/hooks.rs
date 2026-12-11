//! [INPUT]: 依赖原始事件正文、提供方请求头与固定 Control 后端。
//! [OUTPUT]: 将有界 Base64 封套认证发送一次，并返回 Control JSON 回执。
//! [POS]: 公开 Webhook 入口的字节边界，由 HTTP 路由授予独立并发许可。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use base64::{Engine, engine::general_purpose::STANDARD};
use pingora::{
    Error, ErrorType, Result,
    http::{RequestHeader, ResponseHeader},
    proxy::Session,
};
use serde::Serialize;
use std::{collections::BTreeMap, time::Duration};

pub const CONCURRENCY: usize = 32;
const MAX_BODY_BYTES: usize = 512 * 1024;
const MAX_ENVELOPE_BYTES: usize = 768 * 1024;
const MAX_RESPONSE_BYTES: usize = 16 * 1024;
const MAX_HEADER_BYTES: usize = 4096;
const DEADLINE: Duration = Duration::from_secs(8);
const FORWARDED_HEADERS: &[&str] = &[
    "content-type",
    "x-github-event",
    "x-github-delivery",
    "x-hub-signature-256",
    "x-gitlab-event",
    "x-gitlab-token",
    "x-gitlab-webhook-uuid",
    "x-gitlab-event-uuid",
    "x-gitlab-instance",
    "idempotency-key",
    "webhook-id",
    "webhook-timestamp",
    "webhook-signature",
];

#[derive(Serialize)]
struct Envelope {
    version: u8,
    endpoint_id: String,
    headers: BTreeMap<String, String>,
    body_base64: String,
}

struct Receipt {
    status: u16,
    body: Vec<u8>,
    retry_after: Option<String>,
}

impl Receipt {
    fn error(status: u16, message: &'static str) -> Self {
        Self {
            status,
            body: serde_json::to_vec(&serde_json::json!({"error": message})).unwrap(),
            retry_after: None,
        }
    }
}

fn endpoint(path: &str) -> Option<&str> {
    let id = path.strip_prefix("/hooks/v1/")?;
    (id.len() == 36
        && id.bytes().enumerate().all(|(index, byte)| {
            if [8, 13, 18, 23].contains(&index) {
                byte == b'-'
            } else {
                byte.is_ascii_hexdigit()
            }
        }))
    .then_some(id)
}

fn provider_headers(request: &RequestHeader) -> Option<BTreeMap<String, String>> {
    let mut headers = BTreeMap::new();
    for &name in FORWARDED_HEADERS {
        let mut values = request.headers.get_all(name).iter();
        let Some(value) = values.next() else {
            continue;
        };
        if values.next().is_some() || value.as_bytes().len() > MAX_HEADER_BYTES {
            return None;
        }
        headers.insert(name.to_owned(), value.to_str().ok()?.to_owned());
    }
    for name in ["content-length", "content-encoding"] {
        if request.headers.get_all(name).iter().count() > 1 {
            return None;
        }
    }
    Some(headers)
}

fn json_content_type(content_type: &str) -> bool {
    let media = content_type.split(';').next().unwrap_or("").trim();
    let media = media.to_ascii_lowercase();
    media == "application/json"
        || media
            .strip_prefix("application/")
            .is_some_and(|subtype| subtype.len() > 5 && subtype.ends_with("+json"))
}

async fn receive(
    session: &mut Session,
    client: &reqwest::Client,
    control: url::Url,
    gateway_token: &str,
) -> Result<Receipt> {
    let request = session.req_header();
    let Some(endpoint_id) = endpoint(request.uri.path()).map(str::to_owned) else {
        return Ok(Receipt::error(404, "webhook endpoint not found"));
    };
    if request.method != "POST" {
        return Ok(Receipt::error(405, "webhook requires POST"));
    }
    let Some(headers) = provider_headers(request) else {
        return Ok(Receipt::error(400, "invalid webhook headers"));
    };
    if request
        .headers
        .get("content-encoding")
        .is_some_and(|value| !value.as_bytes().eq_ignore_ascii_case(b"identity"))
        || !headers
            .get("content-type")
            .is_some_and(|value| json_content_type(value))
    {
        return Ok(Receipt::error(415, "webhook requires uncompressed JSON"));
    }
    if request
        .headers
        .get("content-length")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok())
        .is_some_and(|size| size > MAX_BODY_BYTES as u64)
    {
        return Ok(Receipt::error(413, "webhook body exceeds limit"));
    }
    let mut body = Vec::new();
    while let Some(chunk) = session.read_request_body().await? {
        if body.len() + chunk.len() > MAX_BODY_BYTES {
            return Ok(Receipt::error(413, "webhook body exceeds limit"));
        }
        body.extend_from_slice(&chunk);
    }
    let envelope = Envelope {
        version: 1,
        endpoint_id,
        headers,
        body_base64: STANDARD.encode(body),
    };
    let envelope = serde_json::to_vec(&envelope)
        .map_err(|_| Error::explain(ErrorType::HTTPStatus(500), "webhook serialization failed"))?;
    if envelope.len() > MAX_ENVELOPE_BYTES {
        return Ok(Receipt::error(413, "webhook envelope exceeds limit"));
    }
    let target = control
        .join("/internal/webhook-events")
        .map_err(|_| Error::explain(ErrorType::HTTPStatus(502), "invalid webhook backend"))?;
    let Ok(mut response) = client
        .post(target)
        .bearer_auth(gateway_token)
        .header("content-type", "application/json")
        .body(envelope)
        .send()
        .await
    else {
        return Ok(Receipt::error(502, "webhook control unavailable"));
    };
    let status = response.status().as_u16();
    if response
        .content_length()
        .is_some_and(|size| size > MAX_RESPONSE_BYTES as u64)
    {
        return Ok(Receipt::error(502, "invalid webhook control receipt"));
    }
    let mut body = Vec::new();
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) if body.len() + chunk.len() <= MAX_RESPONSE_BYTES => {
                body.extend_from_slice(&chunk);
            }
            Ok(None) => break,
            _ => return Ok(Receipt::error(502, "invalid webhook control receipt")),
        }
    }
    if serde_json::from_slice::<serde_json::Value>(&body).is_err() {
        return Ok(Receipt::error(502, "invalid webhook control receipt"));
    }
    let retry_after = response
        .headers()
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|value| value.to_str().ok())
        .filter(|value| {
            !value.is_empty() && value.len() <= 8 && value.bytes().all(|byte| byte.is_ascii_digit())
        })
        .map(str::to_owned);
    Ok(Receipt {
        status,
        body,
        retry_after,
    })
}

pub async fn forward(
    session: &mut Session,
    client: &reqwest::Client,
    control: url::Url,
    gateway_token: &str,
) -> Result<()> {
    let relay = async {
        let receipt = receive(session, client, control, gateway_token).await?;
        let mut header = ResponseHeader::build(receipt.status, Some(4))?;
        header.insert_header("Content-Type", "application/json")?;
        header.insert_header("Content-Length", receipt.body.len().to_string())?;
        header.insert_header("Cache-Control", "no-store")?;
        if receipt.status == 405 {
            header.insert_header("Allow", "POST")?;
        }
        if let Some(retry_after) = &receipt.retry_after {
            header.insert_header("Retry-After", retry_after.as_str())?;
        }
        // 提前拒绝时正文仍在连接内，关闭连接避免将剩余字节解释为下一请求。
        session.set_keepalive(None);
        session
            .write_response_header(Box::new(header), false)
            .await?;
        session
            .write_response_body(Some(receipt.body.into()), true)
            .await
    };
    tokio::time::timeout(DEADLINE, relay)
        .await
        .map_err(|_| Error::explain(ErrorType::HTTPStatus(504), "webhook deadline exceeded"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    const ENDPOINT: &str = "3818ac58-3745-4381-8b1a-7f37a0ebad62";

    async fn request(bytes: &[u8], control: url::Url) -> String {
        let (mut client, server) = tokio::io::duplex(bytes.len() + 65536);
        client.write_all(bytes).await.unwrap();
        let mut session = Session::new_h1(Box::new(server));
        session.read_request().await.unwrap();
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .build()
            .unwrap();
        forward(&mut session, &http, control, "gateway-private-token")
            .await
            .unwrap();
        drop(session);
        let mut response = String::new();
        client.read_to_string(&mut response).await.unwrap();
        response
    }

    fn post(body: &[u8], headers: &str) -> Vec<u8> {
        let mut request = format!(
            "POST /hooks/v1/{ENDPOINT} HTTP/1.1\r\nHost: local\r\nContent-Type: application/json\r\nContent-Length: {}\r\n{headers}\r\n",
            body.len()
        )
        .into_bytes();
        request.extend_from_slice(body);
        request
    }

    async fn control(
        status: &str,
        body: Vec<u8>,
        extra_headers: &str,
    ) -> (
        url::Url,
        tokio::task::JoinHandle<(String, serde_json::Value)>,
    ) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin =
            url::Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
        let reply = format!(
            "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n{extra_headers}\r\n",
            body.len()
        );
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut bytes = Vec::new();
            let (headers, offset, length) = loop {
                let mut chunk = [0; 4096];
                let count = socket.read(&mut chunk).await.unwrap();
                assert_ne!(count, 0);
                bytes.extend_from_slice(&chunk[..count]);
                if let Some(offset) = bytes.windows(4).position(|window| window == b"\r\n\r\n") {
                    let headers = String::from_utf8(bytes[..offset].to_vec()).unwrap();
                    let length = headers
                        .lines()
                        .find_map(|line| {
                            line.to_ascii_lowercase()
                                .strip_prefix("content-length: ")
                                .map(|value| value.parse::<usize>().unwrap())
                        })
                        .unwrap();
                    break (headers, offset + 4, length);
                }
            };
            while bytes.len() < offset + length {
                let mut chunk = [0; 4096];
                let count = socket.read(&mut chunk).await.unwrap();
                assert_ne!(count, 0);
                bytes.extend_from_slice(&chunk[..count]);
            }
            let envelope = serde_json::from_slice(&bytes[offset..offset + length]).unwrap();
            socket.write_all(reply.as_bytes()).await.unwrap();
            socket.write_all(&body).await.unwrap();
            (headers, envelope)
        });
        (origin, server)
    }

    #[tokio::test]
    async fn exact_bytes_and_only_provider_headers_reach_fixed_control() {
        let (origin, server) = control("202 Accepted", br#"{"received":true}"#.to_vec(), "").await;
        let body = "{\n  \"name\": \"版本 🚀\", \"padding\": 1\n}\n".as_bytes();
        let response = request(
            &post(
                body,
                "X-GitHub-Event: release\r\nX-GitHub-Delivery: delivery-1\r\nX-Hub-Signature-256: sha256=signature\r\nAuthorization: Bearer forged\r\nCookie: private=1\r\nX-Artifactory-Workspace: forged\r\nX-Artifactory-Identity: forged\r\n",
            ),
            origin,
        )
        .await;
        let (headers, envelope) = server.await.unwrap();
        assert!(headers.starts_with("POST /internal/webhook-events HTTP/1.1\r\n"));
        assert!(headers.contains("authorization: Bearer gateway-private-token\r\n"));
        assert!(!headers.contains("forged"));
        assert_eq!(envelope["version"], 1);
        assert_eq!(envelope["endpoint_id"], ENDPOINT);
        assert_eq!(
            STANDARD
                .decode(envelope["body_base64"].as_str().unwrap())
                .unwrap(),
            body
        );
        assert_eq!(
            envelope["headers"],
            serde_json::json!({
                "content-type": "application/json",
                "x-github-event": "release",
                "x-github-delivery": "delivery-1",
                "x-hub-signature-256": "sha256=signature"
            })
        );
        assert!(response.starts_with("HTTP/1.1 202"));
        assert!(response.ends_with("{\"received\":true}"));
        assert!(
            response
                .to_ascii_lowercase()
                .contains("cache-control: no-store\r\n")
        );
    }

    #[tokio::test]
    async fn control_rate_limit_preserves_retry_after() {
        let (origin, server) = control(
            "429 Too Many Requests",
            br#"{"error":"too many requests"}"#.to_vec(),
            "Retry-After: 5\r\n",
        )
        .await;
        let response = request(&post(b"{}", ""), origin).await.to_ascii_lowercase();
        server.await.unwrap();
        assert!(response.starts_with("http/1.1 429"));
        assert!(response.contains("retry-after: 5\r\n"));
    }

    #[tokio::test]
    async fn repeated_provider_headers_are_rejected_before_forwarding() {
        let origin = url::Url::parse("http://127.0.0.1:1/").unwrap();
        for name in FORWARDED_HEADERS {
            let headers = if *name == "content-type" {
                "Content-Type: application/json\r\n".to_owned()
            } else {
                format!("{name}: first\r\n{name}: second\r\n")
            };
            let response = request(&post(b"{}", &headers), origin.clone()).await;
            assert!(response.starts_with("HTTP/1.1 400"), "{name}");
        }
    }

    #[tokio::test]
    async fn route_method_encoding_and_media_type_are_bounded() {
        let origin = url::Url::parse("http://127.0.0.1:1/").unwrap();
        for (method, path, headers, status) in [
            (
                "POST",
                "/hooks/v1/bad",
                "Content-Type: application/json\r\n",
                404,
            ),
            ("GET", &format!("/hooks/v1/{ENDPOINT}"), "", 405),
            (
                "POST",
                &format!("/hooks/v1/{ENDPOINT}"),
                "Content-Type: application/json\r\nContent-Encoding: gzip\r\n",
                415,
            ),
            (
                "POST",
                &format!("/hooks/v1/{ENDPOINT}"),
                "Content-Type: application/x-www-form-urlencoded\r\n",
                415,
            ),
            ("POST", &format!("/hooks/v1/{ENDPOINT}"), "", 415),
        ] {
            let bytes = format!(
                "{method} {path} HTTP/1.1\r\nHost: local\r\nContent-Length: 0\r\n{headers}\r\n"
            );
            let response = request(bytes.as_bytes(), origin.clone()).await;
            assert!(
                response.starts_with(&format!("HTTP/1.1 {status}")),
                "{response}"
            );
        }
    }

    #[tokio::test]
    async fn declared_and_chunked_oversized_bodies_are_rejected() {
        let origin = url::Url::parse("http://127.0.0.1:1/").unwrap();
        let declared = format!(
            "POST /hooks/v1/{ENDPOINT} HTTP/1.1\r\nHost: local\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n",
            MAX_BODY_BYTES + 1
        );
        assert!(
            request(declared.as_bytes(), origin.clone())
                .await
                .starts_with("HTTP/1.1 413")
        );
        let mut chunked = format!("POST /hooks/v1/{ENDPOINT} HTTP/1.1\r\nHost: local\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n{:x}\r\n", MAX_BODY_BYTES + 1).into_bytes();
        chunked.extend(vec![b'a'; MAX_BODY_BYTES + 1]);
        chunked.extend_from_slice(b"\r\n0\r\n\r\n");
        assert!(request(&chunked, origin).await.starts_with("HTTP/1.1 413"));
    }

    #[tokio::test]
    async fn maximum_body_is_forwarded_and_envelope_is_bounded() {
        let (origin, server) = control("200 OK", b"{}".to_vec(), "").await;
        let body = vec![b'a'; MAX_BODY_BYTES];
        assert!(
            request(&post(&body, ""), origin)
                .await
                .starts_with("HTTP/1.1 200")
        );
        let (_, envelope) = server.await.unwrap();
        assert_eq!(
            STANDARD
                .decode(envelope["body_base64"].as_str().unwrap())
                .unwrap(),
            body
        );
        let headers: String = FORWARDED_HEADERS
            .iter()
            .filter(|name| **name != "content-type")
            .map(|name| format!("{name}: {}\r\n", "\\".repeat(MAX_HEADER_BYTES)))
            .collect();
        let origin = url::Url::parse("http://127.0.0.1:1/").unwrap();
        let response = request(&post(&body, &headers), origin).await;
        assert!(response.starts_with("HTTP/1.1 413"));
    }

    #[tokio::test]
    async fn control_failures_are_returned_without_redirect_or_replay() {
        for (status, body, extra_headers, expected) in [
            (
                "401 Unauthorized",
                br#"{"error":"signature"}"#.to_vec(),
                "",
                401,
            ),
            ("503 Unavailable", br#"{"error":"busy"}"#.to_vec(), "", 503),
            (
                "302 Found",
                b"{}".to_vec(),
                "Location: http://127.0.0.1:1/\r\n",
                302,
            ),
            ("200 OK", vec![b' '; MAX_RESPONSE_BYTES + 1], "", 502),
            ("200 OK", b"not JSON".to_vec(), "", 502),
        ] {
            let (origin, server) = control(status, body, extra_headers).await;
            let response = request(&post(b"{}", ""), origin).await;
            assert!(
                response.starts_with(&format!("HTTP/1.1 {expected}")),
                "{response}"
            );
            server.await.unwrap();
        }
        let response = request(
            &post(b"{}", ""),
            url::Url::parse("http://127.0.0.1:1/").unwrap(),
        )
        .await;
        assert!(response.starts_with("HTTP/1.1 502"));
    }

    #[tokio::test]
    async fn chunked_control_receipts_cannot_exceed_response_limit() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin =
            url::Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut bytes = vec![0; 4096];
            assert!(socket.read(&mut bytes).await.unwrap() > 0);
            let mut response = format!(
                "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n{:x}\r\n",
                MAX_RESPONSE_BYTES + 1
            )
            .into_bytes();
            response.extend(vec![b'a'; MAX_RESPONSE_BYTES + 1]);
            response.extend_from_slice(b"\r\n0\r\n\r\n");
            socket.write_all(&response).await.unwrap();
        });
        let response = request(&post(b"{}", ""), origin).await;
        assert!(response.starts_with("HTTP/1.1 502"));
        server.await.unwrap();
    }

    #[tokio::test]
    async fn body_read_and_forward_share_the_eight_second_deadline() {
        let (mut client, server) = tokio::io::duplex(4096);
        client
            .write_all(
                format!(
                    "POST /hooks/v1/{ENDPOINT} HTTP/1.1\r\nHost: local\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{{"
                )
                .as_bytes(),
            )
            .await
            .unwrap();
        let mut session = Session::new_h1(Box::new(server));
        session.read_request().await.unwrap();
        let start = std::time::Instant::now();
        let error = forward(
            &mut session,
            &reqwest::Client::new(),
            url::Url::parse("http://127.0.0.1:1/").unwrap(),
            "unused",
        )
        .await
        .unwrap_err();
        assert_eq!(error.etype(), &ErrorType::HTTPStatus(504));
        assert!(start.elapsed() >= DEADLINE);
        assert!(start.elapsed() < DEADLINE + Duration::from_secs(2));
    }

    #[tokio::test]
    async fn connection_loss_does_not_replay_webhook_post() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin =
            url::Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut bytes = vec![0; 4096];
            assert!(socket.read(&mut bytes).await.unwrap() > 0);
            drop(socket);
            assert!(
                tokio::time::timeout(Duration::from_millis(250), listener.accept())
                    .await
                    .is_err()
            );
        });
        let response = request(&post(b"{}", ""), origin).await;
        assert!(response.starts_with("HTTP/1.1 502"));
        server.await.unwrap();
    }

    #[test]
    fn endpoint_requires_canonical_uuid_shape() {
        assert_eq!(endpoint(&format!("/hooks/v1/{ENDPOINT}")), Some(ENDPOINT));
        for path in [
            "/hooks",
            "/hooks/v1/",
            "/hooks/v1/3818ac58374543818b1a7f37a0ebad62",
            "/hooks/v1/3818ac58-3745-4381-8b1a-7f37a0ebad6z",
            "/hooks/v1/3818ac58-3745-4381-8b1a-7f37a0ebad62/extra",
        ] {
            assert!(endpoint(path).is_none(), "{path}");
        }
        assert!(json_content_type("Application/JSON; charset=utf-8"));
        assert!(json_content_type("application/cloudevents+json"));
        assert!(!json_content_type("application/+json"));
    }
}
