//! [INPUT]: 可选的原生发行 Pi ZIP 绝对路径。
//! [OUTPUT]: 启用内嵌 Pi 组件并跟踪其构建输入。
//! [POS]: Emissary 发行构建与本地开发构建的资产入口。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
fn main() {
    const BUNDLE: &str = "ARTIFACTORY_PI_BUNDLE";
    println!("cargo::rustc-check-cfg=cfg(artifactory_bundled_pi)");
    println!("cargo::rerun-if-env-changed={BUNDLE}");
    if let Ok(path) = std::env::var(BUNDLE) {
        assert!(
            std::path::Path::new(&path).is_absolute(),
            "Pi bundle path must be absolute"
        );
        println!("cargo::rerun-if-changed={path}");
        println!("cargo::rustc-cfg=artifactory_bundled_pi");
        println!("cargo::rustc-env={BUNDLE}={path}");
    }
}
