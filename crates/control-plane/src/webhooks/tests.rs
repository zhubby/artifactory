//! [INPUT]: 依赖纯 Webhook 适配、签名与规则匹配接口。
//! [OUTPUT]: 验证认证、事件映射、条件和确定性身份。
//! [POS]: 与生产代码同模块运行的协议边界回归用例。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{matching, providers};
use crate::{store::ReleaseBuildInput, webhooks::types::*};
use base64::{Engine, engine::general_purpose::STANDARD};
use hmac::{Hmac, Mac};
use serde_json::json;
use sha2::Sha256;
use std::collections::BTreeMap;
use uuid::Uuid;

const SHA_A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const SHA_B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

fn headers(items: &[(&str, &str)]) -> BTreeMap<String, String> {
    items
        .iter()
        .map(|(name, value)| ((*name).into(), (*value).into()))
        .collect()
}

fn release_build(reference: &str) -> ReleaseBuildInput {
    ReleaseBuildInput {
        reference: reference.into(),
        goal: "build".into(),
        target_requirements: json!([]),
        targets: vec!["linux".into()],
        parameters: json!({}),
    }
}

fn rule(event: &str, action: &str) -> TriggerRule {
    TriggerRule {
        id: Uuid::new_v4(),
        name: "release trigger".into(),
        enabled: true,
        event: event.into(),
        actions: vec![action.into()],
        conditions: Conditions::default(),
        version: VersionStrategy {
            mode: "fixed".into(),
            value: "1.2.3".into(),
            prefix: None,
        },
        build: release_build(SHA_A),
    }
}

#[test]
fn github_signature_covers_the_original_body() {
    let secret = b"github-secret";
    let body = br#"{"zen":"Keep it logically awesome."}"#;
    let mut mac = Hmac::<Sha256>::new_from_slice(secret).unwrap();
    mac.update(body);
    let signature = hex::encode(mac.finalize().into_bytes());
    let signed_headers = headers(&[("x-hub-signature-256", &format!("sha256={signature}"))]);
    assert!(providers::verify("github", secret, &signed_headers, body));
    assert!(!providers::verify("github", secret, &signed_headers, b"{}"));
    assert!(!providers::verify("github", secret, &headers(&[]), body));
}

#[test]
fn gitlab_secret_token_uses_constant_time_tag_check() {
    let secret = b"gitlab-secret";
    assert!(providers::verify(
        "gitlab",
        secret,
        &headers(&[("x-gitlab-token", "gitlab-secret")]),
        b"{}"
    ));
    assert!(!providers::verify(
        "gitlab",
        secret,
        &headers(&[("x-gitlab-token", "other")]),
        b"{}"
    ));
}

#[test]
fn standard_webhooks_signature_checks_id_time_and_body() {
    let raw_key = b"generic-secret";
    let key = format!("whsec_{}", STANDARD.encode(raw_key));
    let body = b"{\"event\":\"push\"}";
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs();
    let id = "msg_123";
    let timestamp = now.to_string();
    let mut mac = Hmac::<Sha256>::new_from_slice(raw_key).unwrap();
    mac.update(format!("{id}.{timestamp}.").as_bytes());
    mac.update(body);
    let signature = STANDARD.encode(mac.finalize().into_bytes());
    let signed_headers = headers(&[
        ("webhook-id", id),
        ("webhook-timestamp", &timestamp),
        ("webhook-signature", &format!("v1,{signature}")),
    ]);
    assert!(providers::verify(
        "generic",
        key.as_bytes(),
        &signed_headers,
        body
    ));
    assert!(!providers::verify(
        "generic",
        key.as_bytes(),
        &signed_headers,
        b"tampered"
    ));
    assert!(!providers::verify(
        "generic",
        key.as_bytes(),
        &headers(&[]),
        body
    ));
    assert!(providers::verify(
        "gitlab",
        key.as_bytes(),
        &signed_headers,
        body
    ));
    assert!(!providers::verify(
        "gitlab",
        key.as_bytes(),
        &headers(&[("x-gitlab-token", &key)]),
        body
    ));
}

#[test]
fn github_push_and_pull_request_normalize_four_event_families() {
    let push = json!({
        "repository":{"id":7,"clone_url":"https://github.com/acme/app.git"},
        "ref":"refs/heads/main","before":SHA_A,"after":SHA_B,"created":false,
        "deleted":false,"forced":false,"commits":[{"added":[],"modified":["src/lib.rs"],"removed":[]}],
        "size":1
    });
    let event = providers::normalize(
        "github",
        &headers(&[("x-github-event", "push")]),
        &serde_json::to_vec(&push).unwrap(),
    )
    .unwrap();
    assert_eq!(event.event, "push");
    assert_eq!(event.action, "updated");
    assert_eq!(event.commit_sha.as_deref(), Some(SHA_B));
    assert!(event.paths_complete);

    let pr = json!({
        "repository":{"id":7,"clone_url":"https://github.com/acme/app.git"},"action":"closed","number":5,
        "pull_request":{"id":9,"merged":true,"merge_commit_sha":SHA_B,"updated_at":"2026-12-10T10:00:00Z",
          "head":{"sha":SHA_A,"ref":"feature/x","repo":{"clone_url":"https://github.com/fork/app.git"}},
          "base":{"sha":SHA_B,"ref":"main","repo":{"clone_url":"https://github.com/acme/app.git"}},"labels":[],"draft":false}
    });
    let event = providers::normalize(
        "github",
        &headers(&[("x-github-event", "pull_request")]),
        &serde_json::to_vec(&pr).unwrap(),
    )
    .unwrap();
    assert_eq!(event.event, "pr");
    assert_eq!(event.action, "merged");
    assert_eq!(event.commit_sha.as_deref(), Some(SHA_B));
    assert_eq!(
        event.source_repository_url.as_deref(),
        Some("https://github.com/fork/app.git")
    );
}

#[test]
fn github_tag_push_and_release_keep_tag_identity_without_pin_claim() {
    let tag = json!({
        "repository":{"id":7,"clone_url":"https://github.com/acme/app.git"},
        "ref":"refs/tags/v1.2.3","before":"0000000000000000000000000000000000000000","after":SHA_B,
        "created":true,"deleted":false,"forced":false,"commits":[],"size":0
    });
    let event = providers::normalize(
        "github",
        &headers(&[("x-github-event", "push")]),
        &serde_json::to_vec(&tag).unwrap(),
    )
    .unwrap();
    assert_eq!(event.event, "tag");
    assert_eq!(event.tag.as_deref(), Some("v1.2.3"));

    let release = json!({
        "repository":{"id":7,"clone_url":"https://github.com/acme/app.git"},"action":"published",
        "release":{"id":12,"tag_name":"v1.2.3","draft":false,"prerelease":false,"target_commitish":"main"}
    });
    let event = providers::normalize(
        "github",
        &headers(&[("x-github-event", "release")]),
        &serde_json::to_vec(&release).unwrap(),
    )
    .unwrap();
    assert_eq!(event.event, "release");
    assert_eq!(event.commit_sha, None);
    assert_eq!(event.reference, "refs/tags/v1.2.3");
}

#[test]
fn github_ping_is_accepted_but_payload_mismatch_is_rejected() {
    let ping = json!({"repository":{"id":7,"clone_url":"https://github.com/acme/app.git"},"hook":{"id":1},"hook_id":1});
    let event = providers::normalize(
        "github",
        &headers(&[("x-github-event", "ping")]),
        &serde_json::to_vec(&ping).unwrap(),
    )
    .unwrap();
    assert_eq!(event.event, "ping");
    assert!(
        providers::normalize(
            "github",
            &headers(&[("x-github-event", "release")]),
            &serde_json::to_vec(&ping).unwrap()
        )
        .is_err()
    );
}

#[test]
fn gitlab_push_merge_request_tag_and_release_normalize() {
    let project = json!({"id":7,"git_http_url":"https://gitlab.example/acme/app.git"});
    let push = json!({"object_kind":"push","project":project,"ref":"refs/heads/main","before":SHA_A,"after":SHA_B,
        "total_commits_count":1,"commits":[{"added":[],"modified":["src/lib.rs"],"removed":[]} ]});
    let event = providers::normalize(
        "gitlab",
        &headers(&[("x-gitlab-event", "Push Hook")]),
        &serde_json::to_vec(&push).unwrap(),
    )
    .unwrap();
    assert_eq!(event.event, "push");

    let mr = json!({"object_kind":"merge_request","project":project,"changes":{},
        "object_attributes":{"action":"merge","iid":4,"id":41,"state":"merged","oldrev":SHA_A,
          "last_commit":{"id":SHA_B},"merge_commit_sha":SHA_B,"source_branch":"feature","target_branch":"main",
          "source":{"git_http_url":"https://gitlab.example/fork/app.git"},"labels":[],"draft":false}});
    let event = providers::normalize(
        "gitlab",
        &headers(&[("x-gitlab-event", "Merge Request Hook")]),
        &serde_json::to_vec(&mr).unwrap(),
    )
    .unwrap();
    assert_eq!(event.event, "pr");
    assert_eq!(event.action, "merged");
    assert_eq!(event.commit_sha.as_deref(), Some(SHA_B));

    let tag = json!({"object_kind":"tag_push","project":project,"ref":"refs/tags/v1.2.3","before":"0000000000000000000000000000000000000000","after":SHA_B,"commits":[],"total_commits_count":0});
    let event = providers::normalize(
        "gitlab",
        &headers(&[("x-gitlab-event", "Tag Push Hook")]),
        &serde_json::to_vec(&tag).unwrap(),
    )
    .unwrap();
    assert_eq!(event.event, "tag");

    let release = json!({"object_kind":"release","project":project,"id":22,"action":"create","tag":"v1.2.3","commit":{"id":SHA_B}});
    let event = providers::normalize(
        "gitlab",
        &headers(&[("x-gitlab-event", "Release Hook")]),
        &serde_json::to_vec(&release).unwrap(),
    )
    .unwrap();
    assert_eq!(event.event, "release");
    assert_eq!(event.action, "created");
}

#[test]
fn gitlab_and_github_reject_malformed_commits_and_event_headers() {
    let push = json!({"repository":{"id":7,"clone_url":"https://github.com/acme/app.git"},"ref":"refs/heads/main","before":SHA_A,"after":"bad"});
    assert!(
        providers::normalize(
            "github",
            &headers(&[("x-github-event", "push")]),
            &serde_json::to_vec(&push).unwrap()
        )
        .is_err()
    );
    let push = json!({"object_kind":"merge_request","project":{"id":7,"git_http_url":"https://gitlab.example/a/b"}});
    assert!(
        providers::normalize(
            "gitlab",
            &headers(&[("x-gitlab-event", "Push Hook")]),
            &serde_json::to_vec(&push).unwrap()
        )
        .is_err()
    );
    assert!(providers::normalize("github", &headers(&[]), b"{}").is_err());
}

#[test]
fn generic_event_accepts_canonical_payload_and_checks_identity() {
    let event = Event {
        provider: "generic".into(),
        repository_url: "https://git.example/acme/app.git".into(),
        repository_id: Some("app-7".into()),
        event: "release".into(),
        action: "published".into(),
        reference: "refs/tags/v1.2.3".into(),
        tag: Some("v1.2.3".into()),
        release_id: Some("rel-7".into()),
        commit_sha: Some(SHA_B.into()),
        ..Event::default()
    };
    let value = serde_json::to_vec(&event).unwrap();
    assert_eq!(
        providers::normalize("generic", &headers(&[]), &value)
            .unwrap()
            .event,
        "release"
    );
    let mismatch = br#"{"provider":"github","event":"push"}"#;
    assert_eq!(
        providers::normalize("generic", &headers(&[]), mismatch).unwrap_err(),
        "provider_mismatch"
    );
}

#[test]
fn scalar_conditions_and_globs_preserve_slash_semantics() {
    let mut rule = rule("push", "updated");
    rule.conditions.branches = vec!["release/**".into()];
    let event = Event {
        event: "push".into(),
        action: "updated".into(),
        reference: "refs/heads/release/1.x".into(),
        commit_sha: Some(SHA_B.into()),
        ..Event::default()
    };
    let result = matching::evaluate(&rule, &event);
    assert!(result.matched, "{}", result.reason);
    rule.conditions.branches = vec!["release*".into()];
    assert_eq!(
        matching::evaluate(&rule, &event).reason,
        "condition_mismatch"
    );
    rule.conditions.branches = vec!["release/?.x".into()];
    assert!(matching::evaluate(&rule, &event).matched);
}

#[test]
fn path_incomplete_can_prove_include_but_not_exclusion() {
    let mut rule = rule("push", "updated");
    rule.conditions.paths = vec!["src/**/*.rs".into()];
    let event = Event {
        event: "push".into(),
        action: "updated".into(),
        commit_sha: Some(SHA_B.into()),
        paths: vec!["src/lib.rs".into()],
        paths_complete: false,
        ..Event::default()
    };
    assert!(matching::evaluate(&rule, &event).matched);
    rule.conditions.exclude_paths = vec!["vendor/**".into()];
    assert_eq!(
        matching::evaluate(&rule, &event).reason,
        "condition_unknown"
    );
    rule.conditions.exclude_paths.clear();
    let absent = Event {
        paths: vec!["docs/readme.md".into()],
        ..event.clone()
    };
    assert_eq!(
        matching::evaluate(&rule, &absent).reason,
        "condition_unknown"
    );
}

#[test]
fn labels_require_completeness_to_prove_absence() {
    let mut rule = rule("pr", "opened");
    rule.conditions.labels_any = vec!["build".into()];
    let event = Event {
        event: "pr".into(),
        action: "opened".into(),
        commit_sha: Some(SHA_B.into()),
        labels: vec!["build".into()],
        labels_complete: false,
        ..Event::default()
    };
    assert!(matching::evaluate(&rule, &event).matched);
    let event = Event {
        labels: vec![],
        ..event
    };
    assert_eq!(
        matching::evaluate(&rule, &event).reason,
        "condition_unknown"
    );
}

#[test]
fn version_modes_resolve_prefix_template_and_invalid_semver() {
    let event = Event {
        event: "release".into(),
        action: "published".into(),
        tag: Some("v1.2.3".into()),
        commit_sha: Some(SHA_B.into()),
        pr_number: Some(7),
        ..Event::default()
    };
    let mut rule = rule("release", "published");
    rule.version = VersionStrategy {
        mode: "event".into(),
        value: "tag".into(),
        prefix: Some("v".into()),
    };
    assert_eq!(
        matching::evaluate(&rule, &event).version.as_deref(),
        Some("1.2.3")
    );
    rule.version = VersionStrategy {
        mode: "template".into(),
        value: "1.2.3-pr.{pr_number}.g{commit_sha}".into(),
        prefix: None,
    };
    assert!(matching::evaluate(&rule, &event).matched);
    rule.version.value = "01.2.3-pr.{pr_number}".into();
    assert_eq!(matching::evaluate(&rule, &event).reason, "version_invalid");
    rule.version = VersionStrategy {
        mode: "template".into(),
        value: "1.2.3-{unknown}".into(),
        prefix: None,
    };
    assert_eq!(matching::evaluate(&rule, &event).reason, "rule_invalid");
}

#[test]
fn tag_push_and_create_share_business_identity() {
    let first = Event {
        provider: "github".into(),
        repository_url: "https://github.com/acme/app.git".into(),
        event: "tag".into(),
        action: "created".into(),
        reference: "refs/tags/v1.2.3".into(),
        tag: Some("v1.2.3".into()),
        after: Some(SHA_B.into()),
        commit_sha: Some(SHA_B.into()),
        ..Event::default()
    };
    let second = Event {
        action: "created".into(),
        ..first.clone()
    };
    assert_eq!(
        providers::business_key(&first),
        providers::business_key(&second)
    );
    assert_ne!(
        providers::business_key(&first),
        providers::business_key(&Event {
            after: Some(SHA_A.into()),
            commit_sha: Some(SHA_A.into()),
            ..second
        })
    );
}

#[test]
fn delivery_id_is_stable_and_fallback_is_bounded_to_supported_providers() {
    let first = headers(&[
        ("x-github-delivery", "delivery-1"),
        ("x-github-event", "push"),
    ]);
    let second = headers(&[
        ("x-github-delivery", "delivery-1"),
        ("x-github-event", "push"),
    ]);
    assert_eq!(
        providers::delivery_key("github", &first, b"a").unwrap(),
        providers::delivery_key("github", &second, b"b").unwrap()
    );
    assert!(providers::delivery_key("generic", &headers(&[]), b"body").is_err());
}

#[test]
fn rule_validation_rejects_unknown_template_tokens() {
    let mut rule = rule("push", "updated");
    rule.version = VersionStrategy {
        mode: "template".into(),
        value: "1.2.3-{repository}".into(),
        prefix: None,
    };
    assert_eq!(
        matching::validate_rule(&rule).unwrap_err(),
        "invalid_template_token"
    );
}

#[test]
fn signed_webhook_checks_rotation_time_and_gitlab_signed_mode() {
    let secret = b"a-standard-webhook-signing-key";
    let body = b"{}";
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs();
    for (time, accepted) in [(now, true), (now - 600, false), (now + 600, false)] {
        let timestamp = time.to_string();
        let mut mac = Hmac::<Sha256>::new_from_slice(secret).unwrap();
        mac.update(format!("msg-rotation.{timestamp}.").as_bytes());
        mac.update(body);
        let signature = format!(
            "v1,invalid v1,{}",
            STANDARD.encode(mac.finalize().into_bytes())
        );
        let signed_headers = headers(&[
            ("webhook-id", "msg-rotation"),
            ("webhook-timestamp", &timestamp),
            ("webhook-signature", &signature),
        ]);
        assert_eq!(
            providers::verify("generic", secret, &signed_headers, body),
            accepted
        );
        assert_eq!(
            providers::verify("gitlab", secret, &signed_headers, body),
            accepted
        );
    }
    let signed_headers = headers(&[
        ("webhook-id", "msg-rotation"),
        ("webhook-timestamp", "invalid"),
        ("webhook-signature", "v1,invalid"),
        ("x-gitlab-token", "a-standard-webhook-signing-key"),
    ]);
    assert!(!providers::verify("gitlab", secret, &signed_headers, body));
}

#[test]
fn gitlab_merge_request_update_distinguishes_source_and_metadata() {
    let mut mr = json!({
        "object_kind":"merge_request",
        "project":{"id":7,"git_http_url":"https://gitlab.example/acme/app.git"},
        "object_attributes":{"action":"update","iid":4,"id":41,"state":"opened",
            "last_commit":{"id":SHA_B},"source_branch":"feature","target_branch":"main",
            "source":{"git_http_url":"https://gitlab.example/acme/app.git"},"labels":[],"draft":false},
        "changes":{"title":{"previous":"before","current":"after"}}
    });
    let request_headers = headers(&[("x-gitlab-event", "Merge Request Hook")]);
    let normalize = |body: &serde_json::Value| {
        providers::normalize(
            "gitlab",
            &request_headers,
            &serde_json::to_vec(body).unwrap(),
        )
        .unwrap()
    };
    assert_eq!(normalize(&mr).action, "edited");
    mr["object_attributes"]["oldrev"] = json!(SHA_A);
    assert_eq!(normalize(&mr).action, "synchronize");
    mr["object_attributes"]
        .as_object_mut()
        .unwrap()
        .remove("oldrev");
    mr["changes"] = json!({"draft":{"previous":true,"current":false}});
    assert_eq!(normalize(&mr).action, "ready_for_review");
}

#[test]
fn deletion_uses_before_or_explicit_source_and_merged_pr_requires_merge_sha() {
    let mut delete_rule = rule("tag", "deleted");
    let mut event = Event {
        event: "tag".into(),
        action: "deleted".into(),
        tag: Some("v1.2.3".into()),
        before: Some(SHA_B.into()),
        ..Event::default()
    };
    assert_eq!(
        matching::evaluate(&delete_rule, &event)
            .reference
            .as_deref(),
        Some(SHA_B)
    );
    event.before = None;
    assert_eq!(
        matching::evaluate(&delete_rule, &event)
            .reference
            .as_deref(),
        Some(SHA_A)
    );
    delete_rule.build.reference.clear();
    assert_eq!(
        matching::evaluate(&delete_rule, &event).reason,
        "source_unavailable"
    );
    let merge_rule = rule("pr", "merged");
    event.event = "pr".into();
    event.action = "merged".into();
    event.after = Some(SHA_B.into());
    assert_eq!(
        matching::evaluate(&merge_rule, &event).reason,
        "source_unavailable"
    );
}

#[test]
fn github_create_and_delete_keep_complete_ref() {
    let body = json!({"repository":{"id":7,"clone_url":"https://github.com/acme/app.git"},
        "ref_type":"tag","ref":"release/1.2.3"});
    for (kind, action) in [("create", "created"), ("delete", "deleted")] {
        let event = providers::normalize(
            "github",
            &headers(&[("x-github-event", kind)]),
            &serde_json::to_vec(&body).unwrap(),
        )
        .unwrap();
        assert_eq!(event.action, action);
        assert_eq!(event.reference, "refs/tags/release/1.2.3");
        assert_eq!(event.commit_sha, None);
    }
}

#[test]
fn generic_event_validates_types_normalizes_sha_and_rejects_unknown_fields() {
    let mut body = json!({"repository_url":"https://git.example/acme/app.git","event":"push",
        "action":"updated","reference":"refs/heads/main","after":SHA_B.to_ascii_uppercase(),"labels":[]});
    let normalized = providers::normalize(
        "generic",
        &headers(&[]),
        &serde_json::to_vec(&body).unwrap(),
    )
    .unwrap();
    assert_eq!(normalized.after.as_deref(), Some(SHA_B));
    assert_eq!(normalized.commit_sha.as_deref(), Some(SHA_B));
    assert!(normalized.labels_complete);
    body["draft"] = json!("false");
    assert!(
        providers::normalize(
            "generic",
            &headers(&[]),
            &serde_json::to_vec(&body).unwrap()
        )
        .is_err()
    );
    body.as_object_mut().unwrap().remove("draft");
    body["unknown"] = json!(true);
    assert!(
        providers::normalize(
            "generic",
            &headers(&[]),
            &serde_json::to_vec(&body).unwrap()
        )
        .is_err()
    );
}

#[test]
fn generic_business_keys_distinguish_commits_pull_requests_and_releases() {
    let mut push = Event {
        provider: "generic".into(),
        repository_url: "https://git.example/acme/app.git".into(),
        event: "push".into(),
        action: "updated".into(),
        reference: "refs/heads/main".into(),
        commit_sha: Some(SHA_A.into()),
        ..Event::default()
    };
    let first = providers::business_key(&push);
    push.commit_sha = Some(SHA_B.into());
    assert_ne!(first, providers::business_key(&push));

    let mut pr = Event {
        provider: "generic".into(),
        repository_url: "https://git.example/acme/app.git".into(),
        event: "pr".into(),
        action: "opened".into(),
        reference: SHA_A.into(),
        commit_sha: Some(SHA_A.into()),
        pr_number: Some(1),
        ..Event::default()
    };
    let first = providers::business_key(&pr);
    pr.pr_number = Some(2);
    assert_ne!(first, providers::business_key(&pr));

    let mut release = Event {
        provider: "generic".into(),
        repository_url: "https://git.example/acme/app.git".into(),
        event: "release".into(),
        action: "published".into(),
        reference: "refs/tags/v1.2.3".into(),
        release_id: Some("release-one".into()),
        ..Event::default()
    };
    let first = providers::business_key(&release);
    release.release_id = Some("release-two".into());
    assert_ne!(first, providers::business_key(&release));
}

#[test]
fn incomplete_commits_do_not_prove_paths_complete() {
    let mut body = json!({"repository":{"id":7,"clone_url":"https://github.com/acme/app.git"},
        "ref":"refs/heads/main","before":SHA_A,"after":SHA_B,"created":false,"deleted":false,
        "forced":false,"commits":[{"message":"missing file arrays"}]});
    let event = providers::normalize(
        "github",
        &headers(&[("x-github-event", "push")]),
        &serde_json::to_vec(&body).unwrap(),
    )
    .unwrap();
    assert!(!event.paths_complete);
    body["forced"] = json!("false");
    assert!(
        providers::normalize(
            "github",
            &headers(&[("x-github-event", "push")]),
            &serde_json::to_vec(&body).unwrap()
        )
        .is_err()
    );
}

#[test]
fn boolean_unknown_and_exclusion_are_combined_with_other_conditions() {
    let mut selected = rule("release", "published");
    selected.conditions.draft = Some(false);
    let mut event = Event {
        event: "release".into(),
        action: "published".into(),
        tag: Some("v1.2.3".into()),
        commit_sha: Some(SHA_B.into()),
        ..Event::default()
    };
    assert_eq!(
        matching::evaluate(&selected, &event).reason,
        "condition_unknown"
    );
    event.draft = Some(false);
    assert!(matching::evaluate(&selected, &event).matched);
    selected.conditions.exclude_tags = vec!["v1.*".into()];
    assert_eq!(
        matching::evaluate(&selected, &event).reason,
        "condition_mismatch"
    );
}

#[test]
fn debug_output_redacts_secrets_and_original_body() {
    let endpoint = EndpointInput {
        provider: "generic".into(),
        repository_url: "https://git.example/a/b".into(),
        repository_id: None,
        enabled: true,
        secret: Some("sensitive-secret".into()),
    };
    assert!(!format!("{endpoint:?}").contains("sensitive-secret"));
    let envelope = Envelope {
        version: 1,
        endpoint_id: Uuid::new_v4(),
        headers: headers(&[("x-gitlab-token", "sensitive-secret")]),
        body_base64: "sensitive-body".into(),
    };
    let debug = format!("{envelope:?}");
    assert!(!debug.contains("sensitive-secret"));
    assert!(!debug.contains("sensitive-body"));
}
