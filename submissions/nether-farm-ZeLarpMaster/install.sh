#!/usr/bin/env bash
# Submission contract: runs once as root on a clean Ubuntu 24.04 box.
# Installs prebuilt Erlang/OTP (builds.hex.pm, the builds setup-beam uses) and Elixir system-wide,
# on /usr/local/bin, since build.sh and run.sh run later as a normal user in a fresh shell.
# Versions match the repo's .tool-versions.
set -euo pipefail
OTP=29.1.2
ELIXIR=1.20.4
ELIXIR_OTP=29
PREFIX=/usr/local/lib/nether-farm

if command -v erl >/dev/null 2>&1 && erl -noshell -eval 'io:format("~s", [erlang:system_info(otp_release)]), halt().' | grep -qx "${OTP%%.*}" \
   && command -v elixir >/dev/null 2>&1 && elixir --version 2>/dev/null | grep -q "Elixir $ELIXIR " \
   && command -v gcc >/dev/null 2>&1; then
  echo "Erlang/OTP $OTP, Elixir $ELIXIR and gcc already installed"; exit 0
fi

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq ca-certificates curl unzip libssl3 libncurses6 gcc libc6-dev >/dev/null

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

echo "installing Erlang/OTP $OTP"
curl -fsSL --retry 3 -o "$work/otp.tar.gz" "https://builds.hex.pm/builds/otp/amd64/ubuntu-24.04/OTP-$OTP.tar.gz"
rm -rf "$PREFIX/otp"; mkdir -p "$PREFIX/otp"
tar -xzf "$work/otp.tar.gz" -C "$PREFIX/otp" --strip-components=1
(cd "$PREFIX/otp" && ./Install -minimal "$PREFIX/otp" >/dev/null)

echo "installing Elixir $ELIXIR (OTP $ELIXIR_OTP build)"
curl -fsSL --retry 3 -o "$work/elixir.zip" "https://github.com/elixir-lang/elixir/releases/download/v$ELIXIR/elixir-otp-$ELIXIR_OTP.zip"
rm -rf "$PREFIX/elixir"; mkdir -p "$PREFIX/elixir"
unzip -q "$work/elixir.zip" -d "$PREFIX/elixir"

chmod -R a+rX "$PREFIX"
for b in erl erlc escript; do ln -sf "$PREFIX/otp/bin/$b" "/usr/local/bin/$b"; done
for b in elixir elixirc iex mix; do ln -sf "$PREFIX/elixir/bin/$b" "/usr/local/bin/$b"; done
elixir --version | tail -n 1
