#!/usr/bin/env bash
set -euo pipefail

export PATH="/usr/local/bin:$HOME/.vman/bin:$HOME/.local/bin:$PATH"
if ! command -v valk >/dev/null 2>&1; then
    VALK_VERSION="0.10.9"
    ARCH="$(uname -m)"
    case "$ARCH" in
        x86_64)  VALK_ARCH="linux-x64" ;;
        aarch64) VALK_ARCH="linux-arm64" ;;
        *) echo "Unsupported architecture: $ARCH" >&2; exit 1 ;;
    esac
    mkdir -p "$HOME/.local/lib/valk" "$HOME/.local/bin"
    curl -fsSL "https://files.valk-cdn.dev/releases/valk/${VALK_VERSION}/valk-${VALK_VERSION}-${VALK_ARCH}.tar.gz" \
        | tar -xz -C "$HOME/.local/lib/valk"
    ln -sf "$HOME/.local/lib/valk/valk" "$HOME/.local/bin/valk"
fi

cp -f terrain.txt web/terrain.txt
valk build ./src --release --cpu native --static --no-system-libs -o ./ghost-town-server
