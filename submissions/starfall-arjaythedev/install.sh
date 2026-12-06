#!/usr/bin/env bash
# Runs once as root on a clean Ubuntu 24.04 box: installs a pinned Go
# toolchain from the official tarball (checksum-verified) into /usr/local/go.
set -euo pipefail
GO_VERSION=1.23.4
case "$(uname -m)" in
  x86_64)  ARCH=amd64; SHA=6924efde5de86fe277676e929dc9917d466efa02fb934197bc2eba35d5680971 ;;
  aarch64) ARCH=arm64; SHA=16e5017863a7f6071363782b1b8042eb12c6ca4f4cd71528b2123f0a1275b13e ;;
  *) echo "unsupported architecture $(uname -m)"; exit 1 ;;
esac
if /usr/local/go/bin/go version 2>/dev/null | grep -q "go${GO_VERSION} "; then
  echo "go ${GO_VERSION} already installed"
  exit 0
fi
if ! command -v curl >/dev/null 2>&1; then
  apt-get update -qq
  apt-get install -y -qq curl ca-certificates
fi
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
curl -fsSL -o "$TMP/go.tgz" "https://go.dev/dl/go${GO_VERSION}.linux-${ARCH}.tar.gz"
echo "${SHA}  $TMP/go.tgz" | sha256sum -c -
rm -rf /usr/local/go
tar -C /usr/local -xzf "$TMP/go.tgz"
ln -sf /usr/local/go/bin/go /usr/local/bin/go
/usr/local/go/bin/go version
