#!/bin/sh
set -eu
cd "$(dirname "$0")"

# The scoring entrypoint uses the same explicit candidate as bench.py.
# TIDE_PROFILE=previous restores the preceding official runtime settings.
# TIDE_PROFILE=reference leaves the server unconfigured. Explicit exported
# TIDE_* values override either profile; all clients use the same path.
case "${TIDE_PROFILE:-threshold}" in
    threshold|previous)
        # CI/dev hosts may have a smaller inherited CPU set than the
        # official machine. Do not oversubscribe the fan affinity list
        # or require BMI2 on a portable non-x86 host.
        available=$(nproc 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null || echo 1)
        if [ "$available" -lt 4 ] && [ "${TIDE_WORKERS+x}" != x ]; then
            export TIDE_WORKERS="$available"
        fi
        if [ "$available" -lt 8 ] || [ ! -r /sys/devices/system/cpu/cpu0/topology/thread_siblings_list ]; then
            if [ "${TIDE_PIN_LAYOUT+x}" != x ]; then export TIDE_PIN_LAYOUT=off; fi
        fi
        if [ "${TIDE_PIN_FAN:-off}" != off ] || [ "${TIDE_PIN_IO:-off}" != off ] ||
           [ "${TIDE_PIN_SEND:-off}" != off ] || [ "${TIDE_PIN_SIM:-off}" != off ] ||
           [ "${TIDE_PIN_FISH:-off}" != off ]; then
            if [ "${TIDE_PIN_LAYOUT+x}" != x ]; then export TIDE_PIN_LAYOUT=off; fi
        fi
        if [ "${TIDE_MEMBERSHIP+x}" != x ] && ! grep -qE '(^|[[:space:]])bmi2([[:space:]]|$)' /proc/cpuinfo 2>/dev/null; then
            export TIDE_MEMBERSHIP=mask
        fi
        while IFS='=' read -r key value; do
            case "$key" in
                TIDE_*)
                    if ! printenv "$key" >/dev/null 2>&1; then
                        export "$key=$value"
                    fi
                    ;;
            esac
        done < "config/${TIDE_PROFILE:-threshold}.env"
        ;;
    reference) ;;
    *) echo "Unknown TIDE_PROFILE: $TIDE_PROFILE (use threshold, previous or reference)" >&2; exit 2 ;;
esac
echo "launch profile=${TIDE_PROFILE:-threshold} workers=${TIDE_WORKERS:-auto} senders=${TIDE_SENDERS:-0} io=${TIDE_UDP_IO:-16}" >&2
exec ./target/release/tide-server --port "${PORT:-7000}" --terrain terrain.txt
