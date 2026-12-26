#!/usr/bin/env bash
# Optional system tuning only. Package installs belong in install.sh.
# Raise the kernel socket-buffer ceilings above the base 16 MiB limit so the
# server's 32 MiB socket requests are not clamped on the benchmark box.
set -euo pipefail

# Best-effort raise: only write when the current value is below target, and
# ignore write failures (for example on a restricted or unusual host).
raise_sysctl() {
	local key="$1"
	local target="$2"
	local current
	current="$(sysctl -n "$key" 2>/dev/null || true)"
	case "$current" in
		'' | *[!0-9]*) current=0 ;;
	esac
	if [ "$current" -lt "$target" ]; then
		sysctl -w "$key=$target" >/dev/null 2>&1 || true
	fi
}

raise_sysctl net.core.rmem_max 67108864
raise_sysctl net.core.wmem_max 67108864
