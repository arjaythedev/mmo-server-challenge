#!/usr/bin/env bash
# Runs once as root on a clean Ubuntu 24.04 box: installs a pinned Node.js
# from the official tarball into /usr/local (on every user's PATH).
set -euo pipefail
NODE_VERSION=v22.12.0
if command -v node >/dev/null 2>&1 && [ "$(node -v)" = "$NODE_VERSION" ]; then
  exit 0
fi
case "$(uname -m)" in
  x86_64) ARCH=x64 ;;
  aarch64) ARCH=arm64 ;;
  *) echo "install.sh: unsupported arch $(uname -m)" >&2; exit 1 ;;
esac
if ! command -v curl >/dev/null 2>&1 || ! command -v xz >/dev/null 2>&1; then
  apt-get update -qq
  apt-get install -y -qq curl ca-certificates xz-utils
fi
TMP="$(mktemp -d)"
curl -fsSL "https://nodejs.org/dist/${NODE_VERSION}/node-${NODE_VERSION}-linux-${ARCH}.tar.xz" -o "$TMP/node.tar.xz"
tar -xJf "$TMP/node.tar.xz" -C /usr/local --strip-components=1 --no-same-owner
rm -rf "$TMP"
node -v
