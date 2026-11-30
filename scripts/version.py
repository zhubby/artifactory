# [INPUT]: 平台与 Emissary 的 UTF-8 版本文件、构建清单及发布标签。
# [OUTPUT]: 分别同步两条版本线，并校验构建清单与标签。
# [POS]: 版本来源检查与更新入口，保留第三方依赖和镜像。
# [PROTOCOL]: Update this header on change, then check AGENTS.md
import argparse
import json
from pathlib import Path
import re
import sys
import tomllib


ROOT = Path(__file__).resolve().parents[1]
VERSION_FILES = {"platform": "VERSION", "emissary": "crates/emissary/VERSION"}
EMISSARY_MANIFEST = "crates/emissary/Cargo.toml"
FIRST_PARTY_COMPONENTS = (
    "control-plane", "web", "planning-worker", "planning-operator",
    "source-preparer", "image-operator", "image-worker", "buildkit", "gateway", "emissary",
)
FIRST_PARTY_IMAGE = re.compile(
    r"(?P<image>ghcr\.io/zhubby/artifactory-(?P<component>" + "|".join(FIRST_PARTY_COMPONENTS)
    + r"):)" + r"(?P<version>(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*))(?=[\s'\"#]|$)"
)
STABLE_VERSION = re.compile(r"(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)")


def validate_version(version):
    if not STABLE_VERSION.fullmatch(version):
        raise ValueError(f"{version!r} is not a stable semantic version (major.minor.patch)")
    return version


def inspect_project(root):
    workspace_path = root / "Cargo.toml"
    workspace = tomllib.loads(workspace_path.read_text(encoding="utf-8"))["workspace"]
    entries = {
        "platform": [(workspace_path, "workspace.package.version", workspace["package"]["version"])],
        "emissary": [],
    }
    packages = {}
    for pattern in workspace["members"]:
        members = sorted(root.glob(pattern))
        if not members:
            raise ValueError(f"Cargo.toml: workspace member {pattern!r} does not exist")
        for member in members:
            path = member / "Cargo.toml"
            package = tomllib.loads(path.read_text(encoding="utf-8"))["package"]
            package_version = package.get("version")
            if path == root / EMISSARY_MANIFEST:
                if not isinstance(package_version, str):
                    raise ValueError(f"{EMISSARY_MANIFEST}: require an explicit package version")
                entries["emissary"].append((path, "package.version", package_version))
                packages[package["name"]] = "emissary"
            elif package_version != {"workspace": True}:
                raise ValueError(f"{path.relative_to(root)}: require version.workspace = true")
            else:
                packages[package["name"]] = "platform"
    if not entries["emissary"]:
        raise ValueError(f"{EMISSARY_MANIFEST}: missing from workspace members")
    lock_path = root / "Cargo.lock"
    lock = tomllib.loads(lock_path.read_text(encoding="utf-8"))
    locked_names = set()
    for package in lock["package"]:
        name = package["name"]
        if name in packages and "source" not in package:
            locked_names.add(name)
            entries[packages[name]].append((lock_path, name, package["version"]))
    if locked_names != packages.keys():
        raise ValueError(f"Cargo.lock: missing workspace packages {sorted(packages.keys() - locked_names)}")
    package_paths = [root / "web/package.json", *sorted((root / "packages").glob("*/package.json"))]
    for path in package_paths:
        package = json.loads(path.read_text(encoding="utf-8"))
        entries["platform"].append((path, "version", package["version"]))
        path = path.with_name("package-lock.json")
        package_lock = json.loads(path.read_text(encoding="utf-8"))
        entries["platform"].extend([(path, "version", package_lock["version"]),
                                    (path, 'packages[""].version', package_lock["packages"][""]["version"])])
    chart_paths = sorted((root / "charts").glob("*/Chart.yaml"))
    if not chart_paths:
        raise ValueError("charts/: no first-party Helm charts found")
    for path in chart_paths:
        text = path.read_text(encoding="utf-8")
        for field in ["version", "appVersion"]:
            match = re.search(rf"(?m)^{field}:\s*([^\n]+)$", text)
            if not match:
                raise ValueError(f"{path.relative_to(root)}: missing {field}")
            entries["platform"].append((path, field, match.group(1).split(" #", 1)[0].strip().strip("\"'")))
    for path in sorted((root / "charts").glob("*/values.yaml")):
        for match in FIRST_PARTY_IMAGE.finditer(path.read_text(encoding="utf-8")):
            line = "emissary" if match["component"] == "emissary" else "platform"
            entries[line].append((path, match["image"].removesuffix(":"), match["version"]))
    path = root / "crates/emissary/Dockerfile"
    match = re.search(r"(?m)^ARG ARTIFACTORY_BUILD_VERSION=([^\n]+)$", path.read_text(encoding="utf-8"))
    if not match:
        raise ValueError("crates/emissary/Dockerfile: missing ARTIFACTORY_BUILD_VERSION")
    entries["emissary"].append((path, "ARTIFACTORY_BUILD_VERSION", match.group(1)))
    return entries, packages


def update_toml_version(text, section, version):
    lines = text.splitlines(keepends=True)
    selected = False
    for index, line in enumerate(lines):
        if line.startswith("["):
            selected = line.strip() == f"[{section}]"
        if selected and re.match(r"^version\s*=", line):
            lines[index] = re.sub(r'(^version\s*=\s*")[^"]+(".*)',
                                  lambda match: f"{match[1]}{version}{match[2]}", line)
            return "".join(lines)
    raise ValueError(f"Cargo.toml: missing {section}.version")


def synchronize(root, line, version, entries, packages):
    updates = {}
    for path in dict.fromkeys(entry[0] for entry in entries[line]):
        text = path.read_text(encoding="utf-8")
        if path.name == "Cargo.toml":
            section = "workspace.package" if line == "platform" else "package"
            updated = update_toml_version(text, section, version)
        elif path.name == "Cargo.lock":
            def update_package(match):
                block = match.group(0)
                package = tomllib.loads(block)["package"][0]
                if packages.get(package["name"]) == line and "source" not in package:
                    return re.sub(r'(?m)^(version = ")[^"]+(".*)$',
                                  lambda value: f"{value[1]}{version}{value[2]}", block, count=1)
                return block
            updated = re.sub(r"(?ms)^\[\[package\]\]\n.*?(?=^\[\[package\]\]|\Z)",
                             update_package, text)
        elif path.suffix == ".json":
            package = json.loads(text)
            changed = package["version"] != version
            package["version"] = version
            if path.name == "package-lock.json":
                changed = changed or package["packages"][""]["version"] != version
                package["packages"][""]["version"] = version
            updated = json.dumps(package, indent=2, ensure_ascii=False) + "\n" if changed else text
        elif path.name == "values.yaml":
            updated = FIRST_PARTY_IMAGE.sub(
                lambda match: f'{match["image"]}{version}'
                if (match["component"] == "emissary") == (line == "emissary") else match[0],
                text,
            )
        elif path.name == "Dockerfile":
            updated = re.sub(r"(?m)^ARG ARTIFACTORY_BUILD_VERSION=[^\n]+$",
                             f"ARG ARTIFACTORY_BUILD_VERSION={version}", text)
        else:
            updated = re.sub(r"(?m)^(version|appVersion):[^\n]*$",
                             lambda match: f'{match[1]}: "{version}"' if match[1] == "appVersion"
                             else f"version: {version}", text)
        updates[path] = updated
    updates[root / VERSION_FILES[line]] = version + "\n"
    for path, content in updates.items():
        if path.read_text(encoding="utf-8") != content:
            path.write_text(content, encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description="Check or synchronize first-party release versions.")
    parser.add_argument("--root", type=Path, default=ROOT)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true")
    mode.add_argument("--set", dest="target_version", metavar="VERSION", help="Synchronize the platform version")
    mode.add_argument("--set-emissary", metavar="VERSION", help="Synchronize the Emissary version")
    tags = parser.add_mutually_exclusive_group()
    tags.add_argument("--tag", help="Require an exact v<version> release tag")
    tags.add_argument("--emissary-tag", help="Require an exact emissary-v<version> native release tag")
    arguments = parser.parse_args()
    root = arguments.root.resolve()
    try:
        versions = {line: validate_version((root / path).read_text(encoding="utf-8").strip())
                    for line, path in VERSION_FILES.items()}
        changed_line = "emissary" if arguments.set_emissary is not None else "platform"
        target = arguments.set_emissary if changed_line == "emissary" else arguments.target_version
        if target is not None:
            versions[changed_line] = validate_version(target)
        expected_platform_tag = f"v{versions['platform']}"
        expected_native_tag = f"emissary-v{versions['emissary']}"
        if arguments.tag is not None and arguments.tag != expected_platform_tag:
            raise ValueError(f"release tag must be {expected_platform_tag}, got {arguments.tag!r}")
        if arguments.emissary_tag is not None and arguments.emissary_tag != expected_native_tag:
            raise ValueError(f"Emissary release tag must be {expected_native_tag}, got {arguments.emissary_tag!r}")
        entries, packages = inspect_project(root)
        errors = [f"{path.relative_to(root)} ({field}): {value!r}; expected {versions[line]!r}"
                  for line, line_entries in entries.items() if target is None or line != changed_line
                  for path, field, value in line_entries if value != versions[line]]
        if errors:
            raise ValueError("\n".join(errors))
        if target is not None:
            synchronize(root, changed_line, versions[changed_line], entries, packages)
            entries, _ = inspect_project(root)
            errors = [f"{path.relative_to(root)} ({field}): {value!r}; expected {versions[changed_line]!r}"
                      for path, field, value in entries[changed_line] if value != versions[changed_line]]
            if errors:
                raise ValueError("\n".join(errors))
    except (OSError, ValueError, KeyError) as error:
        print(f"version error: {error}", file=sys.stderr)
        return 1
    print(f"Platform {versions['platform']} and Emissary {versions['emissary']} versions are consistent across build manifests.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
