#!/usr/bin/env bash
# Install the pinned Go toolchain on a clean Ubuntu 24.04 box.
# Runs as root. The toolchain lands on the default path for every user.
set -euo pipefail

GO_VERSION="1.26.6"
GO_SHA256="708effb774be8237570d0add163225abbdfaf4fca28b2611df167beba4feef89"
ARCHIVE="go${GO_VERSION}.linux-amd64.tar.gz"
URL="https://go.dev/dl/${ARCHIVE}"

if command -v go >/dev/null 2>&1 && go version | grep -q "go${GO_VERSION} "; then
  echo "go ${GO_VERSION} already installed: $(go version)"
  exit 0
fi

if ! command -v curl >/dev/null 2>&1; then
  apt-get update -qq
  apt-get install -y -qq curl ca-certificates
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

curl -fsSL "$URL" -o "$tmp/$ARCHIVE"
echo "${GO_SHA256}  $tmp/$ARCHIVE" | sha256sum -c -

rm -rf /usr/local/go
tar -C /usr/local -xzf "$tmp/$ARCHIVE"

ln -sf /usr/local/go/bin/go /usr/local/bin/go
ln -sf /usr/local/go/bin/gofmt /usr/local/bin/gofmt

go version
