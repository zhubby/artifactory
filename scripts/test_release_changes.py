# [INPUT]: 临时 Git 历史与独立发布标签。
# [OUTPUT]: 验证空升版拒绝、跨线隔离和共享依赖归属。
# [POS]: 正式发布差异检查的回归测试。
# [PROTOCOL]: Update this header on change, then check AGENTS.md
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest


SCRIPT = Path(__file__).with_name("check_release_changes.py").resolve()


class ReleaseChangesTest(unittest.TestCase):
    native_manifest = (
        '[package]\nname = "artifactory-emissary"\n'
        'version = "{version}"\n[dependencies]\ndevice-dep = "1"\n'
        '[dev-dependencies]\nfixture = {{ package = "device-fixture", version = "1" }}\n'
    )

    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.git("init", "-q")
        self.git("config", "user.name", "Release Test")
        self.git("config", "user.email", "release-test@example.test")
        self.write("VERSION", "0.2.6\n")
        self.write("Cargo.toml", '[workspace.package]\nversion = "0.2.6"\n')
        self.write("crates/emissary/Cargo.toml",
                   self.native_manifest.format(version="0.2.6").replace('version = "0.2.6"', 'version.workspace = true'))
        self.write("crates/emissary/Dockerfile", "ARG ARTIFACTORY_BUILD_VERSION=0.2.6\n")
        self.write("crates/emissary/src/lib.rs", "// native\n")
        self.write("web/src/app.ts", "// platform\n")
        self.write("Cargo.lock", self.lock("0.2.6", "0.2.6"))
        self.commit()
        self.git("tag", "v0.2.6")
        self.git("tag", "emissary-v0.2.5")
        self.write("crates/emissary/VERSION", "0.2.5\n")
        self.write("crates/emissary/Cargo.toml", self.native_manifest.format(version="0.2.5"))
        self.write("crates/emissary/Dockerfile", "ARG ARTIFACTORY_BUILD_VERSION=0.2.5\n")
        self.write("Cargo.lock", self.lock("0.2.6", "0.2.5"))
        self.commit()

    @staticmethod
    def lock(platform, emissary, native_dep="1.0.0", platform_dep="1.0.0", fixture="1.0.0"):
        return (
            'version = 4\n\n'
            f'[[package]]\nname = "artifactory-emissary"\nversion = "{emissary}"\n'
            'dependencies = ["device-dep", "device-fixture"]\n\n'
            f'[[package]]\nname = "artifactory-control-plane"\nversion = "{platform}"\n'
            'dependencies = ["platform-dep"]\n\n'
            f'[[package]]\nname = "device-dep"\nversion = "{native_dep}"\nsource = "registry+test"\n\n'
            f'[[package]]\nname = "device-fixture"\nversion = "{fixture}"\nsource = "registry+test"\n\n'
            f'[[package]]\nname = "platform-dep"\nversion = "{platform_dep}"\nsource = "registry+test"\n'
        )

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.root, text=True)

    def write(self, relative, content):
        path = self.root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")

    def commit(self):
        self.git("add", ".")
        self.git("commit", "-qm", "fixture")

    def gate(self, tag):
        self.commit()
        self.git("tag", tag)
        return subprocess.run(["python3", str(SCRIPT), "--tag", tag], cwd=self.root,
                              capture_output=True, text=True)

    def platform_bump(self):
        self.write("VERSION", "0.2.7\n")
        self.write("Cargo.toml", '[workspace.package]\nversion = "0.2.7"\n')
        self.write("Cargo.lock", self.lock("0.2.7", "0.2.5"))

    def emissary_bump(self, native_dep="1.0.0", platform_dep="1.0.0"):
        self.write("crates/emissary/VERSION", "0.2.6\n")
        self.write("crates/emissary/Cargo.toml", self.native_manifest.format(version="0.2.6"))
        self.write("crates/emissary/Dockerfile", "ARG ARTIFACTORY_BUILD_VERSION=0.2.6\n")
        self.write("Cargo.lock", self.lock("0.2.6", "0.2.6", native_dep, platform_dep))

    def test_platform_web_changes_allow_platform_release(self):
        self.platform_bump()
        self.write("web/src/app.ts", "// change\n")
        result = self.gate("v0.2.7")
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_platform_changes_and_native_version_only_do_not_allow_release(self):
        self.emissary_bump(platform_dep="1.1.0")
        self.write("crates/emissary/Cargo.toml", '# Version contract\n' + self.native_manifest.format(version="0.2.6"))
        self.write("crates/emissary/Dockerfile", "# Version contract\nARG ARTIFACTORY_BUILD_VERSION=0.2.6\n")
        self.write("web/src/app.ts", "// change\n")
        result = self.gate("emissary-v0.2.6")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("no Emissary release inputs changed", result.stderr)

    def test_native_only_does_not_allow_platform_release(self):
        self.platform_bump()
        self.write("crates/emissary/src/lib.rs", "// change\n")
        result = self.gate("v0.2.7")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("no platform release inputs changed", result.stderr)

    def test_shared_protocol_change_allows_native_release(self):
        self.emissary_bump()
        self.write("proto/artifactory/emissary/v1/emissary.proto", "// change\n")
        result = self.gate("emissary-v0.2.6")
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_shared_protocol_change_allows_platform_release(self):
        self.platform_bump()
        self.write("proto/artifactory/emissary/v1/emissary.proto", "// change\n")
        result = self.gate("v0.2.7")
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_tag_cannot_move_version_backwards(self):
        self.write("web/src/app.ts", "// change\n")
        result = self.gate("v0.2.5")
        self.assertIn("must be newer than v0.2.6", result.stderr)

    def test_native_runtime_dependency_change_allows_native_release(self):
        self.emissary_bump(native_dep="1.1.0")
        result = self.gate("emissary-v0.2.6")
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_pi_lock_change_allows_native_release(self):
        self.emissary_bump()
        self.write("scripts/emissary-pi/package-lock.json", '{"lockfileVersion": 3}\n')
        result = self.gate("emissary-v0.2.6")
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_native_test_only_dependency_does_not_allow_release(self):
        self.emissary_bump()
        self.write("crates/emissary/Cargo.toml",
                   self.native_manifest.format(version="0.2.6").replace('version = "1"', 'version = "2"'))
        self.write("Cargo.lock", self.lock("0.2.6", "0.2.6", fixture="2.0.0"))
        result = self.gate("emissary-v0.2.6")
        self.assertIn("no Emissary release inputs changed", result.stderr)

    def test_platform_binary_asset_allows_platform_release(self):
        self.platform_bump()
        path = self.root / "web/public/asset.png"
        path.parent.mkdir(parents=True)
        path.write_bytes(b"\x89PNG\r\n")
        result = self.gate("v0.2.7")
        self.assertEqual(result.returncode, 0, result.stderr)
