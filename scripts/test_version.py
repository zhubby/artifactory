# [INPUT]: 依赖版本检查器、Cargo 清单和 Chart。
# [OUTPUT]: 验证独立版本推进、发布标签与跨平台 UTF-8 读写。
# [POS]: 发布版本规则的回归。
# [PROTOCOL]: Update this header on change, then check AGENTS.md
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

from scripts import version


SCRIPT = Path(__file__).with_name("version.py")


class ProjectVersionTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.write("VERSION", "0.1.0\n")
        self.write("crates/emissary/VERSION", "0.1.1\n")
        self.write("Cargo.toml", '[workspace]\nmembers = ["crates/control-plane", "crates/emissary"]\n'
                   '[workspace.package]\nversion = "0.1.0"\n')
        self.write("crates/control-plane/Cargo.toml", '[package]\n'
                   'name = "artifactory-control-plane"\nversion.workspace = true\n')
        self.write("crates/emissary/Cargo.toml", '[package]\n'
                   'name = "artifactory-emissary"\nversion = "0.1.1"\n')
        self.write("Cargo.lock", 'version = 4\n\n[[package]]\n'
                   'name = "artifactory-control-plane"\nversion = "0.1.0"\n\n'
                   '[[package]]\nname = "artifactory-emissary"\nversion = "0.1.1"\n\n'
                   '[[package]]\nname = "third-party"\nversion = "0.1.0"\n')
        for directory, name in [("web", "artifactory-console"),
                                ("packages/planning-worker", "artifactory-planning-worker")]:
            self.write_json(f"{directory}/package.json", {
                "name": name, "version": "0.1.0", "dependencies": {"third-party": "0.1.0"},
            })
            self.write_json(f"{directory}/package-lock.json", {
                "name": name, "version": "0.1.0", "lockfileVersion": 3,
                "packages": {"": {"name": name, "version": "0.1.0"},
                             "node_modules/third-party": {"version": "0.1.0"}},
            })
        for chart in ["artifactory", "artifactory-planning-operator"]:
            self.write(f"charts/{chart}/Chart.yaml", f"apiVersion: v2\nname: {chart}\n"
                       'version: 0.1.0\nappVersion: "0.1.0"\n')
        self.write("charts/artifactory-image-operator/Chart.yaml", "version: 0.1.0\nappVersion: 0.1.0\n")
        self.write("charts/artifactory-image-operator/values.yaml", "builderPool:\n"
                   "  workerImage: ghcr.io/zhubby/artifactory-image-worker:0.1.0\n"
                   "  buildkitImage: ghcr.io/zhubby/artifactory-buildkit:0.1.0\n"
                   "  sourcePreparerImage: ghcr.io/zhubby/artifactory-source-preparer:0.1.0\n"
                   "thirdParty: moby/buildkit:v0.26.2-rootless\n"
                   "other: ghcr.io/zhubby/third-party:0.1.0\n")
        self.write("crates/emissary/Dockerfile", "FROM rust:1.95-bookworm\n"
                   "ARG ARTIFACTORY_BUILD_VERSION=0.1.1\n")

    def write(self, relative, content):
        path = self.root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")

    def write_json(self, relative, value):
        self.write(relative, json.dumps(value, indent=2) + "\n")

    def run_version(self, *arguments):
        return subprocess.run([sys.executable, str(SCRIPT), "--root", str(self.root),
                               *arguments], capture_output=True, text=True, timeout=10)

    def test_check_accepts_a_synchronized_project(self):
        result = self.run_version("--check")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("0.1.0", result.stdout)

    def test_version_files_use_utf8_under_a_non_utf8_system_default(self):
        chart = self.root / "charts/artifactory/Chart.yaml"
        original = "# 依赖统一版本 🧪\n" + chart.read_text(encoding="utf-8")
        chart.write_text(original, encoding="utf-8")
        read_text = Path.read_text
        write_text = Path.write_text

        def system_read(path, *arguments, **options):
            options.setdefault("encoding", "cp1252")
            return read_text(path, *arguments, **options)

        def system_write(path, content, *arguments, **options):
            options.setdefault("encoding", "cp1252")
            return write_text(path, content, *arguments, **options)

        with mock.patch.object(Path, "read_text", system_read), \
                mock.patch.object(Path, "write_text", system_write):
            entries, packages = version.inspect_project(self.root)
            version.synchronize(self.root, "platform", "0.2.0", entries, packages)
            entries, _ = version.inspect_project(self.root)
        self.assertTrue(all(value == "0.2.0" for _, _, value in entries["platform"]))
        self.assertTrue(all(value == "0.1.1" for _, _, value in entries["emissary"]))
        self.assertTrue(chart.read_bytes().startswith("# 依赖统一版本 🧪\n".encode("utf-8")))

    def test_check_reports_node_package_drift(self):
        self.write_json("web/package.json", {"name": "artifactory-console", "version": "0.9.0"})
        result = self.run_version("--check")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("web/package.json", result.stderr)

    def test_check_reports_npm_lock_root_drift(self):
        path = self.root / "web/package-lock.json"
        lock = json.loads(path.read_text())
        lock["packages"][""]["version"] = "0.9.0"
        self.write_json("web/package-lock.json", lock)
        result = self.run_version("--check")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("web/package-lock.json", result.stderr)

    def test_check_reports_cargo_lock_drift(self):
        path = self.root / "Cargo.lock"
        path.write_text(path.read_text().replace('version = "0.1.0"', 'version = "0.9.0"', 1))
        result = self.run_version("--check")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Cargo.lock", result.stderr)

    def test_check_reports_chart_app_version_drift(self):
        self.write("charts/artifactory/Chart.yaml", "version: 0.1.0\nappVersion: 0.9.0\n")
        result = self.run_version("--check")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("charts/artifactory/Chart.yaml", result.stderr)

    def test_check_reports_container_binary_version_drift(self):
        self.write("crates/emissary/Dockerfile", "ARG ARTIFACTORY_BUILD_VERSION=0.9.0\n")
        result = self.run_version("--check")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("crates/emissary/Dockerfile", result.stderr)

    def test_check_reports_supervised_buildkit_image_version_drift(self):
        path = self.root / "charts/artifactory-image-operator/values.yaml"
        path.write_text(path.read_text().replace("artifactory-buildkit:0.1.0", "artifactory-buildkit:0.9.0"))
        result = self.run_version("--check")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("artifactory-buildkit", result.stderr)

    def test_check_requires_workspace_version_inheritance(self):
        self.write("crates/control-plane/Cargo.toml", '[package]\n'
                   'name = "artifactory-control-plane"\nversion = "0.1.0"\n')
        result = self.run_version("--check")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("version.workspace", result.stderr)

    def test_set_synchronizes_first_party_versions_without_changing_dependencies(self):
        result = self.run_version("--set", "0.2.0")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.root / "VERSION").read_text(), "0.2.0\n")
        self.assertIn("ARG ARTIFACTORY_BUILD_VERSION=0.1.1\n",
                      (self.root / "crates/emissary/Dockerfile").read_text())
        self.assertEqual((self.root / "crates/emissary/VERSION").read_text(), "0.1.1\n")
        self.assertEqual(self.run_version("--check", "--tag", "v0.2.0").returncode, 0)
        package = json.loads((self.root / "web/package.json").read_text())
        lock = json.loads((self.root / "web/package-lock.json").read_text())
        self.assertEqual(package["dependencies"]["third-party"], "0.1.0")
        self.assertEqual(lock["packages"]["node_modules/third-party"]["version"], "0.1.0")
        self.assertIn('name = "third-party"\nversion = "0.1.0"',
                      (self.root / "Cargo.lock").read_text())
        values = (self.root / "charts/artifactory-image-operator/values.yaml").read_text()
        for component in ("image-worker", "buildkit", "source-preparer"):
            self.assertIn(f"artifactory-{component}:0.2.0", values)
        self.assertIn("moby/buildkit:v0.26.2-rootless", values)
        self.assertIn("ghcr.io/zhubby/third-party:0.1.0", values)
        before = {path: path.read_bytes() for path in self.root.rglob("*") if path.is_file()}
        self.assertEqual(self.run_version("--set", "0.2.0").returncode, 0)
        self.assertEqual(before, {path: path.read_bytes() for path in before})

    def test_release_tag_must_match_the_canonical_version(self):
        result = self.run_version("--check", "--tag", "v0.2.0")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("v0.1.0", result.stderr)

    def test_set_emissary_changes_only_native_version_entries(self):
        before = {path.relative_to(self.root).as_posix(): path.read_bytes()
                  for path in self.root.rglob("*") if path.is_file()}
        result = self.run_version("--set-emissary", "0.3.0")
        self.assertEqual(result.returncode, 0, result.stderr)
        changed = {relative for relative, content in before.items()
                   if (self.root / relative).read_bytes() != content}
        self.assertEqual(changed, {
            "Cargo.lock", "crates/emissary/Cargo.toml", "crates/emissary/Dockerfile",
            "crates/emissary/VERSION",
        })
        lock = (self.root / "Cargo.lock").read_text()
        self.assertIn('name = "artifactory-control-plane"\nversion = "0.1.0"', lock)
        self.assertIn('name = "artifactory-emissary"\nversion = "0.3.0"', lock)
        self.assertEqual(self.run_version("--check", "--emissary-tag", "emissary-v0.3.0").returncode, 0)
        self.assertEqual(self.run_version("--check", "--tag", "v0.1.0").returncode, 0)

    def test_emissary_tag_matches_the_native_canonical_version(self):
        result = self.run_version("--check", "--emissary-tag", "emissary-v0.1.1")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Emissary 0.1.1", result.stdout)

    def test_emissary_tag_rejects_other_versions_and_tag_shapes_without_writes(self):
        before = {path: path.read_bytes() for path in self.root.rglob("*") if path.is_file()}
        for tag in ["emissary-v0.1.0", "v0.1.1", "0.1.1", "emissary-v0.01.1",
                    "emissary-v0.1.1+build", "emissary-v0.1.1-rc.1"]:
            with self.subTest(tag=tag):
                result = self.run_version("--check", "--emissary-tag", tag)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("emissary-v0.1.1", result.stderr)
        self.assertEqual(before, {path: path.read_bytes() for path in before})

    def test_emissary_tag_still_checks_workspace_version_drift(self):
        self.write_json("web/package.json", {"name": "artifactory-console", "version": "0.9.0"})
        result = self.run_version("--check", "--emissary-tag", "emissary-v0.1.1")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("web/package.json", result.stderr)

    def test_invalid_target_is_rejected_without_writes(self):
        before = {path: path.read_bytes() for path in self.root.rglob("*") if path.is_file()}
        result = self.run_version("--set", "0.02.0")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("stable semantic version", result.stderr)
        self.assertEqual(before, {path: path.read_bytes() for path in before})


if __name__ == "__main__":
    unittest.main()
