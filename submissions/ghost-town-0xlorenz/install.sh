#!/usr/bin/env bash
set -euo pipefail

VALK_VERSION="0.10.9"
ARCH="$(uname -m)"
case "$ARCH" in
    x86_64)  VALK_ARCH="linux-x64" ;;
    aarch64) VALK_ARCH="linux-arm64" ;;
    *) echo "Unsupported architecture: $ARCH" >&2; exit 1 ;;
esac

if ! command -v curl >/dev/null 2>&1; then
    apt-get update
    apt-get install -y --no-install-recommends curl ca-certificates
fi

rm -rf /usr/local/lib/valk
mkdir -p /usr/local/lib/valk
curl -fsSL "https://files.valk-cdn.dev/releases/valk/${VALK_VERSION}/valk-${VALK_VERSION}-${VALK_ARCH}.tar.gz" \
    | tar -xz -C /usr/local/lib/valk
ln -sf /usr/local/lib/valk/valk /usr/local/bin/valk
