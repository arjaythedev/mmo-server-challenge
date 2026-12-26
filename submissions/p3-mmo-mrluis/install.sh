#!/usr/bin/env bash
set -euo pipefail

if ! command -v p3 >/dev/null 2>&1; then
  apt-get update -qq
  apt-get install -y -qq curl ca-certificates gcc tar xz-utils
  ARCH="$(uname -m)"
  # Pinned p3 compiler release, checked against the release's published SHA-256
  case "$ARCH" in
    x86_64)  TARGET="linux-x86_64"; SHA256="918f152c5e8f306c3e465ae56af8b13725759cb0474068a5192c0248a3e20a53" ;;
    aarch64) TARGET="linux-arm64";  SHA256="fa629b3a7eff118c0d8543509a6eb0602e6cb5050f32dceff4764f3cb9db6fe0" ;;
    *) echo "Unsupported arch: $ARCH" >&2; exit 1 ;;
  esac
  # Install it into /usr/local/p3 and link /usr/local/bin/p3
  P3_TAG="v0.1.5-rc.2"
  P3_VER="0.1.5-rc.2"
  URL="https://github.com/MrLuis/p3/releases/download/${P3_TAG}/p3-${P3_VER}-${TARGET}.tar.xz"
  ARCHIVE="$(mktemp)"
  curl -fsSL "$URL" -o "$ARCHIVE"
  echo "${SHA256}  ${ARCHIVE}" | sha256sum -c --quiet -
  mkdir -p /usr/local/p3
  tar -xJf "$ARCHIVE" -C /usr/local/p3 --strip-components=1
  rm -f "$ARCHIVE"
  ln -sf /usr/local/p3/bin/p3 /usr/local/bin/p3
fi
