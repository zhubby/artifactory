# [INPUT]: 已检出的发布标签、Git 历史与组件构建输入。
# [OUTPUT]: 拒绝仅改变版本号或仅改变另一条发布线的正式发布。
# [POS]: 正式发布前的只读校验，比较前一个同线标签。
# [PROTOCOL]: Update this header on change, then check AGENTS.md
import argparse
import json
from pathlib import PurePosixPath
import re
import subprocess
import sys
import tomllib

from version import FIRST_PARTY_IMAGE, STABLE_VERSION


NATIVE = (
    "crates/emissary/", "crates/emissary-protocol/", "crates/execution-support/",
    "crates/source-checkout/", "proto/",
)
PLATFORM = ("crates/", "operators/", "packages/", "web/", "charts/", "deploy/", "schemas/", "vendor/")
NATIVE_ENTRY_FILES = {"scripts/cross-build-emissary.sh", "scripts/package_emissary_pi.py"}
PLATFORM_ENTRY_FILES = {"Dockerfile", "compose.yaml"}
SHARED_ENTRY_FILES = {"Cargo.toml", ".dockerignore"}
NATIVE_PACKAGE = "artifactory-emissary"


def git(*args):
    return subprocess.check_output(["git", *args], text=True, encoding="utf-8")


def release_version(tag, prefix):
    value = tag.removeprefix(prefix)
    if tag.startswith(prefix) and STABLE_VERSION.fullmatch(value):
        return tuple(map(int, value.split(".")))
    return None


def previous_release(tag, prefix):
    version = release_version(tag, prefix)
    ancestors = git("tag", "--merged", "HEAD", "--list", f"{prefix}*").splitlines()
    preceding = [(parsed, item) for item in ancestors if item != tag
                 and (parsed := release_version(item, prefix)) is not None]
    if not preceding:
        raise ValueError(f"no preceding {prefix} release tag in the checked-out history")
    preceding_version, preceding_tag = max(preceding)
    if version <= preceding_version:
        raise ValueError(f"{tag} must be newer than {preceding_tag}")
    return preceding_tag


def inputs(path, native):
    parts = PurePosixPath(path).parts
    if path in SHARED_ENTRY_FILES:
        return True
    if path.endswith((".md", "/VERSION")) or "tests" in parts or path.startswith("deploy/releases/"):
        return False
    if native:
        return path.startswith((*NATIVE, "scripts/emissary-pi/")) or path in NATIVE_ENTRY_FILES
    return (path.startswith((*PLATFORM, "proto/")) and not path.startswith("crates/emissary/")
            or path in PLATFORM_ENTRY_FILES)


def without_version(path, content):
    if path.endswith("Cargo.toml"):
        manifest = tomllib.loads(content)
        manifest.get("workspace", {}).get("package", {}).pop("version", None)
        manifest.get("package", {}).pop("version", None)
        for section in (manifest, *manifest.get("target", {}).values()):
            section.pop("dev-dependencies", None)
            section.pop("dev_dependencies", None)
        return manifest
    if path == "crates/emissary/Dockerfile":
        return [line for line in content.splitlines() if line.strip()
                and not line.startswith(("ARG ARTIFACTORY_BUILD_VERSION=", "# "))]
    if path.startswith("charts/") and path.endswith("/Chart.yaml"):
        return re.sub(r'^((?:appVersion|version):).+$', r'\1', content, flags=re.M)
    if path.startswith("charts/") and path.endswith("/values.yaml"):
        return FIRST_PARTY_IMAGE.sub(lambda match: match["image"], content)
    if path.endswith("/package.json") or path.endswith("/package-lock.json"):
        data = json.loads(content)
        data.pop("version", None)
        if "" in data.get("packages", {}):
            data["packages"][""].pop("version", None)
        return data
    return content


def changed_input(path, previous):
    # 只有同步脚本可能改写的文本需要比较去版本后的内容。
    if not (path == "crates/emissary/Dockerfile"
            or path.endswith(("Cargo.toml", "/package.json", "/package-lock.json"))
            or path.startswith("charts/") and path.endswith(("/Chart.yaml", "/values.yaml"))):
        return True
    if not git("diff", "--no-renames", "--diff-filter=M", "--name-only", previous, "HEAD", "--", path):
        return True
    return without_version(path, git("show", f"{previous}:{path}")) != without_version(
        path, git("show", f"HEAD:{path}")
    )


def cargo_runtime_dependencies(ref):
    manifests = git("ls-tree", "-r", "--name-only", ref, "--", "crates", "operators").splitlines()
    runtime = {}
    for path in manifests:
        if not re.fullmatch(r"(?:crates|operators)/[^/]+/Cargo\.toml", path):
            continue
        manifest = tomllib.loads(git("show", f"{ref}:{path}"))
        package = manifest["package"]["name"]
        runtime[package] = set()
        for section in (manifest, *manifest.get("target", {}).values()):
            for kind in ("dependencies", "build-dependencies", "build_dependencies"):
                for name, spec in section.get(kind, {}).items():
                    dependency = spec.get("package", name) if isinstance(spec, dict) else name
                    runtime[package].add(dependency)
    return runtime


def locked_inputs(ref, native):
    packages = tomllib.loads(git("show", f"{ref}:Cargo.lock"))["package"]
    runtime = cargo_runtime_dependencies(ref)
    by_name = {}
    for package in packages:
        by_name.setdefault(package["name"], []).append(package)
    pending = [p for p in packages if "source" not in p
               and (p["name"] == NATIVE_PACKAGE if native else p["name"].startswith("artifactory-")
                    and p["name"] != NATIVE_PACKAGE)]
    resolved = {}

    def identity(package):
        name = package["name"]
        source = package.get("source")
        # 一方 crate 的版本来自发布线。锁文件仅比较依赖与第三方身份。
        version = "" if name.startswith("artifactory-") and source is None else package["version"]
        return (name, version, source)

    while pending:
        package = pending.pop()
        key = identity(package)
        if key in resolved:
            continue
        direct_runtime = runtime.get(package["name"]) if "source" not in package else None
        dependencies = set()
        for dependency in package.get("dependencies", []):
            dep_name, *qualifiers = dependency.split(" ", 2)
            if direct_runtime is not None and dep_name not in direct_runtime:
                continue
            matches = by_name.get(dep_name, ())
            if qualifiers:
                matches = [p for p in matches if p["version"] == qualifiers[0]]
            if len(qualifiers) == 2:
                matches = [p for p in matches if p.get("source") == qualifiers[1].strip("()")]
            if len(matches) != 1:
                raise ValueError(f"cannot resolve locked dependency {dependency!r}")
            dependencies.add(identity(matches[0]))
            pending.append(matches[0])
        resolved[key] = (package.get("checksum"), dependencies)
    return resolved


def check(tag):
    native = tag.startswith("emissary-")
    prefix = "emissary-v" if native else "v"
    if release_version(tag, prefix) is None:
        raise ValueError(f"invalid stable release tag: {tag!r}")
    tag_commit = git("rev-parse", "--verify", f"refs/tags/{tag}^{{commit}}").strip()
    if tag_commit != git("rev-parse", "HEAD").strip():
        raise ValueError(f"{tag} does not match the checked-out source")
    previous = previous_release(tag, prefix)
    paths = git("diff", "--no-renames", "--name-only", "-z", previous, "HEAD", "--").split("\0")
    changed = [path for path in paths if inputs(path, native)
               and changed_input(path, previous)]
    if "Cargo.lock" in paths and locked_inputs(previous, native) != locked_inputs("HEAD", native):
        changed.append("Cargo.lock")
    component = "Emissary" if native else "platform"
    if not changed:
        raise ValueError(f"no {component} release inputs changed since {previous}")
    print(f"{component} release inputs changed since {previous}: {', '.join(changed)}")


def main():
    parser = argparse.ArgumentParser(description="Check release inputs since the previous tag on this line.")
    parser.add_argument("--tag", required=True)
    try:
        check(parser.parse_args().tag)
    except (subprocess.CalledProcessError, OSError, ValueError, KeyError) as error:
        print(f"release change error: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
