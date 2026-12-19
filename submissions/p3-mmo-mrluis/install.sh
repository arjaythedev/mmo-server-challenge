#!/usr/bin/env bash
set -euo pipefail

if ! command -v p3 >/dev/null 2>&1; then
  apt-get update -qq
  apt-get install -y -qq curl ca-certificates gcc tar xz-utils
  ARCH="$(uname -m)"
  case "$ARCH" in
    x86_64)  TARGET="linux-x86_64" ;;
    aarch64) TARGET="linux-arm64" ;;
    *) echo "Unsupported arch: $ARCH" >&2; exit 1 ;;
  esac
  # Install pinned p3 compiler release archive into /usr/local/p3 and link /usr/local/bin/p3
  P3_TAG="v0.1.4-rc.1"
  P3_VER="0.1.4-rc.1"
  URL="https://github.com/MrLuis/p3/releases/download/${P3_TAG}/p3-${P3_VER}-${TARGET}.tar.xz"
  mkdir -p /usr/local/p3
  curl -fsSL "$URL" | tar -xJf - -C /usr/local/p3 --strip-components=1
  ln -sf /usr/local/p3/bin/p3 /usr/local/bin/p3
fi
