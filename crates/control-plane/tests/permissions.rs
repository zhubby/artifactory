//! [INPUT]: 依赖账户凭据类型和项目角色。
//! [OUTPUT]: 验证个人令牌的项目权限与会话边界。
//! [POS]: 无数据库的权限矩阵回归。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use artifactory_control_plane::auth::{Auth, CredentialKind};
use uuid::Uuid;

#[test]
fn personal_tokens_follow_project_roles_and_preserve_session_boundaries() {
    let project = Uuid::new_v4();
    let actor = Auth::scoped(
        Uuid::new_v4(),
        "operator",
        vec![project],
        CredentialKind::PersonalToken,
    );
    assert!(actor.project(project, "build").is_ok());
    assert!(actor.project(Uuid::new_v4(), "read").is_err());
    assert!(actor.project(project, "release").is_ok());
    assert!(actor.session_role("viewer").is_err());
    let viewer = Auth::scoped(
        Uuid::new_v4(),
        "viewer",
        vec![project],
        CredentialKind::PersonalToken,
    );
    assert!(viewer.project(project, "build").is_err());
    let admin = Auth::scoped(
        Uuid::new_v4(),
        "admin",
        vec![project],
        CredentialKind::PersonalToken,
    );
    assert!(admin.project(project, "admin").is_err());
    let session = Auth::scoped(
        Uuid::new_v4(),
        "admin",
        vec![project],
        CredentialKind::Session,
    );
    assert!(session.project(project, "admin").is_ok());
}
