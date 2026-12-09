# [INPUT]: 固定的 Node.js 发行或源码摘要、Android NDK 和 npm 锁文件。
# [OUTPUT]: 生成目标平台的 Emissary 内置 Pi ACP 归档。
# [POS]: 原生签名发行构建前准备运行时，组件随主资产交付。
# [PROTOCOL]: Update this header on change, then check AGENTS.md
import argparse
import hashlib
import json
import os
from pathlib import Path
import shlex
import shutil
import stat
import subprocess
import tarfile
import tempfile
import urllib.request
import zipfile


NODE_VERSION = "22.23.5"
NODE_SOURCE_SHA256 = "6cce7c58bf058700c643944903d60a325e8c9ceede1f5c2c088b435f2ada091a"
NODE_DIGESTS = {
    "linux/amd64": "cdeb8670a0c81f51b4dc4ac61919f9b1ad917b304bf8221eb939570663d240f8",
    "linux/arm64": "2babb9eb5264860d540849f4b064a6fbdebcdc323657d9d382ce23d313fd5e09",
    "darwin/amd64": "c53383238206b9ae4db23c5d8a63645e2e753bec8ab51a49cc81939aa64e9422",
    "darwin/arm64": "e7131995759b61a0170b646010d2ad35a5d37b4cb0d471f3e8317eac6f742f3d",
    "windows/amd64": "4a191082e9706866830379d577d2cc8a50c776fcd9436a8d061b063ed0d9a0e3",
    "windows/arm64": "c1856817f611738c77534efbff8a5a17990593eab24046bc8d2c23a77a160d13",
}
PROJECT = Path(__file__).resolve().with_name("emissary-pi")
DEVELOPMENT_SUFFIXES = (".d.ts", ".d.mts", ".d.cts", ".map")


def download(url, destination, digest):
    request = urllib.request.Request(url, headers={"Accept": "application/octet-stream"})
    hasher = hashlib.sha256()
    with urllib.request.urlopen(request, timeout=45) as response, destination.open("wb") as output:
        while chunk := response.read(1024 * 1024):
            hasher.update(chunk)
            output.write(chunk)
    if hasher.hexdigest() != digest:
        raise ValueError(f"digest mismatch for {destination.name}")


def unpack_node(archive, root, prefix, windows):
    if windows:
        with zipfile.ZipFile(archive) as source:
            for source_path, target in (("node.exe", "node.exe"), ("LICENSE", "LICENSE.node")):
                with source.open(f"{prefix}/{source_path}") as stream, (root / target).open("wb") as output:
                    shutil.copyfileobj(stream, output)
    else:
        with tarfile.open(archive) as source:
            for source_path, target in (("bin/node", "node"), ("LICENSE", "LICENSE.node")):
                entry = source.getmember(f"{prefix}/{source_path}")
                if not entry.isfile():
                    raise ValueError(f"unexpected Node.js asset: {source_path}")
                with source.extractfile(entry) as stream, (root / target).open("wb") as output:
                    shutil.copyfileobj(stream, output)


def install_adapter(directory, payload):
    for name in ("package.json", "package-lock.json"):
        shutil.copyfile(PROJECT / name, directory / name)
    npm = shutil.which("npm")
    if not npm:
        raise ValueError("npm is required to assemble Pi ACP")
    command = [npm]
    if os.name == "nt":
        # The Node.js Windows distribution exposes npm as a batch file.
        node_dir = Path(npm).parent
        command = [str(node_dir / "node.exe"), str(node_dir / "node_modules/npm/bin/npm-cli.js")]
    subprocess.run(
        [*command, "ci", "--omit=dev", "--ignore-scripts", "--no-bin-links", "--no-audit", "--no-fund"],
        cwd=directory,
        check=True,
    )
    modules = directory / "node_modules"
    (modules / ".package-lock.json").unlink(missing_ok=True)
    shutil.move(modules, payload / "node_modules")


def build_android_node(work, payload):
    if os.name != "posix" or (os.uname().sysname, os.uname().machine) != ("Linux", "x86_64"):
        raise ValueError("The Android Pi ACP bundle requires a Linux x86_64 build host")
    ndk = Path(os.environ["ANDROID_NDK_HOME"]).resolve(strict=True)
    toolchain = ndk / "toolchains" / "llvm" / "prebuilt" / "linux-x86_64" / "bin"
    prefix = f"node-v{NODE_VERSION}"
    source_archive = work / f"{prefix}.tar.xz"
    download(f"https://nodejs.org/dist/v{NODE_VERSION}/{source_archive.name}",
             source_archive, NODE_SOURCE_SHA256)
    with tarfile.open(source_archive) as source:
        source.extractall(work, filter="data")
    source = work / prefix
    # V8 按目标 OS 选择信号处理源码。构建快照的 Linux 宿主工具也需要这些文件。
    v8_project = source / "tools" / "v8_gypfiles" / "v8.gyp"
    config = v8_project.read_text(encoding="utf-8")
    x64 = '(_toolset=="host" and host_arch=="x64" or _toolset=="target" and target_arch=="x64")'
    for platforms in ("linux mac openharmony", "linux mac win openharmony"):
        condition = f'{x64} and (OS in "{platforms}")'
        host_condition = f'{x64} and (OS in "{platforms}" or (_toolset=="host" and host_os=="linux"))'
        if config.count(condition) != 2:
            raise ValueError("Node.js V8 trap-handler build rules changed")
        config = config.replace(condition, host_condition)
    v8_project.write_text(config, encoding="utf-8")
    env = dict(
        os.environ,
        CC=str(toolchain / "aarch64-linux-android28-clang"),
        CXX=str(toolchain / "aarch64-linux-android28-clang++"),
        CC_host="clang",
        CXX_host="clang++",
        GYP_DEFINES=f"target_arch=arm64 v8_target_arch=arm64 android_target_arch=arm64 "
                    f"host_os=linux OS=android android_ndk_path={ndk}",
    )
    subprocess.run(
        ["./configure", "--dest-os=android", "--dest-cpu=arm64", "--cross-compiling",
         "--openssl-no-asm", "--with-intl=small-icu", "--without-node-snapshot",
         "--without-node-code-cache"],
        cwd=source, env=env, check=True,
    )
    # zlib 调用 NDK 的 CPU 特性检测。将实现静态链接到 Android Node.js。
    cpufeatures = work / "android-cpufeatures.o"
    cpufeatures_source = ndk / "sources/android/cpufeatures/cpu-features.c"
    subprocess.run(
        [env["CC"], "-O2", "-c", cpufeatures_source, "-o", cpufeatures],
        check=True,
    )
    subprocess.run(
        ["make", "-C", "out", "BUILDTYPE=Release", "node",
         f"-j{min(8, os.cpu_count() or 1)}", f"AR.host={toolchain / 'llvm-ar'}",
         f"AR.target={toolchain / 'llvm-ar'}",
         f"LDFLAGS.target=-static-libstdc++ -Wl,-z,max-page-size=16384 {shlex.quote(str(cpufeatures))}"],
        cwd=source, check=True,
    )
    node = source / "out" / "Release" / "node"
    subprocess.run([toolchain / "llvm-strip", node], check=True)
    shutil.copyfile(node, payload / "node")
    shutil.copyfile(source / "LICENSE", payload / "LICENSE.node")
    # 静态链接的 NDK 源码许可证随 Android ZIP 交付。
    license_block = cpufeatures_source.read_text(encoding="utf-8").split("*/", 1)[0]
    license_text = "\n".join(line.removeprefix(" *").lstrip() for line in license_block.splitlines()[1:])
    (payload / "LICENSE.android-cpufeatures").write_text(license_text.strip() + "\n", encoding="utf-8")


def verify_native(payload, executable):
    payload = payload.resolve()
    node = payload / executable
    node.chmod(0o700)
    request = {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": 1}}
    env = {key: os.environ[key] for key in ("SystemRoot", "WINDIR") if key in os.environ}
    result = subprocess.run(
        [str(node), "--permission", f"--allow-fs-read={payload}/*", str(payload / "adapter/index.mjs")],
        cwd=payload.parent,
        env=env,
        input=json.dumps(request) + "\n",
        capture_output=True,
        text=True,
        timeout=30,
    )
    if result.returncode:
        raise ValueError(f"bundled Pi ACP exited {result.returncode}: {result.stderr.strip()}")
    reply = json.loads(result.stdout)
    response = reply.get("result", {})
    if (reply.get("id") != 1 or response.get("protocolVersion") != 1
            or not response.get("agentInfo", {}).get("version")):
        raise ValueError("bundled Pi ACP failed to initialize ACP v1")


def package(platform, output, check_native):
    os_name, arch = platform.split("/")
    windows = os_name == "windows"
    extension = ".exe" if windows else ""
    node_os = "win" if windows else os_name
    node_arch = "x64" if arch == "amd64" else "arm64"
    node_prefix = f"node-v{NODE_VERSION}-{node_os}-{node_arch}"
    output = output.resolve()
    output.parent.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(prefix="emissary-pi-", dir=output.parent) as temporary:
        work = Path(temporary)
        payload = work / "payload"
        payload.mkdir()
        if os_name == "android":
            if check_native:
                raise ValueError("Verify the Android bundle on an Android ARM64 device")
            build_android_node(work, payload)
        else:
            node_suffix = {"linux": "tar.xz", "darwin": "tar.gz", "windows": "zip"}[os_name]
            node_archive = work / f"{node_prefix}.{node_suffix}"
            download(f"https://nodejs.org/dist/v{NODE_VERSION}/{node_archive.name}",
                     node_archive, NODE_DIGESTS[platform])
            unpack_node(node_archive, payload, node_prefix, windows)
        install_adapter(work, payload)
        adapter = payload / "adapter"
        adapter.mkdir()
        shutil.copyfile(PROJECT / "index.mjs", adapter / "index.mjs")

        executable = f"node{extension}"
        for required in (executable, "adapter/index.mjs"):
            if not (payload / required).is_file():
                raise ValueError(f"missing Pi ACP runtime file: {required}")
        if check_native:
            verify_native(payload, executable)

        bundle = work / "pi-acp.zip"
        with zipfile.ZipFile(bundle, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
            for path in sorted(payload.rglob("*")):
                if path.is_symlink() or not (path.is_file() or path.is_dir()):
                    raise ValueError(f"unexpected Pi ACP runtime file type: {path.relative_to(payload)}")
                if path.is_dir():
                    continue
                name = path.relative_to(payload).as_posix()
                if name.endswith(DEVELOPMENT_SUFFIXES):
                    continue
                entry = zipfile.ZipInfo(name)
                entry.create_system = 3
                mode = 0o755 if name == executable else 0o644
                entry.external_attr = (stat.S_IFREG | mode) << 16
                entry.compress_type = zipfile.ZIP_DEFLATED
                with path.open("rb") as stream, archive.open(entry, "w") as member:
                    shutil.copyfileobj(stream, member)
        bundle.replace(output)
    print(f"{platform} Pi ACP bundle: {output.stat().st_size} bytes")


def main():
    parser = argparse.ArgumentParser(description="Assemble the Pi ACP payload for one Emissary platform.")
    parser.add_argument("--platform", choices=[*NODE_DIGESTS, "android/arm64"], required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--verify-native", action="store_true", help="run ACP initialize with the packaged Node.js")
    args = parser.parse_args()
    package(args.platform, args.output, args.verify_native)


if __name__ == "__main__":
    main()
