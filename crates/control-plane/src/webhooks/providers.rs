//! [INPUT]: 依赖原始正文、白名单头、入口密钥和事件合同。
//! [OUTPUT]: 提供验签、提供方事件归一化和稳定幂等身份。
//! [POS]: 将外部协议转换为匹配输入，不访问仓库和数据库。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::types::Event;
use base64::{Engine, engine::general_purpose::STANDARD};
use hmac::{Hmac, Mac};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, time::SystemTime};

const MAX_BODY_BYTES: usize = 512 * 1024;
const MAX_FIELD_BYTES: usize = 2048;
const MAX_ITEMS: usize = 4096;
const SIGNATURE_WINDOW_SECONDS: u64 = 300;

pub fn verify(
    provider: &str,
    secret: &[u8],
    headers: &BTreeMap<String, String>,
    body: &[u8],
) -> bool {
    if secret.is_empty() || body.len() > MAX_BODY_BYTES {
        return false;
    }
    match provider {
        "github" => headers
            .get("x-hub-signature-256")
            .filter(|value| value.len() == 71)
            .and_then(|value| value.strip_prefix("sha256="))
            .and_then(|value| hex::decode(value).ok())
            .is_some_and(|signature| verify_mac(secret, &[body], &signature)),
        "gitlab" if secret.starts_with(b"whsec_") || headers.contains_key("webhook-signature") => {
            verify_standard(secret, headers, body)
        }
        "gitlab" => headers
            .get("x-gitlab-token")
            .filter(|token| valid_text(token))
            .is_some_and(|token| {
                let expected = Sha256::digest(secret);
                let received = Sha256::digest(token.as_bytes());
                verify_mac(
                    b"gitlab-token-comparison",
                    &[&received],
                    &mac_digest(&expected),
                )
            }),
        "generic" => verify_standard(secret, headers, body),
        _ => false,
    }
}

fn mac_digest(value: &[u8]) -> Vec<u8> {
    let mut mac = Hmac::<Sha256>::new_from_slice(b"gitlab-token-comparison")
        .expect("HMAC accepts any key length");
    mac.update(value);
    mac.finalize().into_bytes().to_vec()
}

fn verify_mac(secret: &[u8], parts: &[&[u8]], signature: &[u8]) -> bool {
    let mut mac = Hmac::<Sha256>::new_from_slice(secret).expect("HMAC accepts any key length");
    for part in parts {
        mac.update(part);
    }
    mac.verify_slice(signature).is_ok()
}

fn verify_standard(secret: &[u8], headers: &BTreeMap<String, String>, body: &[u8]) -> bool {
    let (Some(id), Some(timestamp), Some(signatures)) = (
        headers.get("webhook-id"),
        headers.get("webhook-timestamp"),
        headers.get("webhook-signature"),
    ) else {
        return false;
    };
    if !valid_text(id)
        || signatures.len() > MAX_FIELD_BYTES
        || timestamp.len() > 20
        || !timestamp.bytes().all(|byte| byte.is_ascii_digit())
    {
        return false;
    }
    let Ok(seconds) = timestamp.parse::<u64>() else {
        return false;
    };
    let Ok(now) = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH) else {
        return false;
    };
    if now.as_secs().abs_diff(seconds) > SIGNATURE_WINDOW_SECONDS {
        return false;
    }
    let key = if let Some(encoded) = secret.strip_prefix(b"whsec_") {
        let Ok(decoded) = STANDARD.decode(encoded) else {
            return false;
        };
        decoded
    } else {
        secret.to_vec()
    };
    if key.is_empty() {
        return false;
    }
    let prefix = format!("{id}.{timestamp}.");
    signatures.split_ascii_whitespace().any(|part| {
        part.strip_prefix("v1,")
            .and_then(|encoded| STANDARD.decode(encoded).ok())
            .is_some_and(|signature| verify_mac(&key, &[prefix.as_bytes(), body], &signature))
    })
}

pub fn delivery_key(
    provider: &str,
    headers: &BTreeMap<String, String>,
    body: &[u8],
) -> Result<String, String> {
    let names: &[&str] = match provider {
        "github" => &["x-github-delivery"],
        "gitlab" => &["webhook-id", "idempotency-key", "x-gitlab-event-uuid"],
        "generic" => &["webhook-id"],
        _ => return Err("unsupported_provider".into()),
    };
    for name in names {
        if let Some(value) = headers.get(*name) {
            if !valid_text(value) {
                return Err("invalid_delivery_id".into());
            }
            return Ok(crate::crypto::hash(format!("{provider}:{name}:{value}")));
        }
    }
    if provider == "generic" {
        return Err("missing_delivery_id".into());
    }
    let event = headers
        .get(if provider == "github" {
            "x-github-event"
        } else {
            "x-gitlab-event"
        })
        .ok_or("missing_event_header")?;
    Ok(crate::crypto::hash(
        [provider.as_bytes(), b":", event.as_bytes(), b":", body].concat(),
    ))
}

pub fn business_key(event: &Event) -> String {
    let identity = if event.provider == "generic" {
        json!([
            event
                .subject_id
                .as_ref()
                .or(event.release_id.as_ref())
                .or(event.tag.as_ref())
                .unwrap_or(&event.reference),
            event.pr_number,
            event.revision,
            event.action,
            event.before,
            event.after,
            event.commit_sha
        ])
    } else {
        match event.event.as_str() {
            "push" => json!([event.reference, event.before, event.after, event.action]),
            "tag" => json!([
                event.tag,
                if event.action == "deleted" {
                    "deleted"
                } else {
                    "target"
                },
                event
                    .commit_sha
                    .as_ref()
                    .or(event.after.as_ref())
                    .or(event.before.as_ref())
            ]),
            "pr" => json!([
                event.pr_number,
                event.action,
                event.before,
                event.after,
                event.commit_sha,
                event.source_branch,
                event.target_branch,
                event.labels,
                event.draft,
                event.merged,
                event.revision
            ]),
            "release" => json!([event.release_id.as_ref().or(event.subject_id.as_ref())]),
            _ => json!([event.subject_id, event.revision, event.action]),
        }
    };
    crate::crypto::hash(
        serde_json::to_vec(&json!([
            event.provider,
            event.repository_url,
            event.repository_id,
            event.event,
            identity
        ]))
        .expect("event identity serializes"),
    )
}

pub fn normalize(
    provider: &str,
    headers: &BTreeMap<String, String>,
    body: &[u8],
) -> Result<Event, String> {
    if body.len() > MAX_BODY_BYTES {
        return Err("body_too_large".into());
    }
    let value: Value = serde_json::from_slice(body).map_err(|_| "invalid_json")?;
    if !value.is_object() {
        return Err("invalid_event".into());
    }
    let mut event = match provider {
        "github" => github(headers, &value)?,
        "gitlab" => gitlab(headers, &value)?,
        "generic" => {
            let mut event: Event =
                serde_json::from_value(value.clone()).map_err(|_| "invalid_event")?;
            if !event.provider.is_empty() && event.provider != "generic" {
                return Err("provider_mismatch".into());
            }
            event.labels_complete = value["labels"].is_array();
            if event.commit_sha.is_none() && !(event.event == "pr" && event.action == "merged") {
                event.commit_sha = if event.action == "deleted" {
                    event.before.clone()
                } else {
                    event.after.clone()
                };
            }
            event
        }
        _ => return Err("unsupported_provider".into()),
    };
    event.provider = provider.into();
    validate_event(&mut event)?;
    Ok(event)
}

fn github(headers: &BTreeMap<String, String>, value: &Value) -> Result<Event, String> {
    let kind = headers
        .get("x-github-event")
        .ok_or("missing_event_header")?;
    let repository = &value["repository"];
    let mut event = Event {
        repository_url: repository_url(repository, &["clone_url", "html_url"])?,
        repository_id: scalar_id(&repository["id"]),
        ..Event::default()
    };
    match kind.as_str() {
        "push" => {
            ensure_absent(value, &["pull_request", "release", "ref_type"])?;
            event.reference = required(value, "ref")?;
            event.before = oid(&value["before"])?;
            event.after = oid(&value["after"])?;
            if !value["before"].is_string() || !value["after"].is_string() {
                return Err("missing_commit".into());
            }
            event.event = if event.reference.starts_with("refs/tags/") {
                "tag"
            } else {
                "push"
            }
            .into();
            event.action = update_action(&event.before, &event.after)?.into();
            if optional_bool(value, "deleted")?
                .is_some_and(|deleted| deleted != (event.action == "deleted"))
                || optional_bool(value, "created")?
                    .is_some_and(|created| created != (event.action == "created"))
            {
                return Err("event_structure_mismatch".into());
            }
            event.commit_sha = event.after.clone().or(event.before.clone());
            set_ref_parts(&mut event)?;
            let (paths, complete) = commit_paths(value, None, 2048)?;
            event.paths = paths;
            let forced = optional_bool(value, "forced")?;
            event.paths_complete = complete && event.action == "updated" && forced == Some(false);
        }
        "create" | "delete" => {
            ensure_absent(value, &["pull_request", "release", "before", "after"])?;
            let reference = required(value, "ref")?;
            let prefix = match value["ref_type"].as_str() {
                Some("tag") => {
                    event.event = "tag".into();
                    "refs/tags/"
                }
                Some("branch") => {
                    event.event = "push".into();
                    "refs/heads/"
                }
                _ => return Err("event_structure_mismatch".into()),
            };
            event.reference = format!("{prefix}{reference}");
            event.action = if kind == "create" {
                "created"
            } else {
                "deleted"
            }
            .into();
            set_ref_parts(&mut event)?;
        }
        "pull_request" => {
            ensure_absent(value, &["release", "ref"])?;
            let pr = &value["pull_request"];
            if !pr.is_object() || !pr["head"].is_object() || !pr["base"].is_object() {
                return Err("event_structure_mismatch".into());
            }
            event.event = "pr".into();
            event.action = required(value, "action")?;
            event.pr_number = Some(
                value["number"]
                    .as_u64()
                    .filter(|n| *n > 0)
                    .ok_or("missing_pr_number")?,
            );
            event.merged = optional_bool(pr, "merged")?;
            if event.action == "closed" && event.merged == Some(true) {
                event.action = "merged".into();
            }
            event.after = oid(&pr["head"]["sha"])?;
            event.before = oid(&pr["base"]["sha"])?;
            event.commit_sha = if event.action == "merged" {
                oid(&pr["merge_commit_sha"])?
            } else {
                event.after.clone()
            };
            event.reference = event.commit_sha.clone().unwrap_or_default();
            event.source_branch = Some(required(&pr["head"], "ref")?);
            event.target_branch = Some(required(&pr["base"], "ref")?);
            event.source_repository_url =
                optional_repository_url(&pr["head"]["repo"], &["clone_url", "html_url"])?;
            event.draft = optional_bool(pr, "draft")?;
            event.labels = label_names(&pr["labels"], "name")?;
            event.labels_complete = pr["labels"].is_array();
            event.subject_id = scalar_id(&pr["id"]);
            event.revision = optional_string(pr, "updated_at")?;
        }
        "release" => {
            ensure_absent(value, &["pull_request", "ref", "before", "after"])?;
            let release = &value["release"];
            if !release.is_object() {
                return Err("event_structure_mismatch".into());
            }
            event.event = "release".into();
            event.action = required(value, "action")?;
            event.release_id = Some(scalar_id(&release["id"]).ok_or("missing_release_id")?);
            event.tag = Some(required(release, "tag_name")?);
            event.reference = format!("refs/tags/{}", event.tag.as_deref().unwrap_or_default());
            event.draft = optional_bool(release, "draft")?;
            event.prerelease = optional_bool(release, "prerelease")?;
            event.revision = optional_string(release, "updated_at")?;
        }
        "ping" => {
            if !value["hook"].is_object() || scalar_id(&value["hook_id"]).is_none() {
                return Err("event_structure_mismatch".into());
            }
            event.event = "ping".into();
            event.action = "ping".into();
            event.subject_id = scalar_id(&value["hook_id"]);
        }
        _ => return Err("unsupported_event".into()),
    }
    Ok(event)
}

fn gitlab(headers: &BTreeMap<String, String>, value: &Value) -> Result<Event, String> {
    let kind = headers
        .get("x-gitlab-event")
        .ok_or("missing_event_header")?;
    let expected = match kind.as_str() {
        "Push Hook" => "push",
        "Tag Push Hook" => "tag_push",
        "Merge Request Hook" => "merge_request",
        "Release Hook" => "release",
        _ => return Err("unsupported_event".into()),
    };
    if value["object_kind"] != expected {
        return Err("event_structure_mismatch".into());
    }
    let repository = &value["project"];
    let mut event = Event {
        repository_url: repository_url(repository, &["git_http_url", "http_url", "web_url"])?,
        repository_id: scalar_id(&repository["id"]),
        ..Event::default()
    };
    match expected {
        "push" | "tag_push" => {
            event.event = if expected == "push" { "push" } else { "tag" }.into();
            event.reference = required(value, "ref")?;
            event.before = oid(&value["before"])?;
            event.after = oid(&value["after"])?;
            if !value["before"].is_string() || !value["after"].is_string() {
                return Err("missing_commit".into());
            }
            event.action = update_action(&event.before, &event.after)?.into();
            event.commit_sha = event.after.clone().or(event.before.clone());
            set_ref_parts(&mut event)?;
            let (paths, complete) = commit_paths(value, Some("total_commits_count"), 20)?;
            event.paths = paths;
            event.paths_complete = complete && event.event == "push" && event.action == "updated";
        }
        "merge_request" => {
            let mr = &value["object_attributes"];
            event.event = "pr".into();
            let action = required(mr, "action")?;
            event.before = oid(&mr["oldrev"])?;
            event.after = oid(&mr["last_commit"]["id"])?;
            event.action = match action.as_str() {
                "open" => "opened",
                "reopen" => "reopened",
                "close" => "closed",
                "merge" => "merged",
                "update" if event.before.is_some() && event.before != event.after => "synchronize",
                "update"
                    if value["changes"]["draft"]["previous"] == true
                        && value["changes"]["draft"]["current"] == false =>
                {
                    "ready_for_review"
                }
                "update" => "edited",
                other => other,
            }
            .into();
            event.pr_number = Some(
                mr["iid"]
                    .as_u64()
                    .filter(|n| *n > 0)
                    .ok_or("missing_pr_number")?,
            );
            event.merged = match mr["state"].as_str() {
                Some("merged") => Some(true),
                Some("opened" | "closed" | "locked") => Some(false),
                _ => None,
            };
            if event.action == "merged" {
                event.merged = Some(true);
            }
            event.commit_sha = if event.action == "merged" {
                oid(&mr["merge_commit_sha"])?
            } else {
                event.after.clone()
            };
            event.reference = event.commit_sha.clone().unwrap_or_default();
            event.source_branch = Some(required(mr, "source_branch")?);
            event.target_branch = Some(required(mr, "target_branch")?);
            event.source_repository_url =
                optional_repository_url(&mr["source"], &["git_http_url", "http_url", "web_url"])?;
            event.draft = optional_bool(mr, "draft")?.or(optional_bool(mr, "work_in_progress")?);
            let labels = if value["labels"].is_array() {
                &value["labels"]
            } else {
                &mr["labels"]
            };
            event.labels = label_names(labels, "title")?;
            event.labels_complete = labels.is_array();
            event.subject_id = scalar_id(&mr["id"]);
            event.revision = optional_string(mr, "updated_at")?;
        }
        "release" => {
            event.event = "release".into();
            event.action = match required(value, "action")?.as_str() {
                "create" => "created",
                "update" => "edited",
                "delete" => "deleted",
                _ => return Err("unsupported_action".into()),
            }
            .into();
            event.release_id = Some(scalar_id(&value["id"]).ok_or("missing_release_id")?);
            event.tag = Some(required(value, "tag")?);
            event.reference = format!("refs/tags/{}", event.tag.as_deref().unwrap_or_default());
            event.commit_sha = oid(&value["commit"]["id"])?;
            event.draft = optional_bool(value, "draft")?;
            event.prerelease = optional_bool(value, "prerelease")?;
            event.revision = optional_string(value, "released_at")?;
        }
        _ => unreachable!(),
    }
    Ok(event)
}

pub(crate) fn validate_event(event: &mut Event) -> Result<(), String> {
    if !matches!(
        event.event.as_str(),
        "push" | "pr" | "tag" | "release" | "ping"
    ) || !valid_text(&event.repository_url)
        || !valid_text(&event.action)
    {
        return Err("invalid_event".into());
    }
    crate::source::validate_repository(&event.repository_url).map_err(|_| "invalid_repository")?;
    if let Some(repository) = &event.source_repository_url {
        crate::source::validate_repository(repository).map_err(|_| "invalid_source_repository")?;
    }
    for field in [&mut event.before, &mut event.after, &mut event.commit_sha] {
        if let Some(value) = field {
            *field = oid(&Value::String(value.clone()))?;
        }
    }
    for field in [
        event.repository_id.as_ref(),
        event.source_repository_url.as_ref(),
        event.tag.as_ref(),
        event.release_id.as_ref(),
        event.source_branch.as_ref(),
        event.target_branch.as_ref(),
        event.subject_id.as_ref(),
        event.revision.as_ref(),
    ]
    .into_iter()
    .flatten()
    {
        if !valid_text(field) {
            return Err("invalid_event_field".into());
        }
    }
    if event.reference.is_empty() {
        if matches!(event.event.as_str(), "tag" | "release") && event.tag.is_some() {
            event.reference = format!("refs/tags/{}", event.tag.as_deref().unwrap_or_default());
        } else if let Some(commit) = &event.commit_sha {
            event.reference = commit.clone();
        } else if event.event == "push" {
            return Err("invalid_event_field".into());
        }
    } else if event.reference.len() > MAX_FIELD_BYTES
        || event.reference.chars().any(char::is_control)
    {
        return Err("invalid_event_field".into());
    }
    for values in [&mut event.labels, &mut event.paths] {
        if values.len() > MAX_ITEMS || values.iter().any(|value| !valid_text(value)) {
            return Err("invalid_event_array".into());
        }
        values.sort();
        values.dedup();
    }
    if event.paths.iter().any(|path| {
        path.starts_with('/') || path.split('/').any(|part| part == "..") || path.contains('\\')
    }) {
        return Err("invalid_event_path".into());
    }
    if event.provider == "generic" {
        if event.event == "push" || event.event == "tag" {
            set_ref_parts(event)?;
        }
        if event.event == "release"
            && (event.tag.is_none() || event.release_id.is_none() && event.subject_id.is_none())
        {
            return Err("missing_release_identity".into());
        }
        if event.event == "pr" && event.pr_number.is_none() {
            return Err("missing_pr_number".into());
        }
    }
    Ok(())
}

fn valid_text(value: &str) -> bool {
    !value.is_empty() && value.len() <= MAX_FIELD_BYTES && !value.chars().any(char::is_control)
}

fn required(value: &Value, key: &str) -> Result<String, String> {
    value[key]
        .as_str()
        .filter(|text| valid_text(text))
        .map(str::to_owned)
        .ok_or_else(|| format!("invalid_field:{key}"))
}

fn optional_string(value: &Value, key: &str) -> Result<Option<String>, String> {
    if value[key].is_null() {
        Ok(None)
    } else {
        required(value, key).map(Some)
    }
}

fn optional_bool(value: &Value, key: &str) -> Result<Option<bool>, String> {
    match &value[key] {
        Value::Null => Ok(None),
        Value::Bool(value) => Ok(Some(*value)),
        _ => Err(format!("invalid_field:{key}")),
    }
}

fn scalar_id(value: &Value) -> Option<String> {
    match value {
        Value::String(value) if valid_text(value) => Some(value.clone()),
        Value::Number(value) if value.as_u64().is_some() => Some(value.to_string()),
        _ => None,
    }
}

fn oid(value: &Value) -> Result<Option<String>, String> {
    if value.is_null() {
        return Ok(None);
    }
    let value = value.as_str().ok_or("invalid_commit")?;
    if !matches!(value.len(), 40 | 64) || !value.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err("invalid_commit".into());
    }
    Ok((!value.bytes().all(|byte| byte == b'0')).then(|| value.to_ascii_lowercase()))
}

fn update_action(before: &Option<String>, after: &Option<String>) -> Result<&'static str, String> {
    match (before, after) {
        (None, Some(_)) => Ok("created"),
        (Some(_), None) => Ok("deleted"),
        (Some(_), Some(_)) => Ok("updated"),
        _ => Err("missing_commit".into()),
    }
}

fn set_ref_parts(event: &mut Event) -> Result<(), String> {
    let prefix = if event.event == "tag" {
        "refs/tags/"
    } else {
        "refs/heads/"
    };
    let name = event
        .reference
        .strip_prefix(prefix)
        .filter(|name| valid_text(name))
        .ok_or("invalid_ref")?;
    if event.event == "tag" {
        event.tag = Some(name.into());
    } else {
        event.source_branch = Some(name.into());
    }
    Ok(())
}

fn repository_url(value: &Value, keys: &[&str]) -> Result<String, String> {
    for key in keys {
        if value[*key].is_string() {
            return required(value, key);
        }
    }
    Err("missing_repository".into())
}

fn optional_repository_url(value: &Value, keys: &[&str]) -> Result<Option<String>, String> {
    if value.is_null() {
        return Ok(None);
    }
    for key in keys {
        if value[*key].is_string() {
            return required(value, key).map(Some);
        }
    }
    Ok(None)
}

fn ensure_absent(value: &Value, keys: &[&str]) -> Result<(), String> {
    if keys.iter().any(|key| value.get(*key).is_some()) {
        Err("event_structure_mismatch".into())
    } else {
        Ok(())
    }
}

fn label_names(value: &Value, key: &str) -> Result<Vec<String>, String> {
    if value.is_null() {
        return Ok(Vec::new());
    }
    let labels = value.as_array().ok_or("invalid_labels")?;
    if labels.len() > MAX_ITEMS {
        return Err("invalid_labels".into());
    }
    labels.iter().map(|label| required(label, key)).collect()
}

fn commit_paths(
    value: &Value,
    count_key: Option<&str>,
    limit: usize,
) -> Result<(Vec<String>, bool), String> {
    let Some(commits) = value["commits"].as_array() else {
        return Ok((Vec::new(), false));
    };
    if commits.len() > MAX_ITEMS {
        return Err("too_many_commits".into());
    }
    let mut complete = match count_key {
        Some(key) => value[key]
            .as_u64()
            .is_some_and(|count| count == commits.len() as u64 && commits.len() <= limit),
        None => commits.len() < limit,
    };
    let mut paths = Vec::new();
    for commit in commits {
        for key in ["added", "modified", "removed"] {
            let Some(items) = commit[key].as_array() else {
                complete = false;
                continue;
            };
            if items.len() > MAX_ITEMS {
                return Err("too_many_paths".into());
            }
            for path in items {
                paths.push(
                    path.as_str()
                        .filter(|path| valid_text(path))
                        .ok_or("invalid_path")?
                        .into(),
                );
                if paths.len() > MAX_ITEMS {
                    return Err("too_many_paths".into());
                }
            }
        }
    }
    Ok((paths, complete))
}
