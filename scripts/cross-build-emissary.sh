#!/bin/sh
# [INPUT]: Rust 目标、目标链接器和 Android NDK。
# [OUTPUT]: 生成按系统与架构命名的 Emissary 发行二进制。
# [POS]: CI 与签名发行共用的设备构建入口。
# [PROTOCOL]: Update this header on change, then check AGENTS.md
set -eu
cd "$(dirname "$0")/.."
mkdir -p .local/emissary-bin
# Cross targets require their Rust standard library and native linker/SDK.
# Android ARM64 uses the NDK. The other release targets build on native runners.
targets=${EMISSARY_TARGETS:-$(rustc -vV | sed -n 's/^host: //p')}
target_dir=${CARGO_TARGET_DIR:-target}
for target in $targets; do
  case "$target" in
    x86_64-unknown-linux-gnu) os=linux; arch=amd64 ;;
    aarch64-unknown-linux-gnu) os=linux; arch=arm64 ;;
    x86_64-apple-darwin) os=darwin; arch=amd64 ;;
    aarch64-apple-darwin) os=darwin; arch=arm64 ;;
    x86_64-pc-windows-msvc) os=windows; arch=amd64 ;;
    aarch64-pc-windows-msvc) os=windows; arch=arm64 ;;
    aarch64-linux-android) os=android; arch=arm64 ;;
    *) echo "Unsupported Emissary release target: $target" >&2; exit 1 ;;
  esac
  extension=''
  if [ "$os" = windows ]; then extension='.exe'; fi
  if [ "$os" = android ]; then
    case "$(uname -s)" in
      Linux) host=linux-x86_64 ;;
      Darwin) host=darwin-x86_64 ;;
      *) echo "Android NDK build requires Linux or macOS" >&2; exit 1 ;;
    esac
    ndk=${ANDROID_NDK_HOME:?Set ANDROID_NDK_HOME}
    ndk_bin=$ndk/toolchains/llvm/prebuilt/$host/bin
    ANDROID_NDK_ROOT="$ndk" \
      CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER="$ndk_bin/aarch64-linux-android28-clang" \
      CC_aarch64_linux_android="$ndk_bin/aarch64-linux-android28-clang" \
      CXX_aarch64_linux_android="$ndk_bin/aarch64-linux-android28-clang++" \
      AR_aarch64_linux_android="$ndk_bin/llvm-ar" \
      cargo build --locked --release --target "$target" --bin artifactory-emissary
  else
    cargo build --locked --release --target "$target" --bin artifactory-emissary
  fi
  cp "$target_dir/$target/release/artifactory-emissary$extension" ".local/emissary-bin/artifactory-emissary-$os-$arch$extension"
done
