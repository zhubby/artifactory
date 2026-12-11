//! [INPUT]: 依赖独立仓库 RSA 密钥、个人访问令牌和镜像执行授权。
//! [OUTPUT]: 签发只读用户令牌与绑定发布租约代次的 Distribution JWT。
//! [POS]: 内建仓库认证入口；不签发外部仓库凭据。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::Config;
use crate::{
    auth::Auth,
    crypto,
    error::{ApiError, Result},
    state::AppState,
};
use axum::{
    Json,
    extract::{RawQuery, State},
    http::{HeaderMap, header},
};
use serde_json::{Value, json};
use uuid::Uuid;
pub fn basic(headers: &HeaderMap) -> Result<(String, String)> {
    use base64::Engine;
    let value = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Basic "))
        .ok_or(ApiError::Unauthorized)?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(value)
        .map_err(|_| ApiError::Unauthorized)?;
    let value = String::from_utf8(bytes).map_err(|_| ApiError::Unauthorized)?;
    let (user, password) = value.split_once(':').ok_or(ApiError::Unauthorized)?;
    if password.len() > 4096 {
        return Err(ApiError::Unauthorized);
    }
    Ok((user.into(), password.into()))
}
pub async fn token(
    State(state): State<AppState>,
    headers: HeaderMap,
    RawQuery(query): RawQuery,
) -> Result<Json<Value>> {
    let config = Config::load()?;
    let scope = requested_scope(query.as_deref().unwrap_or_default(), &config.service)?;
    let (username, password) = basic(&headers)?;
    let release_publisher = if let Ok(id) = username.parse::<Uuid>() {
        state
            .store
            .release_publisher_scope(id, &password)
            .await?
            .map(|scope| (id, scope))
    } else {
        None
    };
    let execution = if let Ok(id) = username.parse::<Uuid>() {
        state
            .store
            .image_token(id, &password)
            .await?
            .map(|publisher| (id, publisher))
    } else {
        None
    };
    let mut access = Vec::new();
    let mut ttl = 60u32;
    let mut personal = None;
    let subject;
    let mut generation = None;
    if let Some((id, publisher)) = release_publisher {
        subject = id.to_string();
        generation = Some(publisher.generation);
        ttl = ttl.min(publisher.ttl_seconds);
        for item in scope.split_whitespace() {
            let (repo, actions) = repository_scope(item)?;
            let source = publisher.source_repositories.iter().any(|r| r == repo);
            let destination = publisher.destination_repositories.iter().any(|r| r == repo);
            if !(destination || source && actions.iter().all(|a| *a == "pull")) {
                return Err(ApiError::Forbidden);
            }
            access.push(json!({"type":"repository","name":repo,"actions":actions}));
        }
    } else if let Some((id, publisher)) = execution {
        if !state.store.image_live(id).await? {
            return Err(ApiError::Unauthorized);
        }
        let e = state.store.image_execution(id).await?;
        ttl = ttl.min(e.timeout_seconds);
        subject = id.to_string();
        for item in scope.split_whitespace() {
            let (repo, actions) = repository_scope(item)?;
            let candidate = repo == e.candidate_repository;
            // 构建与候选 Index 发布身份只能写 execution 隔离仓。
            let candidate_destination = publisher
                && e.destination_credential.is_none()
                && e.destination_repository == e.candidate_repository
                && repo == e.destination_repository;
            if !(candidate || candidate_destination) {
                return Err(ApiError::Forbidden);
            }
            if e.destination_credential.is_some() && actions.iter().any(|s| *s != "pull") {
                return Err(ApiError::Forbidden);
            }
            access.push(json!({"type":"repository","name":repo,"actions":actions}));
        }
    } else {
        let hash = crypto::hash(&password);
        let identity = state
            .store
            .authenticate_personal_token(&hash)
            .await?
            .ok_or(ApiError::Unauthorized)?;
        subject = identity.user_id.to_string();
        let mut authorizations = std::collections::HashMap::<Uuid, Auth>::new();
        for item in scope.split_whitespace() {
            let (repo, actions) = repository_scope(item)?;
            if actions.iter().any(|action| *action != "pull") {
                return Err(ApiError::Forbidden);
            }
            let (workspace, project) = personal_repository_ids(repo)?;
            let auth = match authorizations.entry(workspace) {
                std::collections::hash_map::Entry::Occupied(entry) => entry.into_mut(),
                std::collections::hash_map::Entry::Vacant(entry) => {
                    let mut auth = Auth::for_personal_token(&identity, &hash, workspace);
                    state
                        .store
                        .authorize_workspace(&mut auth, workspace)
                        .await?;
                    entry.insert(auth)
                }
            };
            auth.project(project, "read")?;
            access.push(json!({"type":"repository","name":repo,"actions":actions}));
        }
        personal = Some((identity.user_id, hash));
    }
    let key_bytes = std::fs::read(&config.signing_key).map_err(anyhow::Error::from)?;
    let cert_bytes = std::fs::read(&config.signing_cert).map_err(anyhow::Error::from)?;
    let issue = |expiry: Option<jiff::Timestamp>| {
        let issued_at = chrono::Utc::now();
        let now = issued_at.timestamp();
        let expires_at = match expiry {
            Some(expiry) => {
                personal_registry_expiry(now, expiry.as_second()).ok_or(ApiError::Unauthorized)?
            }
            None => now + i64::from(ttl),
        };
        let mut claims = json!({"iss":config.issuer,"sub":subject,"aud":config.service,"exp":expires_at,"nbf":now-5,"iat":now,"jti":Uuid::new_v4(),"access":access});
        if let Some(generation) = generation {
            claims["generation"] = json!(generation);
        }
        let token = sign(&claims, &key_bytes, &cert_bytes)?;
        Ok(Json(
            json!({"token":token,"access_token":token,"expires_in":expires_at-now,"issued_at":issued_at.to_rfc3339()}),
        ))
    };
    match personal {
        Some((user, hash)) => {
            state
                .store
                .with_active_personal_token(user, &hash, |expiry| issue(Some(expiry)))
                .await
        }
        None => issue(None),
    }
}

fn personal_registry_expiry(now: i64, token_expiry: i64) -> Option<i64> {
    let expires_at = (now + 60).min(token_expiry);
    (expires_at > now).then_some(expires_at)
}

fn personal_repository_ids(repository: &str) -> Result<(Uuid, Uuid)> {
    let mut parts = repository.split('/');
    let (Some(workspace), Some(project), Some("images"), Some(_), None) = (
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
    ) else {
        return Err(ApiError::Forbidden);
    };
    let workspace_id = Uuid::parse_str(workspace).map_err(|_| ApiError::Forbidden)?;
    let project_id = Uuid::parse_str(project).map_err(|_| ApiError::Forbidden)?;
    if workspace_id.to_string() != workspace || project_id.to_string() != project {
        return Err(ApiError::Forbidden);
    }
    Ok((workspace_id, project_id))
}

pub(crate) fn verify_release_registry_token(token: &str) -> Result<Option<(Uuid, i64)>> {
    let config = Config::load()?;
    let cert_bytes = std::fs::read(config.signing_cert).map_err(anyhow::Error::from)?;
    let (_, pem) =
        x509_parser::pem::parse_x509_pem(&cert_bytes).map_err(|_| ApiError::Unauthorized)?;
    let cert = pem.parse_x509().map_err(|_| ApiError::Unauthorized)?;
    let key =
        jsonwebtoken::DecodingKey::from_rsa_der(cert.public_key().subject_public_key.data.as_ref());
    let mut validation = jsonwebtoken::Validation::new(jsonwebtoken::Algorithm::RS256);
    validation.set_audience(&[config.service]);
    validation.set_issuer(&[config.issuer]);
    validation.validate_nbf = true;
    validation.leeway = 0;
    let claims = jsonwebtoken::decode::<Value>(token, &key, &validation)
        .map_err(|_| ApiError::Unauthorized)?
        .claims;
    let Some(generation) = claims["generation"].as_i64() else {
        return Ok(None);
    };
    let release = claims["sub"]
        .as_str()
        .and_then(|s| s.parse().ok())
        .ok_or(ApiError::Unauthorized)?;
    if generation < 1 {
        return Err(ApiError::Unauthorized);
    }
    Ok(Some((release, generation)))
}
fn sign(claims: &Value, key_bytes: &[u8], cert_bytes: &[u8]) -> Result<String> {
    let key = jsonwebtoken::EncodingKey::from_rsa_pem(key_bytes).map_err(anyhow::Error::from)?;
    let (_, pem) = x509_parser::pem::parse_x509_pem(cert_bytes)
        .map_err(|_| anyhow::anyhow!("invalid registry signing certificate"))?;
    let cert = pem
        .parse_x509()
        .map_err(|_| anyhow::anyhow!("invalid registry signing certificate"))?;
    let public_key = cert
        .public_key()
        .parsed()
        .map_err(|_| anyhow::anyhow!("invalid registry signing public key"))?;
    let x509_parser::public_key::PublicKey::RSA(public_key) = public_key else {
        return Err(anyhow::anyhow!("registry signing certificate must use RSA").into());
    };
    let kid = key_id(public_key.modulus, public_key.exponent);
    let mut header = jsonwebtoken::Header::new(jsonwebtoken::Algorithm::RS256);
    header.kid = Some(kid);
    Ok(jsonwebtoken::encode(&header, claims, &key).map_err(anyhow::Error::from)?)
}
pub(super) fn validate_signing_material(key_bytes: &[u8], cert_bytes: &[u8]) -> anyhow::Result<()> {
    let claims = json!({"exp":chrono::Utc::now().timestamp()+60});
    let token = sign(&claims, key_bytes, cert_bytes)?;
    let (_, pem) = x509_parser::pem::parse_x509_pem(cert_bytes)
        .map_err(|_| anyhow::anyhow!("invalid registry signing certificate"))?;
    let cert = pem
        .parse_x509()
        .map_err(|_| anyhow::anyhow!("invalid registry signing certificate"))?;
    let key =
        jsonwebtoken::DecodingKey::from_rsa_der(cert.public_key().subject_public_key.data.as_ref());
    let mut validation = jsonwebtoken::Validation::new(jsonwebtoken::Algorithm::RS256);
    validation.validate_aud = false;
    jsonwebtoken::decode::<Value>(&token, &key, &validation)
        .map_err(|_| anyhow::anyhow!("registry signing key does not match certificate"))?;
    Ok(())
}
fn requested_scope(query: &str, service: &str) -> Result<String> {
    if query.len() > 8192 {
        return Err(ApiError::BadRequest("registry query too large".into()));
    }
    let pairs: Vec<_> = url::form_urlencoded::parse(query.as_bytes()).collect();
    if pairs
        .iter()
        .filter(|(key, _)| key == "service")
        .any(|(_, value)| value != service)
    {
        return Err(ApiError::Forbidden);
    }
    let scope = pairs
        .iter()
        .filter(|(key, _)| key == "scope")
        .map(|(_, value)| value.as_ref())
        .collect::<Vec<_>>()
        .join(" ");
    if scope.len() > 4096 {
        return Err(ApiError::BadRequest("registry scope too large".into()));
    }
    Ok(scope)
}
fn repository_scope(scope: &str) -> Result<(&str, Vec<&str>)> {
    let mut parts = scope.split(':');
    if parts.next() != Some("repository") {
        return Err(ApiError::Forbidden);
    }
    let repo = parts.next().ok_or(ApiError::Forbidden)?;
    let actions: Vec<_> = parts
        .next()
        .ok_or(ApiError::Forbidden)?
        .split(',')
        .collect();
    if parts.next().is_some()
        || !artifactory_image_protocol::repository(repo)
        || actions.is_empty()
        || actions.iter().any(|a| !["pull", "push"].contains(a))
    {
        return Err(ApiError::Forbidden);
    }
    Ok((repo, actions))
}
fn key_id(modulus: &[u8], exponent: &[u8]) -> String {
    use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
    use sha2::{Digest, Sha256};
    // JWK 使用无符号最短整数，去掉 DER INTEGER 的符号填充。
    let integer = |bytes: &[u8]| {
        let padding = bytes.iter().take_while(|byte| **byte == 0).count();
        URL_SAFE_NO_PAD.encode(&bytes[padding..])
    };
    let canonical = format!(
        r#"{{"e":"{}","kty":"RSA","n":"{}"}}"#,
        integer(exponent),
        integer(modulus)
    );
    URL_SAFE_NO_PAD.encode(Sha256::digest(canonical.as_bytes()))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn personal_registry_limits_access_to_formal_repositories_and_token_expiry() {
        let workspace = Uuid::new_v4();
        let project = Uuid::new_v4();
        assert_eq!(
            personal_repository_ids(&format!("{workspace}/{project}/images/app")).unwrap(),
            (workspace, project),
        );
        assert!(personal_repository_ids(&format!("{workspace}/{project}/candidates/app")).is_err());
        assert!(
            personal_repository_ids(&format!("{workspace}/{project}/images/app/extra")).is_err()
        );
        assert_eq!(personal_registry_expiry(1_000, 1_090), Some(1_060));
        assert_eq!(personal_registry_expiry(1_000, 1_015), Some(1_015));
        assert_eq!(personal_registry_expiry(1_000, 1_000), None);
    }
    #[test]
    fn registry_scope_rejects_catalog_delete_and_escapes() {
        for s in [
            "registry:catalog:*",
            "repository:a:delete",
            "repository:../a:pull",
            "repository:a:pull:push",
        ] {
            assert!(repository_scope(s).is_err());
        }
        assert!(repository_scope("repository:a/b:pull,push").is_ok());
    }
    #[test]
    fn distribution_3_key_id_matches_rfc7638_example_and_ignores_der_padding() {
        use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
        // RFC 7638 第 3.1 节的公钥和固定预期，不由被测函数生成。
        let modulus = URL_SAFE_NO_PAD
            .decode(concat!(
                "0vx7agoebGcQSuuPiLJXZptN9nndrQmbXEps2aiAFbWhM78LhWx4cbbfAAt",
                "VT86zwu1RK7aPFFxuhDR1L6tSoc_BJECPebWKRXjBZCiFV4n3oknjhMstn6",
                "4tZ_2W-5JsGY4Hc5n9yBXArwl93lqt7_RN5w6Cf0h4QyQ5v-65YGjQR0_FD",
                "W2QvzqY368QQMicAtaSqzs8KJZgnYb9c7d0zgdAZHzu6qMQvRL5hajrn1n9",
                "1CbOpbISD08qNLyrdkt-bFTWhAI4vMQFh6WeZu0fM4lFd2NcRwr3XPksINH",
                "aQ-G_xBniIqbw0Ls1jF44-csFCur-kEgU8awapJzKnqDKgw"
            ))
            .unwrap();
        let expected = "NzbLsXh8uDCcd-6MNwXF4W_7noWXFZAfHkxZsRGC9Xs";
        assert_eq!(key_id(&modulus, &[1, 0, 1]), expected);
        let mut padded = vec![0];
        padded.extend_from_slice(&modulus);
        assert_eq!(key_id(&padded, &[0, 1, 0, 1]), expected);
    }
    #[test]
    fn repeated_scope_parameters_preserve_all_requested_repositories() {
        let scope = requested_scope(
            "service=registry&scope=repository%3Aa%3Apull&scope=repository%3Ab%3Apull%2Cpush",
            "registry",
        )
        .unwrap();
        assert_eq!(scope, "repository:a:pull repository:b:pull,push");
        assert!(requested_scope("service=other&scope=repository%3Aa%3Apull", "registry").is_err());
        assert!(requested_scope("service=registry&service=other", "registry").is_err());
    }
    #[test]
    fn registry_certificate_verifies_claims_and_rejects_wrong_audience_and_expiry() {
        let directory = tempfile::tempdir().unwrap();
        let command = |args: &[&str]| {
            let output = std::process::Command::new("openssl")
                .current_dir(directory.path())
                .args(args)
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
            output.stdout
        };
        command(&[
            "req",
            "-x509",
            "-newkey",
            "rsa:2048",
            "-nodes",
            "-keyout",
            "signing.key",
            "-out",
            "signing.crt",
            "-days",
            "1",
            "-subj",
            "/CN=isolated registry signing test",
        ]);
        let key = std::fs::read(directory.path().join("signing.key")).unwrap();
        let cert = std::fs::read(directory.path().join("signing.crt")).unwrap();
        validate_signing_material(&key, &cert).unwrap();
        assert!(validate_signing_material(b"invalid key", &cert).is_err());
        assert!(validate_signing_material(&key, b"invalid certificate").is_err());
        command(&[
            "req",
            "-x509",
            "-newkey",
            "rsa:2048",
            "-nodes",
            "-keyout",
            "other.key",
            "-out",
            "other.crt",
            "-days",
            "1",
            "-subj",
            "/CN=other registry signing test",
        ]);
        let other_cert = std::fs::read(directory.path().join("other.crt")).unwrap();
        assert!(validate_signing_material(&key, &other_cert).is_err());
        let public = command(&["x509", "-in", "signing.crt", "-pubkey", "-noout"]);
        let decoding = jsonwebtoken::DecodingKey::from_rsa_pem(&public).unwrap();
        let now = chrono::Utc::now().timestamp();
        let claims = json!({"iss":"artifactory-test","sub":"execution","aud":"registry-test","exp":now+60,"nbf":now-5,"iat":now,"jti":Uuid::new_v4(),"access":[{"type":"repository","name":"workspace/project/images/app","actions":["pull","push"]}]});
        let token = sign(&claims, &key, &cert).unwrap();
        let mut validation = jsonwebtoken::Validation::new(jsonwebtoken::Algorithm::RS256);
        validation.set_audience(&["registry-test"]);
        validation.set_issuer(&["artifactory-test"]);
        validation.leeway = 0;
        let result = jsonwebtoken::decode::<Value>(&token, &decoding, &validation).unwrap();
        assert_eq!(result.claims, claims);
        // OpenSSL 独立导出公钥整数，核对 Distribution 3 的 RFC 7638 信任键。
        use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
        use sha2::{Digest, Sha256};
        let modulus = command(&["x509", "-in", "signing.crt", "-modulus", "-noout"]);
        let modulus = hex::decode(
            String::from_utf8(modulus)
                .unwrap()
                .trim()
                .strip_prefix("Modulus=")
                .unwrap(),
        )
        .unwrap();
        let jwk = format!(
            r#"{{"e":"AQAB","kty":"RSA","n":"{}"}}"#,
            URL_SAFE_NO_PAD.encode(modulus)
        );
        let expected = URL_SAFE_NO_PAD.encode(Sha256::digest(jwk.as_bytes()));
        assert_eq!(result.header.kid.as_deref(), Some(expected.as_str()));
        validation.set_audience(&["other-registry"]);
        assert!(jsonwebtoken::decode::<Value>(&token, &decoding, &validation).is_err());
        validation.set_audience(&["registry-test"]);
        let mut expired = claims.clone();
        expired["exp"] = json!(now - 1);
        let expired = sign(&expired, &key, &cert).unwrap();
        assert!(jsonwebtoken::decode::<Value>(&expired, &decoding, &validation).is_err());
        let mut modified = token.into_bytes();
        let last = modified.last_mut().unwrap();
        *last = if *last == b'A' { b'B' } else { b'A' };
        assert!(
            jsonwebtoken::decode::<Value>(
                &String::from_utf8(modified).unwrap(),
                &decoding,
                &validation
            )
            .is_err()
        );
    }
}
