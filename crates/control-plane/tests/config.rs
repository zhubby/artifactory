//! [INPUT]: 依赖原生与 BuildKit 配方解析器。
//! [OUTPUT]: 验证应用平台、路径和执行器契约。
//! [POS]: 控制平面配方回归入口。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use artifactory_control_plane::recipe::Recipe;

const VALID: &str = r#"
version: 1
targets:
  linux:
    os: linux
    arch: amd64
    steps:
      - name: build
        run: mkdir -p dist && printf hello > dist/app
    artifacts: [dist/app]
"#;

#[test]
fn parses_native_recipe() {
    let recipe = Recipe::parse(VALID).unwrap();
    assert_eq!(recipe.targets["linux"].executor, "native");
    assert_eq!(recipe.targets["linux"].timeout_seconds, 7200);
}

#[test]
fn android_host_requires_arm64_and_keeps_apk_abi_independent() {
    let android = VALID
        .replace("os: linux", "os: android")
        .replace(
            "arch: amd64",
            "arch: arm64\n    application_platform: android\n    android_abi: x86_64",
        )
        .replace("dist/app", "dist/app.apk");
    let recipe = Recipe::parse(&android).unwrap();
    assert_eq!(recipe.targets["linux"].os, "android");
    assert!(Recipe::parse(&android.replace("arch: arm64", "arch: amd64")).is_err());
}

#[test]
fn application_platform_does_not_come_from_host_or_artifact_name() {
    let darwin = VALID.replace("os: linux", "os: darwin");
    assert_eq!(
        Recipe::parse(&darwin).unwrap().targets["linux"].application_platform,
        None
    );
    let ios = darwin.replace("arch: amd64", "arch: arm64\n    application_platform: ios");
    assert_eq!(
        Recipe::parse(&ios).unwrap().targets["linux"]
            .application_platform
            .as_deref(),
        Some("ios")
    );
    assert!(Recipe::parse(&ios.replace("os: darwin", "os: linux")).is_err());
    assert!(
        Recipe::parse(&ios.replace(
            "application_platform: ios",
            "application_platform: simulator"
        ))
        .is_err()
    );
}

#[test]
fn rejects_unknown_fields_and_unsupported_execution() {
    assert!(
        Recipe::parse(&VALID.replace("version: 1", "version: 1\nworkflow: arbitrary")).is_err()
    );
    assert!(
        Recipe::parse(&VALID.replace("os: linux", "executor: container\n    os: linux")).is_err()
    );
}

#[test]
fn rejects_artifact_escape_and_empty_steps() {
    for path in [
        "../private",
        "/etc/passwd",
        "C:\\keys\\secret",
        "dist/../../key",
    ] {
        let recipe = VALID.replace("[dist/app]", &format!("['{path}']"));
        assert!(Recipe::parse(&recipe).is_err(), "accepted {path}");
    }
    assert!(
        Recipe::parse(&VALID.replace(
            "- name: build\n        run: mkdir -p dist && printf hello > dist/app",
            "[]"
        ))
        .is_err()
    );
}

#[test]
fn signing_requires_a_verification_stage() {
    let recipe = VALID.replace(
        "artifacts: [dist/app]",
        "signing_profiles: [apple]\n    artifacts: [dist/app]",
    );
    assert!(Recipe::parse(&recipe).is_err());
}

#[test]
fn validates_parameters_without_evaluating_expressions() {
    let recipe = Recipe::parse(VALID).unwrap();
    assert!(
        recipe
            .environment(&serde_json::json!({"UNDECLARED": "oops"}))
            .is_err()
    );
}

#[test]
fn all_platform_examples_obey_the_real_parser() {
    for input in [
        include_str!("../../../examples/linux-rust.yaml"),
        include_str!("../../../examples/macos-xcode.yaml"),
        include_str!("../../../examples/windows-rust.yaml"),
        include_str!("../../../examples/android-gradle.yaml"),
        include_str!("../../../examples/ios-xcode.yaml"),
        include_str!("../../../examples/container-image.yaml"),
    ] {
        Recipe::parse(input).unwrap();
    }
}
#[test]
fn image_targets_accept_multi_platform_builds_without_native_steps() {
    let yaml = r#"
version: 1
targets:
  container:
    os: linux
    arch: amd64
    executor: buildkit
    image:
      name: app
      platforms: [linux/amd64, linux/arm64]
      allow_emulation: true
"#;
    assert!(artifactory_control_plane::recipe::Recipe::parse(yaml).is_ok());
    assert!(
        Recipe::parse(&yaml.replace(
            "executor: buildkit",
            "executor: buildkit\n    application_platform: linux"
        ))
        .is_err()
    );
}

#[test]
fn image_targets_reject_escaping_context_and_native_commands() {
    for extra in ["context: ../private", "dockerfile: /etc/passwd"] {
        let yaml = format!(
            "version: 1\ntargets:\n  container:\n    os: linux\n    arch: amd64\n    executor: buildkit\n    image:\n      name: app\n      {extra}\n"
        );
        assert!(artifactory_control_plane::recipe::Recipe::parse(&yaml).is_err());
    }
}
