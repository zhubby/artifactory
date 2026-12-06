//! [INPUT]: 依赖固定清单及来源校验。
//! [OUTPUT]: 验证清单摘要、路径校验及 Git 凭据来源。
//! [POS]: 共享数据边界的回归测试。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use artifactory_source_checkout::{
    SourceManifest, SourceRepository, credential_origin, repository_credential_origin,
    resolve_submodule, same_origin, validate_repository,
};
fn repository() -> SourceRepository {
    SourceRepository {
        path: String::new(),
        upstream_url: "https://git.example/team/root.git".into(),
        commit_sha: "a".repeat(40),
        tags: Default::default(),
        lfs_objects: Vec::new(),
    }
}

#[test]
fn git_credentials_match_server_transport_and_port() {
    let same_https = credential_origin("https", "https://GIT.example:443/").unwrap();
    assert_eq!(same_https, "https://git.example");
    assert_eq!(
        repository_credential_origin("https://git.example/team/repo.git").as_deref(),
        Some(same_https.as_str()),
    );
    assert_ne!(
        repository_credential_origin("https://git.example:8443/team/repo.git").as_deref(),
        Some(same_https.as_str()),
    );
    assert_eq!(
        repository_credential_origin("http://git.example/team/repo.git"),
        None
    );
    let ssh = credential_origin("ssh", "ssh://git@GIT.example").unwrap();
    assert_eq!(ssh, "ssh://git.example:22");
    assert_eq!(
        repository_credential_origin("git@git.example:team/repo.git").as_deref(),
        Some(ssh.as_str()),
    );
    assert_ne!(
        repository_credential_origin("ssh://git@git.example:2222/team/repo.git").as_deref(),
        Some(ssh.as_str()),
    );
    for address in [
        "https://git.example/org",
        "https://git.example?opt=x",
        "https://git@git.example",
    ] {
        assert!(credential_origin("https", address).is_err());
    }
    assert!(credential_origin("https", "http://git.example").is_err());
}
#[test]
fn tampered_manifest_and_duplicate_paths_are_rejected() {
    let mut manifest = SourceManifest::new(uuid::Uuid::new_v4(), vec![repository()]).unwrap();
    manifest.repositories[0].commit_sha = "b".repeat(40);
    assert!(manifest.validate().is_err());
    assert!(SourceManifest::new(uuid::Uuid::new_v4(), vec![repository(), repository()]).is_err());
}
#[test]
fn unsafe_urls_and_cross_origin_credentials_are_rejected() {
    for url in [
        "file:///tmp/repo",
        "ext::command",
        "https://user:secret@git.example/repo",
        "https://git.example/repo?token=x",
    ] {
        assert!(validate_repository(url).is_err(), "{url}");
    }
    assert!(validate_repository("http://git.example/team/repo.git").is_ok());
    let child = resolve_submodule("https://git.example/team/root.git", "../child.git").unwrap();
    assert_eq!(child, "https://git.example/team/child.git");
    assert!(same_origin("https://git.example/root.git", &child));
    assert!(!same_origin(
        "https://git.example/root.git",
        "http://git.example/root.git"
    ));
    assert!(!same_origin(
        "https://git.example/root.git",
        "https://other.example/root.git"
    ));
}
