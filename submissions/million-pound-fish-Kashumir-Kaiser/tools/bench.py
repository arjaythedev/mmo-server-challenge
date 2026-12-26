#!/usr/bin/env python3
"""Run reproducible local A/B ramps and holds with the unmodified referee."""
import argparse
import csv
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import re
import socket
import statistics
import subprocess
import sys
import time

ENTRY = Path(__file__).resolve().parents[1]
ROOT = ENTRY.parents[1]
# Physical account and UDP layouts require distinct binaries, not runtime flags.
# These are build recipes; compare using --baseline-server/--server.
BUILD_VARIANTS = {
    "accounts-inline": {"target_dir": "target/ab-inline", "cargo_args": ["build", "--release", "-p", "tide-server"], "binary": "target/ab-inline/release/tide-server"},
    "accounts-compact": {"target_dir": "target/ab-compact", "cargo_args": ["build", "--release", "-p", "tide-server", "--features", "compact-accounts"], "binary": "target/ab-compact/release/tide-server"},
    "udp-layout-reference": {"target_dir": "target/ab-udp-ref", "cargo_args": ["build", "--release", "-p", "tide-server"], "binary": "target/ab-udp-ref/release/tide-server"},
    "udp-mailbox-isolated": {"target_dir": "target/ab-udp-mailbox", "cargo_args": ["build", "--release", "-p", "tide-server", "--features", "udp-mailbox-isolated"], "binary": "target/ab-udp-mailbox/release/tide-server"},
    "udp-queue-soa": {"target_dir": "target/ab-udp-soa", "cargo_args": ["build", "--release", "-p", "tide-server", "--features", "udp-queue-soa"], "binary": "target/ab-udp-soa/release/tide-server"},
    "udp-layout-combined": {"target_dir": "target/ab-udp-both", "cargo_args": ["build", "--release", "-p", "tide-server", "--features", "udp-mailbox-isolated,udp-queue-soa"], "binary": "target/ab-udp-both/release/tide-server"},
    "udp-lazy-reorder": {"target_dir": "target/ab-udp-lazy", "cargo_args": ["build", "--release", "-p", "tide-server", "--features", "udp-lazy-reorder"], "binary": "target/ab-udp-lazy/release/tide-server"},
    "udp-layout-all": {"target_dir": "target/ab-udp-all", "cargo_args": ["build", "--release", "-p", "tide-server", "--features", "udp-mailbox-isolated,udp-queue-soa,udp-lazy-reorder"], "binary": "target/ab-udp-all/release/tide-server"},
    "udp-native-address": {"target_dir": "target/ab-udp-native-addr", "cargo_args": ["build", "--release", "-p", "tide-server", "--features", "udp-native-address"], "binary": "target/ab-udp-native-addr/release/tide-server"},
    "udp-layout-native": {"target_dir": "target/ab-udp-native-all", "cargo_args": ["build", "--release", "-p", "tide-server", "--features", "udp-mailbox-isolated,udp-queue-soa,udp-lazy-reorder,udp-native-address"], "binary": "target/ab-udp-native-all/release/tide-server"},
    "udp-class-bitmap": {"target_dir": "target/ab-udp-class-mask", "cargo_args": ["build", "--release", "-p", "tide-server", "--features", "udp-class-bitmap"], "binary": "target/ab-udp-class-mask/release/tide-server"},
    "udp-layout-class-bitmap": {"target_dir": "target/ab-udp-class-all", "cargo_args": ["build", "--release", "-p", "tide-server", "--features", "udp-mailbox-isolated,udp-queue-soa,udp-lazy-reorder,udp-native-address,udp-class-bitmap"], "binary": "target/ab-udp-class-all/release/tide-server"},
    "udp-reverse-compact": {"target_dir": "target/ab-udp-reverse-compact", "cargo_args": ["build", "--release", "-p", "tide-server", "--features", "udp-reverse-compact"], "binary": "target/ab-udp-reverse-compact/release/tide-server"},
    "udp-layout-reverse-compact": {"target_dir": "target/ab-udp-reverse-all", "cargo_args": ["build", "--release", "-p", "tide-server", "--features", "udp-mailbox-isolated,udp-queue-soa,udp-lazy-reorder,udp-native-address,udp-class-bitmap,udp-reverse-compact"], "binary": "target/ab-udp-reverse-all/release/tide-server"},
    "udp-wake-isolated": {"target_dir": "target/ab-udp-wake-isolated", "cargo_args": ["build", "--release", "-p", "tide-server", "--features", "udp-wake-isolated"], "binary": "target/ab-udp-wake-isolated/release/tide-server"},
    "udp-layout-wake-isolated": {"target_dir": "target/ab-udp-wake-all", "cargo_args": ["build", "--release", "-p", "tide-server", "--features", "udp-mailbox-isolated,udp-queue-soa,udp-lazy-reorder,udp-native-address,udp-class-bitmap,udp-reverse-compact,udp-wake-isolated"], "binary": "target/ab-udp-wake-all/release/tide-server"},
    "udp-compact-out": {"target_dir": "target/ab-udp-compact-out", "cargo_args": ["build", "--release", "-p", "tide-server", "--features", "udp-compact-out"], "binary": "target/ab-udp-compact-out/release/tide-server"},
    "udp-inline-stage": {"target_dir": "target/ab-udp-inline-stage", "cargo_args": ["build", "--release", "-p", "tide-server", "--features", "udp-inline-stage"], "binary": "target/ab-udp-inline-stage/release/tide-server"},
    "udp-compact-tx": {"target_dir": "target/ab-udp-compact-tx", "cargo_args": ["build", "--release", "-p", "tide-server", "--features", "udp-compact-out,udp-inline-stage"], "binary": "target/ab-udp-compact-tx/release/tide-server"},
    "udp-layout-compact-tx": {"target_dir": "target/ab-udp-compact-all", "cargo_args": ["build", "--release", "-p", "tide-server", "--features", "udp-mailbox-isolated,udp-queue-soa,udp-lazy-reorder,udp-native-address,udp-class-bitmap,udp-reverse-compact,udp-wake-isolated,udp-compact-out,udp-inline-stage"], "binary": "target/ab-udp-compact-all/release/tide-server"},
}
BROWSER_VARIANTS = {
    "render-reference": {"query": "?render=reference", "description": "original renderer"},
    "render-scenery": {"query": "?render=scenery", "description": "exact viewport and padded scenery cache"},
    "render-chunks": {"query": "?render=chunks", "description": "visible chunk window and reflection geometry reuse"},
    "render-paths": {"query": "?render=paths", "description": "shared Path2D water clip"},
    "render-cached": {"query": "?render=cached", "description": "all three render caches"},
}
DEFAULT = {"TIDE_AOI": "auto", "TIDE_AOI_BATCH": "0", "TIDE_STATE_COUNT": "runs", "TIDE_GRID_SORT": "comparison", "TIDE_GRID_SORT_MIN": "4096",
           "TIDE_GRID_LOOKUP": "direct", "TIDE_MOVEMENT": "specialized",
           "TIDE_RX_BATCH": "1", "TIDE_MEMBERSHIP": "mask", "TIDE_MEM_STORAGE": "dense", "TIDE_MEM_DEPARTURES": "reference", "TIDE_CELL_BOUNDS": "off",
           "TIDE_GRID_RECORD": "full", "TIDE_INFO_CACHE": "off", "TIDE_SIM_ITER": "scan", "TIDE_FANOUT": "rayon", "TIDE_FAN_SPATIAL_REBALANCE": "8", "TIDE_FAN_TILE": "64", "TIDE_FAN_AFFINE_JOBS": "borrowed", "TIDE_WORLD_INDEX": "hash", "TIDE_GRID_LIVE": "off", "TIDE_GRID_INCREMENTAL": "reference", "TIDE_GRID_DIRTY_ROWS": "off", "TIDE_WORD_RUN_LAYOUT": "flat", "TIDE_SHARED_AOI": "0", "TIDE_GROUP_AOI": "0", "TIDE_TILE_AOI": "0", "TIDE_TILE_BULK": "steady", "TIDE_TILE_SYMMETRIC": "off", "TIDE_TILE_STATE_ORDER": "reference",
           "TIDE_UDP_IO": "16", "TIDE_RX_WIDTH": "16", "TIDE_RX_ADAPTIVE": "off", "TIDE_RX_LAZY_LIMITS": "off", "TIDE_TX_EARLY_UNLOCK": "off", "TIDE_TX_SHARDED_POOL": "off", "TIDE_UDP_SPLIT_RELIABLE": "off", "TIDE_TX_QUEUE": "0", "TIDE_TX_SIZE_CLASSES": "off", "TIDE_TX_RING": "0", "TIDE_TX_RING_CACHE": "off", "TIDE_TX_RING_WAKE_GATE": "off", "TIDE_TX_RING_COMPLETION_BURST": "off", "TIDE_TX_RING_READ_BURST": "off", "TIDE_TX_RING_SPARSE": "off", "TIDE_TX_RING_COALESCE": "off", "TIDE_TX_RING_FUSED_WAKE": "off", "TIDE_TX_RING_GROUP_SEND": "off", "TIDE_TX_RING_QUANTUM": "4", "TIDE_TX_RING_PUBLISH": "1", "TIDE_TX_RING_RETRY_NOTIFY": "1", "TIDE_TX_RING_DRAIN_ONCE": "off", "TIDE_TX_TICK_BARRIER": "end", "TIDE_TX_DRAIN_WAIT": "reference", "TIDE_PIN_LAYOUT": "off", "TIDE_PIN_SERVICE_CORES": "1", "TIDE_TX_DIRTY_FLUSH": "off", "TIDE_TX_RECYCLE_TRY": "off", "TIDE_TX_RECYCLE_STAGE": "off", "TIDE_TX_SHARED_CLASSES": "off", "TIDE_TX_RECYCLE_AFFINE": "off", "TIDE_TX_RECYCLE_REVERSE": "0", "TIDE_TX_REVERSE_SYNC": "tracked", "TIDE_TX_CLASS_REFILL": "8", "TIDE_TX_BATCH_CACHE": "0", "TIDE_TX_LAZY_QUEUE": "off", "TIDE_TX_DIRECT_PACK": "off", "TIDE_TX_PLANNED_PACK": "off", "TIDE_TX_SHARED_STATE": "off", "TIDE_REL_ACK_FAST": "off", "TIDE_REL_ACK_OWNER": "off", "TIDE_REL_ACK_CLEAR": "off", "TIDE_REL_SCAN": "scalar", "TIDE_TX_SINGLE_PACK": "off", "TIDE_TX_SCATTER": "off", "TIDE_TX_QUEUED_SCATTER": "off", "TIDE_TX_SNAPSHOT_MOVE": "off", "TIDE_TX_IOV_REUSE": "off", "TIDE_TX_DESC": "stack", "TIDE_TX_SHARED_GSO": "off", "TIDE_TX_BATCH_CLASSIFY": "off", "TIDE_TX_CONTIG_SEND": "off", "TIDE_TX_SCATTER_COMPACT": "off", "TIDE_TX_SCATTER_POOL": "off", "TIDE_NET_STATS_BATCH": "off", "TIDE_TX_RESEND_HINT": "off", "TIDE_REL_BODY": "vec", "TIDE_REL_EVENT_MOVE": "off", "TIDE_RX_FLAT_REORDER": "off", "TIDE_FISH_RECYCLE": "off", "TIDE_FISH_EVENT_MOVE": "off", "TIDE_FISH_SESSIONS": "hash", "TIDE_FISH_DEADLINES": "tree", "TIDE_FISH_MEMBERS": "vec", "TIDE_FISH_DEPARTED": "tokens", "TIDE_FISH_CREW_SCRATCH": "vec", "TIDE_FISH_INVITES": "hash", "TIDE_ACCOUNT_KEYS": "text", "TIDE_PROGRESS_ROWS": "dense", "TIDE_RANK_BOARD": "sort", "TIDE_FISH_TABLES": "off", "TIDE_RX_INDEX": "hash", "TIDE_RX_DESC_REUSE": "off", "TIDE_RX_BUFFER_LAYOUT": "full", "TIDE_UDP_RCVBUF": "33554432", "TIDE_UDP_SNDBUF": "33554432", "TIDE_UDP_BUSY_POLL": "0", "TIDE_RX_BUDGET": "256", "TIDE_RX_POLL_MS": "20", "TIDE_GRID_PREFETCH": "0", "TIDE_RX_GRO": "off", "TIDE_RX_IDLE_INDEX": "off", "TIDE_RX_BATCH_CLOCK": "off", "TIDE_RX_READY_ONLY": "off", "TIDE_RX_FAST_FRAME": "off", "TIDE_RX_FAST_DATA": "off", "TIDE_RX_INBOX_SWAP": "off", "TIDE_RX_INBOX_BATCHES": "0", "TIDE_RX_REORDER_HINT": "off", "TIDE_GRID_PARALLEL": "0", "TIDE_WORD_FAST": "off"}
# Newly registered keys use the historical Rust defaults when reading an old
# tune.py configuration. Unknown keys and missing older keys still fail.
RESEARCH_DEFAULTS = {
    "TIDE_TILE_PREP": "reference",
    "TIDE_TILE_EXTENT_DELTA": "off",
    "TIDE_TILE_EXTENT_LOOKUP": "binary",
    "TIDE_TILE_BULK_UNION": "off",
    "TIDE_TILE_HYBRID": "off",
    "TIDE_TX_COMMON_SCATTER": "off",
    "TIDE_TX_GROUPED_SCATTER": "off",
    "TIDE_TX_GROUP_SHAPE_REUSE": "off",
    "TIDE_TX_PLAN_HOT_REUSE": "off",
    "TIDE_FAN_SPATIAL_DELTA": "off",
    "TIDE_FAN_SPATIAL_ADAPTIVE": "off",
    "TIDE_FAN_SPATIAL_STEAL": "0",
    "TIDE_FAN_SPATIAL_COST": "smoothed",
    "TIDE_FAN_SPATIAL_STEAL_COST": "count",
    "TIDE_TILE_REPRESENTATIVES": "both",
    "TIDE_TILE_HORIZON": "off",
    "TIDE_TILE_BIN_LOOKUP": "off",
    "TIDE_TX_PARTIAL_SCATTER": "0",
    "TIDE_TX_SHARED_REUSE": "off",
    "TIDE_FANOUT_COUNTERS": "0",
    "TIDE_AOI_HISTORY": "off",
    "TIDE_SURVEY_SPLIT": "off",
    "TIDE_TX_READY_GROUP": "0",
    "TIDE_TX_RELIABLE_GSO": "40",
    "TIDE_TX_BATCH_WIDTH": "32",
    "TIDE_TX_BATCH_BYTES": "0",
    "TIDE_TX_SELECTION_PLAN": "off",
    "TIDE_TX_INLINE_SNAPSHOT": "off",
    "TIDE_PORT_COST": "work",
    "TIDE_PORT_PARTITION": "dynamic",
    "TIDE_CURRENT": "off",
    "TIDE_SPAWN_CLEAR_ROUTE": "off",
    "TIDE_PORT_PIPELINE":"off",
    "TIDE_FAN_PREFETCH":"off",
    "TIDE_TX_PREDICTIVE":"off",
    "TIDE_SURVEY_CONVERGENCE":"off",
    "TIDE_TX_TAIL_OVERLAP":"off",
    "TIDE_WORKER_DIAGNOSTICS":"off",
    "TIDE_FAN_PORT_ADAPTIVE": "off",
    "TIDE_FAN_EARLY_RANGES": "0",
    "TIDE_FAN_SPATIAL_PARTITION": "nearest",
    "TIDE_TX_PLAN_MEMO": "off",
    "TIDE_TX_HEADER_REUSE": "off",
    "TIDE_TX_SCATTER_FUSED": "off",
    "TIDE_TX_FRAME_POOL": "off",
    "TIDE_TX_SHARED_BODY_POOL": "off",
    "TIDE_TX_INLINE_LOCAL_POOL": "off",
    "TIDE_TX_INLINE_OWNER_BANK": "off",
    "TIDE_TX_INLINE_BODY_BANK": "off",
    "TIDE_TX_REL_META_POOL": "off",
    "TIDE_TX_RESOLVE_ONCE": "off",
    "TIDE_TX_CACHE_DIRTY": "off",
    "TIDE_MEM_CLEAR": "reference",
    "TIDE_VIEW_REUSE": "off",
    "TIDE_VIEW_DELTA": "off",
    "TIDE_VIEW_REPLAY": "reference",
    "TIDE_WIRE_REUSE": "off",
    "TIDE_WIRE_DENSE_SUFFIX": "off",
    "TIDE_SPATIAL_EVENTS": "off",
    "TIDE_PENDING_EXPIRY": "scan",
    "TIDE_TX_QUIET": "off",
}
DEFAULT.update(RESEARCH_DEFAULTS)
# These are mode selectors, not boolean toggles. Validate before the
# server is spawned so a typo cannot waste an entire benchmark attempt.
MODE_VALUES = {
    "TIDE_TILE_PREP": {"reference", "certified"},
    "TIDE_TILE_EXTENT_DELTA": {"off", "on"},
    "TIDE_TILE_EXTENT_LOOKUP": {"binary", "adaptive"},
    "TIDE_TILE_BULK_UNION": {"off", "on"},
    "TIDE_TILE_HYBRID": {"off", "on"},
    "TIDE_TX_COMMON_SCATTER": {"off", "on"},
    "TIDE_TX_GROUPED_SCATTER": {"off", "on"},
    "TIDE_TX_GROUP_SHAPE_REUSE": {"off", "on"},
    "TIDE_TX_PLAN_HOT_REUSE": {"off", "on"},
    "TIDE_FAN_SPATIAL_DELTA": {"off", "on"},
    "TIDE_FAN_SPATIAL_ADAPTIVE": {"off", "on"},
    "TIDE_FAN_SPATIAL_STEAL": {"0", "8", "16", "32", "64", "128"},
    "TIDE_FAN_SPATIAL_COST": {"smoothed", "phase"},
    "TIDE_FAN_SPATIAL_STEAL_COST": {"count", "weighted"},
    "TIDE_TILE_REPRESENTATIVES": {"off", "exact", "grouped", "both"},
    "TIDE_TILE_HORIZON": {"off", "stationary", "guarded"},
    "TIDE_TILE_BIN_LOOKUP": {"off", "on"},
    "TIDE_TX_PARTIAL_SCATTER": {"0", "1"},
    "TIDE_TX_SHARED_REUSE": {"off", "repeat", "persistent"},
    "TIDE_FANOUT_COUNTERS": {"0", "1"},
    "TIDE_AOI_HISTORY": {"off", "survey"},
    "TIDE_SURVEY_SPLIT": {"on", "adaptive", "off"},
    "TIDE_TX_SELECTION_PLAN": {"off", "on"},
    "TIDE_TX_INLINE_SNAPSHOT": {"off", "on"},
    "TIDE_PORT_COST": {"work", "elapsed"},
    "TIDE_PORT_PARTITION": {"dynamic", "bounded"},
    "TIDE_CURRENT": {"off","on"},
    "TIDE_SPAWN_CLEAR_ROUTE": {"off","on"},
    "TIDE_PORT_PIPELINE":{"off","on"},
    "TIDE_FAN_PREFETCH":{"off","on"},
    "TIDE_TX_PREDICTIVE":{"off","on"},
    "TIDE_SURVEY_CONVERGENCE":{"off","on"},
    "TIDE_TX_TAIL_OVERLAP":{"off","on"},
    "TIDE_WORKER_DIAGNOSTICS":{"off","on"},
    "TIDE_FAN_PORT_ADAPTIVE": {"off", "on"},
    "TIDE_FAN_EARLY_RANGES": {"0","64","80","96","128"},
    "TIDE_FAN_SPATIAL_PARTITION": {"nearest", "minimax"},
    "TIDE_TX_PLAN_MEMO": {"off", "on"},
    "TIDE_TX_HEADER_REUSE": {"off", "on"},
    "TIDE_TX_SCATTER_FUSED": {"off", "on"},
    "TIDE_TX_FRAME_POOL": {"off", "on"},
    "TIDE_TX_SHARED_BODY_POOL": {"off", "on"},
    "TIDE_TX_INLINE_LOCAL_POOL": {"off", "on"},
    "TIDE_TX_INLINE_OWNER_BANK": {"off", "on"},
    "TIDE_TX_INLINE_BODY_BANK": {"off", "on"},
    "TIDE_TX_REL_META_POOL": {"off", "on"},
    "TIDE_TX_RESOLVE_ONCE": {"off", "on"},
    "TIDE_TX_CACHE_DIRTY": {"off", "on"},
    "TIDE_MEM_CLEAR": {"reference", "adaptive"},
    "TIDE_MEM_DEPARTURES": {"reference", "direct", "equal"},
    "TIDE_VIEW_REUSE": {"off", "stationary", "partial"},
    "TIDE_VIEW_DELTA": {"off", "on"},
    "TIDE_VIEW_REPLAY": {"reference", "bulk"},
    "TIDE_WIRE_REUSE": {"off", "on"},
    "TIDE_WIRE_DENSE_SUFFIX": {"off", "on"},
    "TIDE_SPATIAL_EVENTS": {"off", "event", "horizon"},
    "TIDE_PENDING_EXPIRY": {"scan", "indexed"},
    "TIDE_TX_QUIET": {"off", "empty", "deadline"},
    "TIDE_MOVEMENT": {"specialized", "reference", "table", "cached", "region", "certified"},
    "TIDE_REL_SCAN": {"scalar", "auto", "avx2"},
    "TIDE_REL_BODY": {"vec", "inline", "slab"},
    "TIDE_REL_EVENT_MOVE": {"off", "single", "shared"},
    "TIDE_TX_SHARED_STATE": {"off", "copy", "scatter"},
    "TIDE_PIN_LAYOUT": {"off", "physical", "split"},
    "TIDE_TX_DESC": {"stack", "rearm", "template"},
    "TIDE_TX_TICK_BARRIER": {"end", "pre-fanout"},
    "TIDE_TX_DRAIN_WAIT": {"reference", "round"},
    "TIDE_TX_REVERSE_SYNC": {"tracked", "untracked", "burst"},
    "TIDE_TILE_BULK": {"steady", "partial"},
    "TIDE_TILE_STATE_ORDER": {"reference", "common-first"},
    "TIDE_TX_RING_QUANTUM": {"4", "8", "16", "adaptive"},
}

def validate_mode(key, value):
    limits = {"TIDE_TX_BATCH_WIDTH": (1, 64), "TIDE_TX_BATCH_BYTES": (0, 4 << 20),
              "TIDE_TX_READY_GROUP": (0, 64), "TIDE_TX_RELIABLE_GSO": (40, 46)}
    if key in limits:
        lo, hi = limits[key]
        if not value.isascii() or not value.isdecimal() or not lo <= int(value) <= hi:
            raise ValueError(f"{key}={value}: expected integer in {lo}..{hi}")
    if key in MODE_VALUES and value not in MODE_VALUES[key]:
        raise ValueError(f"{key}={value}: expected one of {', '.join(sorted(MODE_VALUES[key]))}")

# One source of truth for the deployed candidate. The reference registry
# remains unchanged; named variants and --setting override the candidate.
def load_threshold(filename="threshold.env"):
    pairs = {}
    for line in (ENTRY / "config" / filename).read_text(encoding="utf-8").splitlines():
        if not line or line.startswith("#"):
            continue
        key, sep, value = line.partition("=")
        if not sep or not value or key in pairs:
            raise ValueError(f"invalid threshold setting: {line}")
        pairs[key] = value
    workers = int(pairs.pop("TIDE_WORKERS"))
    senders = int(pairs.pop("TIDE_SENDERS"))
    if workers < 1 or senders < 0 or not set(pairs) <= set(DEFAULT):
        raise ValueError("invalid threshold registry")
    for key, value in pairs.items():
        validate_mode(key, value)
    return pairs, workers, senders

THRESHOLD, THRESHOLD_WORKERS, THRESHOLD_SENDERS = load_threshold()
_LEGACY, LEGACY_WORKERS, LEGACY_SENDERS = load_threshold("threshold-legacy.env")
# A complete registry prevents new active settings leaking into historical
# one-factor experiments through a saved tuning config.
LEGACY_THRESHOLD = {**DEFAULT, **_LEGACY}
# Keep the same worker layout, tuning and terrain for each comparison.
BEFORE_PEAK = {**THRESHOLD, "TIDE_TX_PREDICTIVE":"off", "TIDE_SURVEY_CONVERGENCE":"off"}
BEFORE_TAIL = {**BEFORE_PEAK, "TIDE_TX_TAIL_OVERLAP":"off", "TIDE_FAN_PREFETCH":"off",
               "TIDE_WORKER_DIAGNOSTICS":"off"}
TAIL_CONTROL = {**BEFORE_TAIL, "TIDE_WORKER_DIAGNOSTICS":"on"}
BEFORE_CONVERGENCE = {**BEFORE_TAIL, "TIDE_SURVEY_SPLIT": "off", "TIDE_TX_READY_GROUP": "0",
                      "TIDE_TX_RELIABLE_GSO": "40", "TIDE_FAN_EARLY_RANGES": "0",
                      "TIDE_SPAWN_CLEAR_ROUTE": "off"}
# The active default is adaptive inline: exclusive port ownership when
# balanced, otherwise spatial minimax and weighted stealing. The async
# control explicitly disables port ownership and uses the 4+2 pipeline.
ACTIVE_ASYNC = {**THRESHOLD, "TIDE_FAN_PORT_ADAPTIVE": "off", "TIDE_PIN_LAYOUT": "physical",
                "TIDE_TX_RING": "32", "TIDE_TX_RING_PUBLISH": "2",
                "TIDE_TX_TICK_BARRIER": "pre-fanout",
                "TIDE_TX_RECYCLE_REVERSE": "8"}
ACTIVE_INLINE = {**THRESHOLD, "TIDE_FANOUT": "port-phase",
                 "TIDE_PIN_LAYOUT": "off", "TIDE_TX_RING": "0",
                 "TIDE_TX_QUEUED_SCATTER": "on", "TIDE_TX_INLINE_SNAPSHOT": "on",
                 "TIDE_TX_TICK_BARRIER": "end", "TIDE_TX_RECYCLE_REVERSE": "0",
                 "TIDE_TX_RING_PUBLISH": "1", "TIDE_PORT_COST": "elapsed"}
# The survey backend is an alternative to tile / per-view membership,
# not an extra layer. Disable unused geometry caches explicitly.
ACTIVE_SURVEY = {**THRESHOLD, "TIDE_AOI_HISTORY": "survey",
                 "TIDE_TILE_AOI": "0", "TIDE_VIEW_REUSE": "off",
                 "TIDE_TILE_HORIZON": "off"}
# Inline variants retain the same authoritative grid and protocol.
# Ring-only controls are explicitly disabled to isolate the delivery path.
INLINE_PORT = {**LEGACY_THRESHOLD, "TIDE_FANOUT": "port-phase",
               "TIDE_PIN_LAYOUT": "off", "TIDE_TX_RING": "0",
               "TIDE_TX_QUEUED_SCATTER": "off", "TIDE_TX_TICK_BARRIER": "end",
               "TIDE_TX_RECYCLE_REVERSE": "0", "TIDE_TX_RING_PUBLISH": "1"}
INLINE_WIDE = {**INLINE_PORT, "TIDE_TX_BATCH_WIDTH": "64"}
INLINE_BOUNDED = {**INLINE_WIDE, "TIDE_TX_BATCH_BYTES": "262144"}
INLINE_MEASURED = {**INLINE_BOUNDED, "TIDE_PORT_COST": "elapsed"}
PROFILES = {
    "default": {},
    "threshold": THRESHOLD,
    "threshold-active": THRESHOLD,
    "threshold-active-before-peak": BEFORE_PEAK,
    "threshold-active-predictive": {**BEFORE_PEAK, "TIDE_TX_PREDICTIVE":"on"},
    "threshold-active-dense": {**BEFORE_PEAK, "TIDE_SURVEY_CONVERGENCE":"on"},
    "threshold-active-before-tail": BEFORE_TAIL,
    "threshold-active-tail-control": TAIL_CONTROL,
    "threshold-active-tail-only": {**TAIL_CONTROL, "TIDE_TX_TAIL_OVERLAP":"on"},
    "threshold-active-prefetch-only": {**TAIL_CONTROL, "TIDE_FAN_PREFETCH":"on"},
    "threshold-active-tail-combined": {**TAIL_CONTROL, "TIDE_TX_TAIL_OVERLAP":"on",
                                       "TIDE_FAN_PREFETCH":"on"},
    "threshold-active-control": BEFORE_CONVERGENCE,
    "threshold-active-ready40": {**BEFORE_CONVERGENCE, "TIDE_TX_READY_GROUP": "64"},
    "threshold-active-ready46": {**BEFORE_CONVERGENCE, "TIDE_TX_READY_GROUP": "64",
                                 "TIDE_TX_RELIABLE_GSO": "46"},
    "threshold-active-split": {**BEFORE_CONVERGENCE, "TIDE_SURVEY_SPLIT": "on"},
    "threshold-active-adaptive-split": {**BEFORE_CONVERGENCE, "TIDE_SURVEY_SPLIT": "adaptive"},
    "threshold-active-ranges": {**BEFORE_CONVERGENCE, "TIDE_FAN_EARLY_RANGES": "80"},
    "threshold-active-route": {**BEFORE_CONVERGENCE, "TIDE_SPAWN_CLEAR_ROUTE": "on"},
    "threshold-async-active": ACTIVE_ASYNC,
    "threshold-active-no-grouped": {**THRESHOLD, "TIDE_TX_GROUPED_SCATTER": "off"},
    "threshold-active-no-group-shape": {**THRESHOLD, "TIDE_TX_GROUP_SHAPE_REUSE": "off"},
    "threshold-active-no-hot-plan": {**THRESHOLD, "TIDE_TX_PLAN_HOT_REUSE": "off"},
    "threshold-active-no-body-pool": {**THRESHOLD, "TIDE_TX_SHARED_BODY_POOL": "off"},
    "threshold-active-small-inline-pool": {**THRESHOLD, "TIDE_TX_INLINE_LOCAL_POOL": "off"},
    "threshold-active-no-inline-owner-bank": {**THRESHOLD, "TIDE_TX_INLINE_OWNER_BANK": "off"},
    "threshold-active-no-inline-body-bank": {**THRESHOLD, "TIDE_TX_INLINE_BODY_BANK": "off"},
    "threshold-active-reference-fragments": {**THRESHOLD, "TIDE_TX_SCATTER_FUSED": "off"},
    "threshold-active-per-plan-owners": {**THRESHOLD, "TIDE_TX_INLINE_BODY_BANK": "off", "TIDE_TX_INLINE_OWNER_BANK": "off"},
    "threshold-active-old-owner-pools": {**THRESHOLD, "TIDE_TX_SHARED_BODY_POOL": "off", "TIDE_TX_INLINE_LOCAL_POOL": "off"},
    "threshold-active-old-plan-metadata": {**THRESHOLD, "TIDE_TX_GROUP_SHAPE_REUSE": "off", "TIDE_TX_PLAN_HOT_REUSE": "off"},
    "threshold-active-spatial-only": {**THRESHOLD, "TIDE_FAN_PORT_ADAPTIVE": "off"},
    "threshold-active-no-view-delta": {**THRESHOLD, "TIDE_VIEW_DELTA": "off"},
    "threshold-active-full-extents": {**THRESHOLD, "TIDE_TILE_EXTENT_DELTA": "off"},
    "threshold-active-binary-extents": {**THRESHOLD, "TIDE_TILE_EXTENT_LOOKUP": "binary"},
    "threshold-active-wire-restart": {**THRESHOLD, "TIDE_WIRE_DENSE_SUFFIX": "off"},
    "threshold-active-reference-replay": {**THRESHOLD, "TIDE_VIEW_REPLAY": "reference"},
    "threshold-active-old-view-prep": {**THRESHOLD, "TIDE_VIEW_DELTA": "off", "TIDE_VIEW_REPLAY": "reference"},
    "threshold-active-port-dynamic": {**THRESHOLD, "TIDE_PORT_PARTITION": "dynamic"},
    "threshold-active-no-steal": {**THRESHOLD, "TIDE_FAN_PORT_ADAPTIVE": "off", "TIDE_FAN_SPATIAL_STEAL": "0"},
    "threshold-active-count-steal": {**THRESHOLD, "TIDE_FAN_PORT_ADAPTIVE": "off", "TIDE_FAN_SPATIAL_STEAL_COST": "count"},
    "threshold-active-smoothed-cost": {**THRESHOLD, "TIDE_FAN_PORT_ADAPTIVE": "off", "TIDE_FAN_SPATIAL_COST": "smoothed"},
    "threshold-active-old-cost": {**THRESHOLD, "TIDE_FAN_PORT_ADAPTIVE": "off", "TIDE_FAN_SPATIAL_COST": "smoothed", "TIDE_FAN_SPATIAL_STEAL_COST": "count"},
    "threshold-active-no-adaptive": {**THRESHOLD, "TIDE_FAN_PORT_ADAPTIVE": "off", "TIDE_FAN_SPATIAL_ADAPTIVE": "off"},
    "threshold-active-static-ranges": {**THRESHOLD, "TIDE_FAN_PORT_ADAPTIVE": "off", "TIDE_FAN_SPATIAL_ADAPTIVE": "off", "TIDE_FAN_SPATIAL_STEAL": "0"},
    "threshold-active-no-delta": {**THRESHOLD, "TIDE_FAN_PORT_ADAPTIVE": "off", "TIDE_FAN_SPATIAL_DELTA": "off"},
    "threshold-legacy": LEGACY_THRESHOLD,
    "threshold-inline-active": ACTIVE_INLINE,
    "threshold-survey-active": ACTIVE_SURVEY,
    "threshold-inline-survey-active": {**ACTIVE_INLINE, "TIDE_AOI_HISTORY": "survey",
                                       "TIDE_TILE_AOI": "0", "TIDE_VIEW_REUSE": "off",
                                       "TIDE_TILE_HORIZON": "off"},
    "threshold-persistent-active": {**THRESHOLD, "TIDE_TX_SHARED_REUSE": "persistent"},
    "threshold-inline-persistent-active": {**ACTIVE_INLINE, "TIDE_TX_SHARED_REUSE": "persistent"},
    "threshold-active-no-memo": {**THRESHOLD, "TIDE_TX_PLAN_MEMO": "off"},
    "threshold-active-no-byte-limit": {**THRESHOLD, "TIDE_TX_BATCH_BYTES": "0"},
    "threshold-active-32": {**THRESHOLD, "TIDE_TX_BATCH_WIDTH": "32"},
    "threshold-rel-meta-pool": {**LEGACY_THRESHOLD, "TIDE_TX_REL_META_POOL": "on"},
    "threshold-resolve-once": {**LEGACY_THRESHOLD, "TIDE_TX_RESOLVE_ONCE": "on"},
    "threshold-cache-dirty": {**LEGACY_THRESHOLD, "TIDE_TX_CACHE_DIRTY": "on"},
    "threshold-cache-resolved-dirty": {**LEGACY_THRESHOLD, "TIDE_TX_RESOLVE_ONCE": "on",
                                       "TIDE_TX_CACHE_DIRTY": "on"},
    "threshold-cache-full": {**LEGACY_THRESHOLD, "TIDE_TX_RESOLVE_ONCE": "on",
                             "TIDE_TX_CACHE_DIRTY": "on", "TIDE_TX_PLAN_MEMO": "on",
                             "TIDE_TX_FRAME_POOL": "on"},
    "threshold-tx-reuse-all": {**LEGACY_THRESHOLD, "TIDE_TX_RESOLVE_ONCE": "on",
                               "TIDE_TX_CACHE_DIRTY": "on", "TIDE_TX_PLAN_MEMO": "on",
                               "TIDE_TX_FRAME_POOL": "on", "TIDE_TX_HEADER_REUSE": "on",
                               "TIDE_TX_REL_META_POOL": "on"},
    "threshold-inline-tx-reuse-all": {**INLINE_MEASURED, "TIDE_TX_INLINE_SNAPSHOT": "on",
                                      "TIDE_TX_QUEUED_SCATTER": "on", "TIDE_TX_RESOLVE_ONCE": "on",
                                      "TIDE_TX_CACHE_DIRTY": "on", "TIDE_TX_PLAN_MEMO": "on",
                                      "TIDE_TX_FRAME_POOL": "on", "TIDE_TX_HEADER_REUSE": "on",
                                      "TIDE_TX_REL_META_POOL": "on"},
    "threshold-header-reuse": {**LEGACY_THRESHOLD, "TIDE_TX_HEADER_REUSE": "on"},
    "threshold-frame-pool": {**LEGACY_THRESHOLD, "TIDE_TX_FRAME_POOL": "on"},
    "threshold-buffer-reuse": {**LEGACY_THRESHOLD, "TIDE_TX_HEADER_REUSE": "on",
                               "TIDE_TX_FRAME_POOL": "on"},
    "threshold-mem-clear": {**LEGACY_THRESHOLD, "TIDE_MEM_CLEAR": "adaptive"},
    "threshold-mem-equal": {**LEGACY_THRESHOLD, "TIDE_MEM_DEPARTURES": "equal"},
    "threshold-mem-direct-control": {**LEGACY_THRESHOLD, "TIDE_MEM_DEPARTURES": "direct"},
    "threshold-mem-bulk": {**LEGACY_THRESHOLD, "TIDE_MEM_CLEAR": "adaptive",
                          "TIDE_MEM_DEPARTURES": "equal"},
    "threshold-buffer-memo": {**LEGACY_THRESHOLD, "TIDE_TX_HEADER_REUSE": "on",
                              "TIDE_TX_FRAME_POOL": "on", "TIDE_TX_PLAN_MEMO": "on"},
    "threshold-inline-buffer-reuse": {**INLINE_MEASURED, "TIDE_TX_HEADER_REUSE": "on",
                                     "TIDE_TX_FRAME_POOL": "on"},
    "threshold-minimax": {**LEGACY_THRESHOLD, "TIDE_FAN_SPATIAL_PARTITION": "minimax"},
    "threshold-memo": {**LEGACY_THRESHOLD, "TIDE_TX_PLAN_MEMO": "on"},
    "threshold-minimax-memo": {**LEGACY_THRESHOLD, "TIDE_FAN_SPATIAL_PARTITION": "minimax",
                               "TIDE_TX_PLAN_MEMO": "on"},
    "threshold-inline-memo": {**INLINE_MEASURED, "TIDE_TX_PLAN_MEMO": "on"},
    "threshold-inline-snapshot-memo": {**INLINE_MEASURED, "TIDE_TX_INLINE_SNAPSHOT": "on",
                                       "TIDE_TX_QUEUED_SCATTER": "on", "TIDE_TX_PLAN_MEMO": "on"},
    "threshold-inline": INLINE_PORT,
    "threshold-inline-wide": INLINE_WIDE,
    "threshold-inline-bounded": INLINE_BOUNDED,
    "threshold-inline-measured": INLINE_MEASURED,
    "threshold-inline-history": {**INLINE_MEASURED, "TIDE_AOI_HISTORY": "survey"},
    "threshold-inline-snapshot": {**INLINE_MEASURED, "TIDE_TX_INLINE_SNAPSHOT": "on",
                                  "TIDE_TX_QUEUED_SCATTER": "on"},
    "threshold-inline-copy": {**INLINE_MEASURED, "TIDE_TX_SHARED_STATE": "copy"},
    "threshold-async-wide": {**LEGACY_THRESHOLD, "TIDE_TX_BATCH_WIDTH": "64"},
    "threshold-async-bounded": {**LEGACY_THRESHOLD, "TIDE_TX_BATCH_WIDTH": "64",
                                "TIDE_TX_BATCH_BYTES": "262144"},
    "threshold-history": {**LEGACY_THRESHOLD, "TIDE_AOI_HISTORY": "survey"},
    "threshold-port-phase": {**LEGACY_THRESHOLD, "TIDE_FANOUT": "port-phase"},
    "threshold-history-port-phase": {**LEGACY_THRESHOLD, "TIDE_AOI_HISTORY": "survey", "TIDE_FANOUT": "port-phase"},
    "threshold-reference": {**LEGACY_THRESHOLD, "TIDE_TILE_PREP": "reference", "TIDE_TILE_BIN_LOOKUP": "off"},
    "threshold-certified": {**LEGACY_THRESHOLD, "TIDE_TILE_PREP": "certified", "TIDE_TILE_BIN_LOOKUP": "off"},
    "threshold-bin": {**LEGACY_THRESHOLD, "TIDE_TILE_PREP": "certified", "TIDE_TILE_BIN_LOOKUP": "on"},
    "threshold-copy": {**LEGACY_THRESHOLD, "TIDE_TX_SHARED_STATE": "copy", "TIDE_TX_QUEUED_SCATTER": "off"},
    "threshold-no-shared": {**LEGACY_THRESHOLD, "TIDE_TX_SHARED_STATE": "off", "TIDE_TX_QUEUED_SCATTER": "off"},
    "threshold-no-tile": {**LEGACY_THRESHOLD, "TIDE_TILE_AOI": "0"},
    "threshold-symmetric": {**LEGACY_THRESHOLD, "TIDE_TILE_SYMMETRIC": "on"},
    "threshold-avx512": {**LEGACY_THRESHOLD, "TIDE_AOI": "avx512"},
    "threshold-unpinned": {**LEGACY_THRESHOLD, "TIDE_PIN_LAYOUT": "off"},
    "threshold-no-overlap": {**LEGACY_THRESHOLD, "TIDE_TX_TICK_BARRIER": "end"},
    "threshold-control": {"TIDE_UDP_IO": THRESHOLD["TIDE_UDP_IO"], "TIDE_PIN_LAYOUT": THRESHOLD["TIDE_PIN_LAYOUT"]},
    "scalar": {"TIDE_AOI": "scalar"},
    "avx2": {"TIDE_AOI": "avx2"},
    "avx2-asm": {"TIDE_AOI": "avx2-asm"},
    "avx2-asm-bounds": {"TIDE_AOI": "avx2-asm", "TIDE_CELL_BOUNDS": "on"},
    "avx512": {"TIDE_AOI": "avx512"},
    "aoi-batch-32": {"TIDE_AOI_BATCH": "32"},
    "aoi-batch-64": {"TIDE_AOI_BATCH": "64"},
    "aoi-batch-asm": {"TIDE_AOI": "avx2-asm", "TIDE_AOI_BATCH": "64"},
    "aoi-batch-avx512": {"TIDE_AOI": "avx512", "TIDE_AOI_BATCH": "64"},
    "aoi-batch-runs": {"TIDE_AOI_BATCH": "64", "TIDE_MEMBERSHIP": "word-runs", "TIDE_CELL_BOUNDS": "subcell"},
    "aoi-batch-shared": {"TIDE_AOI_BATCH": "64", "TIDE_SHARED_AOI": "4", "TIDE_GROUP_AOI": "4", "TIDE_FANOUT": "affine-balanced"},
    "radix": {"TIDE_GRID_SORT": "radix"},
    "radix-fused": {"TIDE_GRID_SORT": "radix-fused"},
    "grid-hierarchical": {"TIDE_GRID_SORT": "hierarchical"},
    "grid-packed-hierarchical": {"TIDE_GRID_RECORD": "packed", "TIDE_GRID_SORT": "hierarchical"},
    "grid-radix-parallel": {"TIDE_GRID_SORT": "radix-parallel"},
    "grid-hierarchical-parallel": {"TIDE_GRID_SORT": "hierarchical-parallel"},
    "grid-packed-radix-parallel": {"TIDE_GRID_RECORD": "packed", "TIDE_GRID_SORT": "radix-parallel"},
    "grid-packed-hierarchical-parallel": {"TIDE_GRID_RECORD": "packed", "TIDE_GRID_SORT": "hierarchical-parallel"},
    "grid-packed-parallel-all": {"TIDE_GRID_RECORD": "packed", "TIDE_GRID_SORT": "radix-parallel", "TIDE_GRID_PARALLEL": "4096", "TIDE_GRID_LOOKUP": "persistent"},
    "grid-persistent": {"TIDE_GRID_LOOKUP": "persistent"},
    "grid-incremental-persistent": {"TIDE_GRID_RECORD": "incremental", "TIDE_GRID_LOOKUP": "persistent"},
    "grid-hierarchical-persistent": {"TIDE_GRID_RECORD": "packed", "TIDE_GRID_SORT": "hierarchical", "TIDE_GRID_LOOKUP": "persistent"},
    "grid-bitmap": {"TIDE_GRID_LOOKUP": "bitmap"},
    "grid-bitmap-bounds": {"TIDE_GRID_LOOKUP": "bitmap", "TIDE_CELL_BOUNDS": "on"},
    "grid-packed-fused": {"TIDE_GRID_RECORD": "packed", "TIDE_GRID_SORT": "radix-fused"},
    "grid-packed-fused-bitmap": {"TIDE_GRID_RECORD": "packed", "TIDE_GRID_SORT": "radix-fused", "TIDE_GRID_LOOKUP": "bitmap"},
    "binary": {"TIDE_GRID_LOOKUP": "binary"},
    "rx-single": {"TIDE_RX_BATCH": "0"},
    "rx-fast-frame": {"TIDE_RX_FAST_FRAME": "on"},
    "rx-inbox-swap": {"TIDE_RX_INBOX_SWAP": "on"},
    "rx-inbox-batches-8": {"TIDE_RX_INBOX_BATCHES": "8"},
    "rx-inbox-batches-32": {"TIDE_RX_INBOX_BATCHES": "32"},
    "rx-inbox-batches-64": {"TIDE_RX_INBOX_BATCHES": "64"},
    "rx-reorder-hint": {"TIDE_RX_REORDER_HINT": "on"},
    "rx-reorder-hint-flat": {"TIDE_RX_REORDER_HINT": "on", "TIDE_RX_FLAT_REORDER": "on"},
    "rx-owned-ingress": {"TIDE_RX_INBOX_BATCHES": "32", "TIDE_RX_REORDER_HINT": "on", "TIDE_RX_FAST_FRAME": "on"},
    "rx-owned-grouped": {"TIDE_RX_INBOX_BATCHES": "32", "TIDE_RX_REORDER_HINT": "on", "TIDE_RX_FAST_FRAME": "on", "TIDE_UDP_IO": "4", "TIDE_RX_READY_ONLY": "on", "TIDE_RX_INDEX": "direct", "TIDE_UDP_SPLIT_RELIABLE": "on"},
    "rx-fast-ingress": {"TIDE_RX_FAST_FRAME": "on", "TIDE_RX_INBOX_SWAP": "on"},
    "rx-fast-grouped": {"TIDE_RX_FAST_FRAME": "on", "TIDE_RX_INBOX_SWAP": "on", "TIDE_UDP_IO": "4", "TIDE_RX_READY_ONLY": "on", "TIDE_RX_INDEX": "direct", "TIDE_UDP_SPLIT_RELIABLE": "on"},
    "rx-width-8": {"TIDE_RX_WIDTH": "8"},
    "rx-width-32": {"TIDE_RX_WIDTH": "32"},
    "rx-width-64": {"TIDE_RX_WIDTH": "64"},
    "rx-adaptive-16": {"TIDE_RX_ADAPTIVE": "on", "TIDE_RX_WIDTH": "16"},
    "rx-adaptive-32": {"TIDE_RX_ADAPTIVE": "on", "TIDE_RX_WIDTH": "32"},
    "rx-adaptive-64": {"TIDE_RX_ADAPTIVE": "on", "TIDE_RX_WIDTH": "64"},
    "rx-adaptive-grouped": {"TIDE_RX_ADAPTIVE": "on", "TIDE_RX_WIDTH": "32", "TIDE_UDP_IO": "4", "TIDE_RX_DESC_REUSE": "on", "TIDE_RX_READY_ONLY": "on"},
    "rx-gro": {"TIDE_RX_GRO": "on"},
    "rx-gro-32": {"TIDE_RX_GRO": "on", "TIDE_RX_WIDTH": "32"},
    "rx-gro-direct": {"TIDE_RX_GRO": "on", "TIDE_RX_INDEX": "direct", "TIDE_UDP_SPLIT_RELIABLE": "on"},
    "udp-io-2": {"TIDE_UDP_IO": "2"},
    "udp-io-4": {"TIDE_UDP_IO": "4"},
    "udp-io-8": {"TIDE_UDP_IO": "8"},
    "rx-lazy-limits": {"TIDE_RX_LAZY_LIMITS": "on"},
    "tx-early-unlock": {"TIDE_TX_EARLY_UNLOCK": "on"},
    "udp-split-reliable": {"TIDE_UDP_SPLIT_RELIABLE": "on"},
    "tx-sharded-pool": {"TIDE_TX_SHARDED_POOL": "on"},
    "tx-queue-8": {"TIDE_TX_QUEUE": "8"},
    "tx-queue-32": {"TIDE_TX_QUEUE": "32"},
    "tx-queue-128": {"TIDE_TX_QUEUE": "128"},
    "tx-size-classes": {"TIDE_TX_SIZE_CLASSES": "on"},
    "tx-shared-classes-control": {"TIDE_TX_SIZE_CLASSES": "on", "TIDE_TX_SHARDED_POOL": "on"},
    "tx-recycle-affine": {"TIDE_TX_RING": "32", "TIDE_TX_SHARDED_POOL": "on", "TIDE_TX_RECYCLE_AFFINE": "on"},
    "tx-recycle-reverse-2": {"TIDE_TX_RING": "32", "TIDE_TX_SHARDED_POOL": "on", "TIDE_TX_RECYCLE_REVERSE": "2"},
    "tx-recycle-reverse-4": {"TIDE_TX_RING": "32", "TIDE_TX_SHARDED_POOL": "on", "TIDE_TX_RECYCLE_REVERSE": "4"},
    "tx-recycle-reverse-8": {"TIDE_TX_RING": "32", "TIDE_TX_SHARDED_POOL": "on", "TIDE_TX_RECYCLE_REVERSE": "8"},
    "tx-reverse-untracked": {"TIDE_TX_RING": "32", "TIDE_TX_SHARDED_POOL": "on", "TIDE_TX_RECYCLE_REVERSE": "8", "TIDE_TX_REVERSE_SYNC": "untracked"},
    "tx-reverse-burst": {"TIDE_TX_RING": "32", "TIDE_TX_SHARDED_POOL": "on", "TIDE_TX_RECYCLE_REVERSE": "8", "TIDE_TX_REVERSE_SYNC": "burst"},
    "tx-reverse-burst-local": {"TIDE_TX_RING": "32", "TIDE_TX_SHARDED_POOL": "on", "TIDE_TX_RECYCLE_REVERSE": "8", "TIDE_TX_REVERSE_SYNC": "burst", "TIDE_TX_SIZE_CLASSES": "on", "TIDE_TX_BATCH_CACHE": "8", "TIDE_TX_LAZY_QUEUE": "on", "TIDE_TX_RING_CACHE": "on", "TIDE_TX_RING_WAKE_GATE": "on", "TIDE_TX_RING_COMPLETION_BURST": "on", "TIDE_TX_RING_DRAIN_ONCE": "on", "TIDE_TX_DIRTY_FLUSH": "on"},
    "tx-recycle-reverse-16": {"TIDE_TX_RING": "32", "TIDE_TX_SHARDED_POOL": "on", "TIDE_TX_RECYCLE_REVERSE": "16"},
    "tx-recycle-reverse-32": {"TIDE_TX_RING": "32", "TIDE_TX_SHARDED_POOL": "on", "TIDE_TX_RECYCLE_REVERSE": "32"},
    "tx-recycle-reverse-classes": {"TIDE_TX_RING": "32", "TIDE_TX_SHARDED_POOL": "on", "TIDE_TX_RECYCLE_REVERSE": "8", "TIDE_TX_SIZE_CLASSES": "on", "TIDE_TX_BATCH_CACHE": "8", "TIDE_TX_LAZY_QUEUE": "on"},
    "tx-recycle-reverse-local": {"TIDE_TX_RING": "32", "TIDE_TX_SHARDED_POOL": "on", "TIDE_TX_RECYCLE_REVERSE": "8", "TIDE_TX_SIZE_CLASSES": "on", "TIDE_TX_BATCH_CACHE": "8", "TIDE_TX_LAZY_QUEUE": "on", "TIDE_TX_RING_CACHE": "on", "TIDE_TX_RING_WAKE_GATE": "on", "TIDE_TX_RING_COMPLETION_BURST": "on", "TIDE_TX_RING_DRAIN_ONCE": "on", "TIDE_TX_DIRTY_FLUSH": "on"},
    "tx-recycle-affine-classes": {"TIDE_TX_RING": "32", "TIDE_TX_SHARDED_POOL": "on", "TIDE_TX_RECYCLE_AFFINE": "on", "TIDE_TX_SIZE_CLASSES": "on", "TIDE_TX_SHARED_CLASSES": "on"},
    "tx-recycle-affine-staged": {"TIDE_TX_RING": "32", "TIDE_TX_SHARDED_POOL": "on", "TIDE_TX_RECYCLE_AFFINE": "on", "TIDE_TX_RECYCLE_STAGE": "on", "TIDE_TX_RECYCLE_TRY": "on"},
    "tx-recycle-affine-local": {"TIDE_TX_RING": "32", "TIDE_TX_SHARDED_POOL": "on", "TIDE_TX_RECYCLE_AFFINE": "on", "TIDE_TX_SIZE_CLASSES": "on", "TIDE_TX_SHARED_CLASSES": "on", "TIDE_TX_RECYCLE_STAGE": "on", "TIDE_TX_BATCH_CACHE": "8", "TIDE_TX_LAZY_QUEUE": "on", "TIDE_TX_RING_CACHE": "on", "TIDE_TX_DIRTY_FLUSH": "on"},
    "tx-shared-classes-1": {"TIDE_TX_SIZE_CLASSES": "on", "TIDE_TX_SHARDED_POOL": "on", "TIDE_TX_SHARED_CLASSES": "on", "TIDE_TX_CLASS_REFILL": "1"},
    "tx-shared-classes-4": {"TIDE_TX_SIZE_CLASSES": "on", "TIDE_TX_SHARDED_POOL": "on", "TIDE_TX_SHARED_CLASSES": "on", "TIDE_TX_CLASS_REFILL": "4"},
    "tx-shared-classes-8": {"TIDE_TX_SIZE_CLASSES": "on", "TIDE_TX_SHARDED_POOL": "on", "TIDE_TX_SHARED_CLASSES": "on", "TIDE_TX_CLASS_REFILL": "8"},
    "tx-shared-classes-16": {"TIDE_TX_SIZE_CLASSES": "on", "TIDE_TX_SHARDED_POOL": "on", "TIDE_TX_SHARED_CLASSES": "on", "TIDE_TX_CLASS_REFILL": "16"},
    "tx-shared-classes-32": {"TIDE_TX_SIZE_CLASSES": "on", "TIDE_TX_SHARDED_POOL": "on", "TIDE_TX_SHARED_CLASSES": "on", "TIDE_TX_CLASS_REFILL": "32"},
    "tx-shared-classes-staged": {"TIDE_TX_SIZE_CLASSES": "on", "TIDE_TX_SHARDED_POOL": "on", "TIDE_TX_SHARED_CLASSES": "on", "TIDE_TX_RECYCLE_STAGE": "on", "TIDE_TX_RECYCLE_TRY": "on"},
    "tx-classified-local-all": {"TIDE_TX_SIZE_CLASSES": "on", "TIDE_TX_SHARDED_POOL": "on", "TIDE_TX_SHARED_CLASSES": "on", "TIDE_TX_RECYCLE_STAGE": "on", "TIDE_TX_BATCH_CACHE": "8", "TIDE_TX_LAZY_QUEUE": "on", "TIDE_TX_RING": "32", "TIDE_TX_DIRTY_FLUSH": "on"},
    "tx-ring-8": {"TIDE_TX_RING": "8"},
    "tx-ring-32": {"TIDE_TX_RING": "32"},
    "tx-ring-cache-8": {"TIDE_TX_RING": "8", "TIDE_TX_RING_CACHE": "on"},
    "tx-ring-cache-32": {"TIDE_TX_RING": "32", "TIDE_TX_RING_CACHE": "on"},
    "tx-ring-wake-gate": {"TIDE_TX_RING": "32", "TIDE_TX_RING_WAKE_GATE": "on"},
    "tx-ring-completion-burst": {"TIDE_TX_RING": "32", "TIDE_TX_RING_COMPLETION_BURST": "on"},
    "tx-ring-wake-burst": {"TIDE_TX_RING": "32", "TIDE_TX_RING_WAKE_GATE": "on", "TIDE_TX_RING_COMPLETION_BURST": "on"},
    "tx-ring-sparse": {"TIDE_TX_RING": "32", "TIDE_TX_RING_SPARSE": "on"},
    "tx-ring-coalesce": {"TIDE_TX_RING": "32", "TIDE_TX_RING_SPARSE": "on", "TIDE_TX_RING_COALESCE": "on"},
    "tx-ring-coalesce-gate": {"TIDE_TX_RING": "32", "TIDE_TX_RING_SPARSE": "on", "TIDE_TX_RING_COALESCE": "on", "TIDE_TX_RING_WAKE_GATE": "on"},
    "tx-ring-fused-wake": {"TIDE_TX_RING": "32", "TIDE_TX_RING_SPARSE": "on", "TIDE_TX_RING_WAKE_GATE": "on", "TIDE_TX_RING_FUSED_WAKE": "on"},
    "tx-ring-quantum-8": {"TIDE_TX_RING": "32", "TIDE_TX_RING_QUANTUM": "8"},
    "tx-ring-quantum-16": {"TIDE_TX_RING": "32", "TIDE_TX_RING_QUANTUM": "16"},
    "tx-ring-quantum-adaptive": {"TIDE_TX_RING": "32", "TIDE_TX_RING_SPARSE": "on", "TIDE_TX_RING_QUANTUM": "adaptive"},
    "tx-ring-adaptive-fused": {"TIDE_TX_RING": "32", "TIDE_TX_RING_SPARSE": "on", "TIDE_TX_RING_QUANTUM": "adaptive", "TIDE_TX_RING_WAKE_GATE": "on", "TIDE_TX_RING_FUSED_WAKE": "on", "TIDE_TX_RING_READ_BURST": "on", "TIDE_TX_RING_COMPLETION_BURST": "on", "TIDE_TX_RING_GROUP_SEND": "on", "TIDE_TX_RING_CACHE": "on", "TIDE_TX_RING_DRAIN_ONCE": "on", "TIDE_TX_RING_PUBLISH": "4", "TIDE_TX_RING_RETRY_NOTIFY": "8"},
    "tx-ring-group-send": {"TIDE_TX_RING": "32", "TIDE_TX_RING_READ_BURST": "on", "TIDE_TX_RING_COMPLETION_BURST": "on", "TIDE_TX_RING_GROUP_SEND": "on"},
    "tx-ring-group-gso": {"TIDE_TX_RING": "32", "TIDE_TX_RING_READ_BURST": "on", "TIDE_TX_RING_COMPLETION_BURST": "on", "TIDE_TX_RING_GROUP_SEND": "on", "TIDE_TX_SHARED_GSO": "on"},
    "tx-ring-fused-group": {"TIDE_TX_RING": "32", "TIDE_TX_RING_SPARSE": "on", "TIDE_TX_RING_WAKE_GATE": "on", "TIDE_TX_RING_FUSED_WAKE": "on", "TIDE_TX_RING_READ_BURST": "on", "TIDE_TX_RING_COMPLETION_BURST": "on", "TIDE_TX_RING_GROUP_SEND": "on", "TIDE_TX_RING_CACHE": "on", "TIDE_TX_RING_DRAIN_ONCE": "on", "TIDE_TX_RING_PUBLISH": "4", "TIDE_TX_RING_RETRY_NOTIFY": "8"},
    "tx-ring-publish-2": {"TIDE_TX_RING": "32", "TIDE_TX_RING_PUBLISH": "2"},
    "tx-ring-publish-4": {"TIDE_TX_RING": "32", "TIDE_TX_RING_PUBLISH": "4"},
    "tx-ring-retry-8": {"TIDE_TX_RING": "32", "TIDE_TX_RING_RETRY_NOTIFY": "8"},
    "tx-ring-retry-64": {"TIDE_TX_RING": "32", "TIDE_TX_RING_RETRY_NOTIFY": "64"},
    "tx-ring-publish-sparse": {"TIDE_TX_RING": "32", "TIDE_TX_RING_PUBLISH": "4", "TIDE_TX_RING_RETRY_NOTIFY": "8", "TIDE_TX_RING_SPARSE": "on", "TIDE_TX_RING_COALESCE": "on", "TIDE_TX_RING_WAKE_GATE": "on", "TIDE_TX_RING_CACHE": "on", "TIDE_TX_RING_READ_BURST": "on", "TIDE_TX_RING_COMPLETION_BURST": "on", "TIDE_TX_RING_DRAIN_ONCE": "on"},
    "tx-ring-publish-reverse": {"TIDE_TX_RING": "32", "TIDE_TX_RING_PUBLISH": "4", "TIDE_TX_RING_RETRY_NOTIFY": "8", "TIDE_TX_RING_SPARSE": "on", "TIDE_TX_RING_COALESCE": "on", "TIDE_TX_RING_WAKE_GATE": "on", "TIDE_TX_RING_CACHE": "on", "TIDE_TX_RING_READ_BURST": "on", "TIDE_TX_RING_COMPLETION_BURST": "on", "TIDE_TX_RING_DRAIN_ONCE": "on", "TIDE_TX_SHARDED_POOL": "on", "TIDE_TX_RECYCLE_REVERSE": "8", "TIDE_TX_REVERSE_SYNC": "burst", "TIDE_TX_SIZE_CLASSES": "on", "TIDE_TX_BATCH_CACHE": "8", "TIDE_TX_LAZY_QUEUE": "on", "TIDE_TX_DIRTY_FLUSH": "on"},
    "tx-ring-sparse-gate": {"TIDE_TX_RING": "32", "TIDE_TX_RING_SPARSE": "on", "TIDE_TX_RING_WAKE_GATE": "on"},
    "tx-ring-read-burst": {"TIDE_TX_RING": "32", "TIDE_TX_RING_READ_BURST": "on"},
    "tx-ring-double-burst": {"TIDE_TX_RING": "32", "TIDE_TX_RING_READ_BURST": "on", "TIDE_TX_RING_COMPLETION_BURST": "on"},
    "tx-ring-sparse-burst": {"TIDE_TX_RING": "32", "TIDE_TX_RING_SPARSE": "on", "TIDE_TX_RING_READ_BURST": "on", "TIDE_TX_RING_COMPLETION_BURST": "on", "TIDE_TX_RING_WAKE_GATE": "on", "TIDE_TX_RING_CACHE": "on", "TIDE_TX_RING_DRAIN_ONCE": "on"},
    "tx-ring-sparse-reverse": {"TIDE_TX_RING": "32", "TIDE_TX_RING_SPARSE": "on", "TIDE_TX_RING_READ_BURST": "on", "TIDE_TX_RING_COMPLETION_BURST": "on", "TIDE_TX_RING_WAKE_GATE": "on", "TIDE_TX_RING_CACHE": "on", "TIDE_TX_RING_DRAIN_ONCE": "on", "TIDE_TX_SHARDED_POOL": "on", "TIDE_TX_RECYCLE_REVERSE": "8", "TIDE_TX_REVERSE_SYNC": "burst", "TIDE_TX_SIZE_CLASSES": "on", "TIDE_TX_BATCH_CACHE": "8", "TIDE_TX_LAZY_QUEUE": "on", "TIDE_TX_DIRTY_FLUSH": "on"},
    "tx-ring-cursors-all": {"TIDE_TX_RING": "32", "TIDE_TX_RING_CACHE": "on", "TIDE_TX_RING_WAKE_GATE": "on", "TIDE_TX_RING_COMPLETION_BURST": "on"},
    "tx-recycle-try": {"TIDE_TX_RECYCLE_TRY": "on", "TIDE_TX_SHARDED_POOL": "on"},
    "tx-recycle-stage": {"TIDE_TX_RECYCLE_STAGE": "on", "TIDE_TX_SHARDED_POOL": "on"},
    "tx-recycle-stage-try": {"TIDE_TX_RECYCLE_STAGE": "on", "TIDE_TX_RECYCLE_TRY": "on", "TIDE_TX_SHARDED_POOL": "on"},
    "tx-batch-cache-4": {"TIDE_TX_BATCH_CACHE": "4", "TIDE_TX_SHARDED_POOL": "on"},
    "tx-batch-cache-8": {"TIDE_TX_BATCH_CACHE": "8", "TIDE_TX_SHARDED_POOL": "on"},
    "tx-batch-cache-16": {"TIDE_TX_BATCH_CACHE": "16", "TIDE_TX_SHARDED_POOL": "on"},
    "tx-lazy-queue": {"TIDE_TX_LAZY_QUEUE": "on"},
    "tx-lazy-batches": {"TIDE_TX_LAZY_QUEUE": "on", "TIDE_TX_BATCH_CACHE": "8", "TIDE_TX_SHARDED_POOL": "on"},
    "tx-recycle-local-all": {"TIDE_TX_RECYCLE_STAGE": "on", "TIDE_TX_BATCH_CACHE": "8", "TIDE_TX_LAZY_QUEUE": "on", "TIDE_TX_SHARDED_POOL": "on", "TIDE_TX_RING": "32", "TIDE_TX_DIRTY_FLUSH": "on"},
    "tx-ring-recycle-try": {"TIDE_TX_RING": "32", "TIDE_TX_RECYCLE_TRY": "on", "TIDE_TX_SHARDED_POOL": "on"},
    "tx-ring-low-sync": {"TIDE_TX_RING": "32", "TIDE_TX_RING_CACHE": "on", "TIDE_TX_RING_WAKE_GATE": "on", "TIDE_TX_RING_COMPLETION_BURST": "on", "TIDE_TX_RECYCLE_TRY": "on", "TIDE_TX_SHARDED_POOL": "on"},
    "tx-dirty-flush": {"TIDE_TX_DIRTY_FLUSH": "on"},
    "tx-ring-drain-once": {"TIDE_TX_RING": "32", "TIDE_TX_RING_DRAIN_ONCE": "on"},
    "tx-ring-sparse-flush": {"TIDE_TX_RING": "32", "TIDE_TX_DIRTY_FLUSH": "on", "TIDE_TX_RING_DRAIN_ONCE": "on"},
    "tx-ring-low-sync-sparse": {"TIDE_TX_RING": "32", "TIDE_TX_RING_CACHE": "on", "TIDE_TX_RING_WAKE_GATE": "on", "TIDE_TX_RING_COMPLETION_BURST": "on", "TIDE_TX_RECYCLE_TRY": "on", "TIDE_TX_SHARDED_POOL": "on", "TIDE_TX_DIRTY_FLUSH": "on", "TIDE_TX_RING_DRAIN_ONCE": "on"},
    "tx-ring-cache-128": {"TIDE_TX_RING": "128", "TIDE_TX_RING_CACHE": "on"},
    "tx-ring-cache-pools": {"TIDE_TX_RING": "32", "TIDE_TX_RING_CACHE": "on", "TIDE_TX_SHARDED_POOL": "on", "TIDE_TX_SIZE_CLASSES": "on"},
    "tx-ring-128": {"TIDE_TX_RING": "128"},
    "tx-ring-pools": {"TIDE_TX_RING": "32", "TIDE_TX_SHARDED_POOL": "on", "TIDE_TX_SIZE_CLASSES": "on"},
    "tx-direct-pack": {"TIDE_TX_DIRECT_PACK": "on"},
    "tx-planned-pack": {"TIDE_TX_PLANNED_PACK": "on"},
    "tx-planned-direct": {"TIDE_TX_PLANNED_PACK": "on", "TIDE_TX_DIRECT_PACK": "on", "TIDE_TX_SIZE_CLASSES": "on"},
    "tx-planned-rings": {"TIDE_TX_PLANNED_PACK": "on", "TIDE_TX_RING": "32", "TIDE_TX_SHARDED_POOL": "on"},
    "rel-ack-fast": {"TIDE_REL_ACK_FAST": "on", "TIDE_UDP_SPLIT_RELIABLE": "on"},
    "rel-ack-owner": {"TIDE_REL_ACK_OWNER": "on", "TIDE_UDP_SPLIT_RELIABLE": "on"},
    "rel-ack-owner-fast": {"TIDE_REL_ACK_OWNER": "on", "TIDE_REL_ACK_FAST": "on", "TIDE_UDP_SPLIT_RELIABLE": "on"},
    "rel-ack-clear": {"TIDE_REL_ACK_CLEAR": "on"},
    "rel-scan-auto": {"TIDE_REL_SCAN": "auto"},
    "rel-scan-avx2": {"TIDE_REL_SCAN": "avx2"},
    "rel-scan-owner": {"TIDE_REL_SCAN": "auto", "TIDE_UDP_SPLIT_RELIABLE": "on", "TIDE_REL_ACK_OWNER": "on", "TIDE_REL_ACK_FAST": "on"},
    "rel-scan-hint": {"TIDE_REL_SCAN": "auto", "TIDE_TX_RESEND_HINT": "on"},
    "rel-ack-combined": {"TIDE_REL_ACK_OWNER": "on", "TIDE_REL_ACK_FAST": "on", "TIDE_REL_ACK_CLEAR": "on", "TIDE_UDP_SPLIT_RELIABLE": "on"},
    "tx-single-pack": {"TIDE_TX_SINGLE_PACK": "on"},
    "tx-state-count": {"TIDE_STATE_COUNT": "mask"},
    "tx-state-count-wide": {"TIDE_STATE_COUNT": "mask", "TIDE_AOI_BATCH": "64"},
    "rel-event-move": {"TIDE_REL_EVENT_MOVE": "single"},
    "rel-event-shared": {"TIDE_REL_EVENT_MOVE": "shared"},
    "rel-event-shared-inline": {"TIDE_REL_EVENT_MOVE": "shared", "TIDE_REL_BODY": "inline"},
    "tx-owned-counted": {"TIDE_REL_EVENT_MOVE": "shared", "TIDE_STATE_COUNT": "mask", "TIDE_TX_SINGLE_PACK": "on", "TIDE_TX_PLANNED_PACK": "on"},
    "tx-quiet-pack": {"TIDE_TX_SINGLE_PACK": "on", "TIDE_TX_PLANNED_PACK": "on", "TIDE_TX_RESEND_HINT": "on"},
    "tx-quiet-owner": {"TIDE_TX_SINGLE_PACK": "on", "TIDE_TX_PLANNED_PACK": "on", "TIDE_TX_RESEND_HINT": "on", "TIDE_REL_ACK_OWNER": "on", "TIDE_REL_ACK_FAST": "on", "TIDE_REL_ACK_CLEAR": "on", "TIDE_UDP_SPLIT_RELIABLE": "on"},
    "rel-ack-planned": {"TIDE_REL_ACK_FAST": "on", "TIDE_UDP_SPLIT_RELIABLE": "on", "TIDE_TX_PLANNED_PACK": "on", "TIDE_TX_RESEND_HINT": "on"},
    "tx-direct-pools": {"TIDE_TX_DIRECT_PACK": "on", "TIDE_TX_SIZE_CLASSES": "on"},
    "tx-scatter": {"TIDE_TX_SCATTER": "on"},
    "tx-shared-state-copy": {"TIDE_TX_SHARED_STATE": "copy"},
    "tx-shared-state-scatter": {"TIDE_TX_SHARED_STATE": "scatter"},
    "tx-shared-state-scatter-pool": {"TIDE_TX_SHARED_STATE": "scatter", "TIDE_TX_SCATTER_POOL": "on", "TIDE_TX_SHARDED_POOL": "on", "TIDE_TX_IOV_REUSE": "on"},
    "tile-aoi": {"TIDE_TILE_AOI": "8"},
    "tile-common-first": {"TIDE_TILE_AOI": "8", "TIDE_TILE_STATE_ORDER": "common-first"},
    "tile-common-copy": {"TIDE_TILE_AOI": "8", "TIDE_TILE_STATE_ORDER": "common-first", "TIDE_TX_SHARED_STATE": "copy"},
    "tile-common-scatter": {"TIDE_TILE_AOI": "8", "TIDE_TILE_STATE_ORDER": "common-first", "TIDE_TX_SHARED_STATE": "scatter"},
    "tile-aoi-partial": {"TIDE_TILE_AOI": "8", "TIDE_TILE_BULK": "partial"},
    "tile-aoi-symmetric": {"TIDE_TILE_AOI": "8", "TIDE_TILE_SYMMETRIC": "on"},
    "tile-aoi-combined": {"TIDE_TILE_AOI": "8", "TIDE_TILE_BULK": "partial", "TIDE_TILE_SYMMETRIC": "on"},
    "tx-shared-gso": {"TIDE_TX_SHARED_GSO": "on"},
    "tx-batch-classify": {"TIDE_TX_BATCH_CLASSIFY": "on"},
    "tx-contiguous": {"TIDE_TX_CONTIG_SEND": "on"},
    "tx-desc-rearm": {"TIDE_TX_DESC": "rearm"},
    "tx-desc-template": {"TIDE_TX_DESC": "template"},
    "tx-desc-template-gso": {"TIDE_TX_DESC": "template", "TIDE_TX_SHARED_GSO": "on", "TIDE_TX_CONTIG_SEND": "on"},
    "tx-desc-template-scatter": {"TIDE_TX_DESC": "template", "TIDE_TX_SHARED_GSO": "on", "TIDE_TX_QUEUED_SCATTER": "on", "TIDE_TX_SCATTER_COMPACT": "on", "TIDE_TX_IOV_REUSE": "on", "TIDE_TX_BATCH_CLASSIFY": "on"},
    "tx-desc-template-group": {"TIDE_TX_DESC": "template", "TIDE_TX_SHARED_GSO": "on", "TIDE_TX_CONTIG_SEND": "on", "TIDE_TX_RING": "32", "TIDE_TX_RING_READ_BURST": "on", "TIDE_TX_RING_COMPLETION_BURST": "on", "TIDE_TX_RING_GROUP_SEND": "on"},
    "tx-contiguous-gso": {"TIDE_TX_CONTIG_SEND": "on", "TIDE_TX_SHARED_GSO": "on"},
    "tx-contiguous-ring": {"TIDE_TX_CONTIG_SEND": "on", "TIDE_TX_SHARED_GSO": "on", "TIDE_TX_RING": "32", "TIDE_TX_RING_CACHE": "on"},
    "tx-batch-classify-scatter": {"TIDE_TX_BATCH_CLASSIFY": "on", "TIDE_TX_QUEUED_SCATTER": "on", "TIDE_TX_IOV_REUSE": "on"},
    "tx-batch-classify-compact": {"TIDE_TX_BATCH_CLASSIFY": "on", "TIDE_TX_QUEUED_SCATTER": "on", "TIDE_TX_SCATTER_COMPACT": "on", "TIDE_TX_IOV_REUSE": "on", "TIDE_TX_SHARED_GSO": "on"},
    "tx-shared-gso-scatter": {"TIDE_TX_SHARED_GSO": "on", "TIDE_TX_QUEUED_SCATTER": "on", "TIDE_TX_IOV_REUSE": "on"},
    "udp-adaptive-shared": {"TIDE_RX_ADAPTIVE": "on", "TIDE_RX_WIDTH": "32", "TIDE_RX_DESC_REUSE": "on", "TIDE_TX_SHARED_GSO": "on"},
    "tx-queued-scatter": {"TIDE_TX_QUEUED_SCATTER": "on"},
    "tx-scatter-move": {"TIDE_TX_QUEUED_SCATTER": "on", "TIDE_TX_SNAPSHOT_MOVE": "on"},
    "tx-scatter-iov-reuse": {"TIDE_TX_QUEUED_SCATTER": "on", "TIDE_TX_IOV_REUSE": "on"},
    "tx-scatter-reuse": {"TIDE_TX_QUEUED_SCATTER": "on", "TIDE_TX_SNAPSHOT_MOVE": "on", "TIDE_TX_IOV_REUSE": "on"},
    "tx-scatter-reuse-rings": {"TIDE_TX_QUEUED_SCATTER": "on", "TIDE_TX_SNAPSHOT_MOVE": "on", "TIDE_TX_IOV_REUSE": "on", "TIDE_TX_RING": "32", "TIDE_TX_SHARDED_POOL": "on"},
    "tx-scatter-compact": {"TIDE_TX_QUEUED_SCATTER": "on", "TIDE_TX_SCATTER_COMPACT": "on"},
    "tx-scatter-compact-reuse": {"TIDE_TX_QUEUED_SCATTER": "on", "TIDE_TX_SCATTER_COMPACT": "on", "TIDE_TX_SNAPSHOT_MOVE": "on", "TIDE_TX_IOV_REUSE": "on"},
    "tx-scatter-compact-pool": {"TIDE_TX_QUEUED_SCATTER": "on", "TIDE_TX_SCATTER_COMPACT": "on", "TIDE_TX_SCATTER_POOL": "on", "TIDE_TX_SHARDED_POOL": "on"},
    "tx-scatter-compact-all": {"TIDE_TX_QUEUED_SCATTER": "on", "TIDE_TX_SCATTER_COMPACT": "on", "TIDE_TX_SCATTER_POOL": "on", "TIDE_TX_SHARDED_POOL": "on", "TIDE_TX_RING": "32", "TIDE_TX_SNAPSHOT_MOVE": "on", "TIDE_TX_IOV_REUSE": "on"},
    "tx-queued-scatter-rings": {"TIDE_TX_QUEUED_SCATTER": "on", "TIDE_TX_RING": "32", "TIDE_TX_SHARDED_POOL": "on"},
    "tx-queued-scatter-combined": {"TIDE_TX_QUEUED_SCATTER": "on", "TIDE_TX_PLANNED_PACK": "on", "TIDE_UDP_SPLIT_RELIABLE": "on", "TIDE_REL_ACK_FAST": "on", "TIDE_TX_RESEND_HINT": "on", "TIDE_TX_RING": "32", "TIDE_TX_SHARDED_POOL": "on"},
    "net-stats-batch": {"TIDE_NET_STATS_BATCH": "on"},
    "tx-resend-hint": {"TIDE_TX_RESEND_HINT": "on"},
    "fish-recycle": {"TIDE_FISH_RECYCLE": "on"},
    "fish-paged": {"TIDE_FISH_SESSIONS": "paged"},
    "fish-paged-recycle": {"TIDE_FISH_SESSIONS": "paged", "TIDE_FISH_RECYCLE": "on"},
    "fish-deadline-bucket": {"TIDE_FISH_DEADLINES": "bucket"},
    "fish-deadline-wheel": {"TIDE_FISH_DEADLINES": "wheel"},
    "fish-inline-members": {"TIDE_FISH_MEMBERS": "inline"},
    "fish-departed-slots": {"TIDE_FISH_DEPARTED": "slots"},
    "fish-stack-crew": {"TIDE_FISH_CREW_SCRATCH": "stack"},
    "fish-inline-invites": {"TIDE_FISH_INVITES": "inline"},
    "fish-raw-accounts": {"TIDE_ACCOUNT_KEYS": "raw"},
    "fish-sparse-progress": {"TIDE_PROGRESS_ROWS": "sparse"},
    "fish-sparse-compact": {"TIDE_PROGRESS_ROWS": "sparse", "TIDE_ACCOUNT_KEYS": "raw", "TIDE_FISH_SESSIONS": "paged", "TIDE_FISH_DEPARTED": "slots", "TIDE_FISH_INVITES": "inline"},
    "fish-compact-social": {"TIDE_FISH_INVITES": "inline", "TIDE_ACCOUNT_KEYS": "raw", "TIDE_FISH_SESSIONS": "paged", "TIDE_FISH_DEPARTED": "slots"},
    "fish-compact-all": {"TIDE_FISH_INVITES": "inline", "TIDE_ACCOUNT_KEYS": "raw", "TIDE_FISH_MEMBERS": "inline", "TIDE_FISH_CREW_SCRATCH": "stack", "TIDE_FISH_DEPARTED": "slots", "TIDE_FISH_DEADLINES": "wheel", "TIDE_FISH_SESSIONS": "paged", "TIDE_FISH_RECYCLE": "on"},
    "fish-compact-encounter": {"TIDE_FISH_MEMBERS": "inline", "TIDE_FISH_DEPARTED": "slots", "TIDE_FISH_CREW_SCRATCH": "stack"},
    "fish-compact-wheel": {"TIDE_FISH_MEMBERS": "inline", "TIDE_FISH_DEPARTED": "slots", "TIDE_FISH_CREW_SCRATCH": "stack", "TIDE_FISH_DEADLINES": "wheel", "TIDE_FISH_SESSIONS": "paged", "TIDE_FISH_RECYCLE": "on"},
    "fish-wheel-combined": {"TIDE_FISH_DEADLINES": "wheel", "TIDE_FISH_SESSIONS": "paged", "TIDE_FISH_RECYCLE": "on", "TIDE_FISH_TABLES": "on"},
    "rank-top": {"TIDE_RANK_BOARD": "top"},
    "fish-tables": {"TIDE_FISH_TABLES": "on"},
    "fish-tables-paged": {"TIDE_FISH_TABLES": "on", "TIDE_FISH_SESSIONS": "paged"},
    "fish-social": {"TIDE_FISH_SESSIONS": "paged", "TIDE_FISH_RECYCLE": "on", "TIDE_RANK_BOARD": "top"},
    "rel-inline": {"TIDE_REL_BODY": "inline"},
    "rel-slab": {"TIDE_REL_BODY": "slab"},
    "rx-flat-reorder": {"TIDE_RX_FLAT_REORDER": "on"},
    "rx-direct-index": {"TIDE_RX_INDEX": "direct"},
    "rx-tagged-index": {"TIDE_RX_INDEX": "tagged"},
    "rx-tagged4-index": {"TIDE_RX_INDEX": "tagged4"},
    "rx-desc-reuse": {"TIDE_RX_DESC_REUSE": "on"},
    "rx-split-1536": {"TIDE_RX_BUFFER_LAYOUT": "split-1536"},
    "rx-split-2048": {"TIDE_RX_BUFFER_LAYOUT": "split-2048"},
    "rx-split-reuse": {"TIDE_RX_BUFFER_LAYOUT": "split-1536", "TIDE_RX_DESC_REUSE": "on"},
    "rx-split-gro": {"TIDE_RX_BUFFER_LAYOUT": "split-2048", "TIDE_RX_GRO": "on", "TIDE_RX_DESC_REUSE": "on"},
    "rx-fast-data": {"TIDE_RX_FAST_DATA": "on"},
    "rx-fast-data-frame": {"TIDE_RX_FAST_DATA": "on", "TIDE_RX_FAST_FRAME": "on"},
    "rx-compact-ingress": {"TIDE_RX_BUFFER_LAYOUT": "split-1536", "TIDE_RX_DESC_REUSE": "on", "TIDE_RX_FAST_DATA": "on", "TIDE_RX_FAST_FRAME": "on", "TIDE_RX_INDEX": "tagged4"},
    "rx-tagged-reuse": {"TIDE_RX_INDEX": "tagged4", "TIDE_RX_DESC_REUSE": "on"},
    "rx-tagged-grouped": {"TIDE_RX_INDEX": "tagged4", "TIDE_RX_DESC_REUSE": "on", "TIDE_UDP_IO": "4", "TIDE_RX_READY_ONLY": "on", "TIDE_RX_LAZY_LIMITS": "on", "TIDE_UDP_SPLIT_RELIABLE": "on"},
    "rx-idle-index": {"TIDE_RX_IDLE_INDEX": "on"},
    "rx-idle-direct": {"TIDE_RX_IDLE_INDEX": "on", "TIDE_RX_INDEX": "direct"},
    "rx-batch-clock": {"TIDE_RX_BATCH_CLOCK": "on"},
    "rx-ready-only": {"TIDE_RX_READY_ONLY": "on", "TIDE_UDP_IO": "4"},
    "rx-indexed-ready": {"TIDE_RX_IDLE_INDEX": "on", "TIDE_RX_BATCH_CLOCK": "on", "TIDE_RX_READY_ONLY": "on", "TIDE_RX_INDEX": "direct", "TIDE_RX_LAZY_LIMITS": "on", "TIDE_UDP_IO": "4"},
    "udp-buf-4m": {"TIDE_UDP_RCVBUF": "4194304", "TIDE_UDP_SNDBUF": "4194304"},
    "udp-buf-16m": {"TIDE_UDP_RCVBUF": "16777216", "TIDE_UDP_SNDBUF": "16777216"},
    "udp-buf-64m": {"TIDE_UDP_RCVBUF": "67108864", "TIDE_UDP_SNDBUF": "67108864"},
    "rx-budget-64": {"TIDE_RX_BUDGET": "64"},
    "rx-budget-1024": {"TIDE_RX_BUDGET": "1024"},
    "rx-poll-5": {"TIDE_RX_POLL_MS": "5"},
    "rx-busy-poll-20": {"TIDE_UDP_BUSY_POLL": "20"},
    "rx-direct-split": {"TIDE_RX_INDEX": "direct", "TIDE_UDP_SPLIT_RELIABLE": "on", "TIDE_RX_LAZY_LIMITS": "on"},
    "rel-combined": {"TIDE_REL_BODY": "slab", "TIDE_RX_FLAT_REORDER": "on",
                     "TIDE_UDP_SPLIT_RELIABLE": "on", "TIDE_TX_RESEND_HINT": "on"},
    "udp-resend-stats": {"TIDE_TX_RESEND_HINT": "on", "TIDE_NET_STATS_BATCH": "on", "TIDE_UDP_SPLIT_RELIABLE": "on"},
    "tx-scatter-direct": {"TIDE_TX_SCATTER": "on", "TIDE_TX_DIRECT_PACK": "on"},
    "udp-pools": {"TIDE_TX_SIZE_CLASSES": "on", "TIDE_TX_SHARDED_POOL": "on"},
    "udp-split-combined": {"TIDE_UDP_SPLIT_RELIABLE": "on", "TIDE_TX_EARLY_UNLOCK": "on",
                          "TIDE_TX_SIZE_CLASSES": "on", "TIDE_TX_SHARDED_POOL": "on", "TIDE_TX_QUEUE": "32",
                          "TIDE_RX_LAZY_LIMITS": "on", "TIDE_RX_WIDTH": "32", "TIDE_UDP_IO": "4"},
    "udp-ownership": {"TIDE_UDP_SPLIT_RELIABLE": "on", "TIDE_TX_EARLY_UNLOCK": "on",
                      "TIDE_TX_SHARDED_POOL": "on", "TIDE_TX_QUEUE": "32"},
    "udp-combined": {"TIDE_RX_WIDTH": "32", "TIDE_RX_LAZY_LIMITS": "on",
                     "TIDE_TX_EARLY_UNLOCK": "on", "TIDE_TX_SHARDED_POOL": "on"},
    "movement-reference": {"TIDE_MOVEMENT": "reference"},
    "movement-table": {"TIDE_MOVEMENT": "table"},
    "movement-cached": {"TIDE_MOVEMENT": "cached"},
    "movement-cached-active": {"TIDE_MOVEMENT": "cached", "TIDE_SIM_ITER": "active"},
    "movement-cached-parallel": {"TIDE_MOVEMENT": "cached", "TIDE_SIM_ITER": "parallel"},
    "movement-region": {"TIDE_MOVEMENT": "region"},
    "movement-region-active": {"TIDE_MOVEMENT": "region", "TIDE_SIM_ITER": "active"},
    "movement-region-parallel": {"TIDE_MOVEMENT": "region", "TIDE_SIM_ITER": "parallel"},
    "sim-active": {"TIDE_SIM_ITER": "active"},
    "sim-adaptive": {"TIDE_SIM_ITER": "adaptive"},
    "sim-parallel": {"TIDE_SIM_ITER": "parallel"},
    "sim-avx2": {"TIDE_SIM_ITER": "simd"},
    "sim-avx2-parallel": {"TIDE_SIM_ITER": "simd-parallel"},
    "sim-persistent": {"TIDE_SIM_ITER": "persistent"},
    "sim-persistent-parallel": {"TIDE_SIM_ITER": "persistent-parallel"},
    "fanout-fine": {"TIDE_FANOUT": "fine"},
    "fanout-weighted": {"TIDE_FANOUT": "weighted"},
    "world-paged": {"TIDE_WORLD_INDEX": "paged"},
    "world-flat": {"TIDE_WORLD_INDEX": "flat"},
    "grid-live": {"TIDE_GRID_LIVE": "on"},
    "grid-live-persistent": {"TIDE_GRID_LIVE": "on", "TIDE_GRID_RECORD": "incremental", "TIDE_GRID_LOOKUP": "persistent"},
    "grid-incremental-lazy": {"TIDE_GRID_RECORD": "incremental", "TIDE_GRID_LIVE": "on", "TIDE_GRID_INCREMENTAL": "lazy"},
    "grid-incremental-reuse": {"TIDE_GRID_RECORD": "incremental", "TIDE_GRID_LIVE": "on", "TIDE_GRID_INCREMENTAL": "reuse"},
    "grid-incremental-reuse-persistent": {"TIDE_GRID_RECORD": "incremental", "TIDE_GRID_LIVE": "on", "TIDE_GRID_INCREMENTAL": "reuse", "TIDE_GRID_LOOKUP": "persistent"},
    "grid-dirty-rows": {"TIDE_GRID_RECORD": "incremental", "TIDE_GRID_LIVE": "on", "TIDE_GRID_INCREMENTAL": "reuse", "TIDE_GRID_LOOKUP": "persistent", "TIDE_GRID_DIRTY_ROWS": "on"},
    "grid-dirty-rows-parallel": {"TIDE_GRID_RECORD": "incremental", "TIDE_GRID_LIVE": "on", "TIDE_GRID_INCREMENTAL": "reuse", "TIDE_GRID_LOOKUP": "persistent", "TIDE_GRID_DIRTY_ROWS": "on", "TIDE_GRID_PARALLEL": "4096", "TIDE_INFO_CACHE": "on"},
    "grid-dirty-rows-word-runs": {"TIDE_GRID_RECORD": "incremental", "TIDE_GRID_LIVE": "on", "TIDE_GRID_INCREMENTAL": "reuse", "TIDE_GRID_LOOKUP": "persistent", "TIDE_GRID_DIRTY_ROWS": "on", "TIDE_MEMBERSHIP": "word-runs", "TIDE_WORD_FAST": "on"},
    "word-runs-row-layout": {"TIDE_MEMBERSHIP": "word-runs", "TIDE_WORD_RUN_LAYOUT": "rows"},
    "word-runs-dirty-layout": {"TIDE_GRID_RECORD": "incremental", "TIDE_GRID_LIVE": "on", "TIDE_GRID_INCREMENTAL": "reuse", "TIDE_GRID_LOOKUP": "persistent", "TIDE_GRID_DIRTY_ROWS": "on", "TIDE_MEMBERSHIP": "word-runs", "TIDE_WORD_FAST": "on", "TIDE_WORD_RUN_LAYOUT": "rows"},
    "word-runs-dirty-wide": {"TIDE_GRID_RECORD": "incremental", "TIDE_GRID_LIVE": "on", "TIDE_GRID_INCREMENTAL": "reuse", "TIDE_GRID_LOOKUP": "persistent", "TIDE_GRID_DIRTY_ROWS": "on", "TIDE_MEMBERSHIP": "word-runs", "TIDE_WORD_FAST": "on", "TIDE_WORD_RUN_LAYOUT": "rows", "TIDE_AOI_BATCH": "64", "TIDE_CELL_BOUNDS": "subcell"},
    "grid-incremental-reuse-parallel": {"TIDE_GRID_RECORD": "incremental", "TIDE_GRID_LIVE": "on", "TIDE_GRID_INCREMENTAL": "reuse", "TIDE_GRID_LOOKUP": "persistent", "TIDE_GRID_PARALLEL": "4096", "TIDE_INFO_CACHE": "on"},
    "world-paged-live": {"TIDE_WORLD_INDEX": "paged", "TIDE_GRID_LIVE": "on"},
    "world-paged-udp": {"TIDE_WORLD_INDEX": "paged", "TIDE_RX_INDEX": "direct", "TIDE_UDP_SPLIT_RELIABLE": "on"},
    "fanout-spatial": {"TIDE_FANOUT": "spatial"},
    "fanout-affine": {"TIDE_FANOUT": "affine"},
    "fanout-affine-32": {"TIDE_FANOUT": "affine", "TIDE_FAN_TILE": "32"},
    "fanout-affine-128": {"TIDE_FANOUT": "affine", "TIDE_FAN_TILE": "128"},
    "fanout-affine-balanced": {"TIDE_FANOUT": "affine-balanced"},
    "fanout-spatial-owned": {"TIDE_FANOUT": "spatial-owned"},
    "fanout-spatial-owned-4": {"TIDE_FANOUT": "spatial-owned", "TIDE_FAN_SPATIAL_REBALANCE": "4"},
    "fanout-spatial-owned-16": {"TIDE_FANOUT": "spatial-owned", "TIDE_FAN_SPATIAL_REBALANCE": "16"},
    "fanout-spatial-owned-32": {"TIDE_FANOUT": "spatial-owned", "TIDE_FAN_SPATIAL_REBALANCE": "32"},
    "tx-ring-overlap-control": {"TIDE_TX_RING": "32", "TIDE_TX_RING_DRAIN_ONCE": "on", "TIDE_TX_TICK_BARRIER": "end"},
    "tx-ring-overlap": {"TIDE_TX_RING": "32", "TIDE_TX_RING_DRAIN_ONCE": "on", "TIDE_TX_TICK_BARRIER": "pre-fanout"},
    "tx-ring-drain-round": {"TIDE_TX_RING": "32", "TIDE_TX_RING_DRAIN_ONCE": "on", "TIDE_TX_DRAIN_WAIT": "round"},
    "tx-ring-overlap-round": {"TIDE_TX_RING": "32", "TIDE_TX_RING_DRAIN_ONCE": "on", "TIDE_TX_TICK_BARRIER": "pre-fanout", "TIDE_TX_DRAIN_WAIT": "round"},
    "cpu-physical": {"TIDE_PIN_LAYOUT": "physical"},
    "cpu-split": {"TIDE_PIN_LAYOUT": "split"},
    "cpu-split-two": {"TIDE_PIN_LAYOUT": "split", "TIDE_PIN_SERVICE_CORES": "2"},
    "fanout-spatial-owned-overlap": {"TIDE_FANOUT": "spatial-owned", "TIDE_TX_RING": "32", "TIDE_TX_RING_DRAIN_ONCE": "on", "TIDE_TX_TICK_BARRIER": "pre-fanout"},
    "fanout-affine-indexed": {"TIDE_FANOUT": "affine", "TIDE_FAN_AFFINE_JOBS": "indexed"},
    "fanout-affine-balanced-indexed": {"TIDE_FANOUT": "affine-balanced", "TIDE_FAN_AFFINE_JOBS": "indexed"},
    "fish-event-move": {"TIDE_FISH_EVENT_MOVE": "on"},
    "fish-event-recycle": {"TIDE_FISH_EVENT_MOVE": "on", "TIDE_FISH_RECYCLE": "on", "TIDE_REL_EVENT_MOVE": "single"},
    "fanout-affine-rings": {"TIDE_FANOUT": "affine-balanced", "TIDE_TX_RING": "32", "TIDE_TX_SHARDED_POOL": "on"},
    "shared-aoi-2": {"TIDE_SHARED_AOI": "2"},
    "shared-aoi-4": {"TIDE_SHARED_AOI": "4"},
    "shared-aoi-8": {"TIDE_SHARED_AOI": "8"},
    "group-aoi-2": {"TIDE_GROUP_AOI": "2"},
    "group-aoi-4": {"TIDE_GROUP_AOI": "4"},
    "group-aoi-8": {"TIDE_GROUP_AOI": "8"},
    "group-aoi-subcell": {"TIDE_GROUP_AOI": "4", "TIDE_CELL_BOUNDS": "subcell", "TIDE_GRID_LOOKUP": "persistent"},
    "group-aoi-affine": {"TIDE_GROUP_AOI": "4", "TIDE_SHARED_AOI": "4", "TIDE_FANOUT": "affine-balanced"},
    "shared-aoi-spatial": {"TIDE_SHARED_AOI": "4", "TIDE_FANOUT": "spatial", "TIDE_GRID_LOOKUP": "bitmap", "TIDE_CELL_BOUNDS": "on"},
    "core-combined": {"TIDE_SIM_ITER": "adaptive", "TIDE_FANOUT": "weighted",
                      "TIDE_GRID_RECORD": "incremental", "TIDE_INFO_CACHE": "on", "TIDE_CELL_BOUNDS": "on"},
    "membership-lanes": {"TIDE_MEMBERSHIP": "lanes"},
    "membership-word": {"TIDE_MEMBERSHIP": "word"},
    "membership-grouped": {"TIDE_MEMBERSHIP": "grouped"},
    "membership-grouped-adaptive": {"TIDE_MEMBERSHIP": "grouped", "TIDE_MEM_STORAGE": "adaptive"},
    "membership-grouped-bounds": {"TIDE_MEMBERSHIP": "grouped", "TIDE_CELL_BOUNDS": "on"},
    "membership-word-runs": {"TIDE_MEMBERSHIP": "word-runs"},
    "membership-word-fast": {"TIDE_MEMBERSHIP": "word", "TIDE_WORD_FAST": "on"},
    "membership-runs-fast": {"TIDE_MEMBERSHIP": "word-runs", "TIDE_WORD_FAST": "on"},
    "membership-runs-fast-bounds": {"TIDE_MEMBERSHIP": "word-runs", "TIDE_WORD_FAST": "on", "TIDE_CELL_BOUNDS": "on", "TIDE_GRID_RECORD": "packed"},
    "mem-indexed": {"TIDE_MEM_STORAGE": "indexed"},
    "mem-adaptive": {"TIDE_MEM_STORAGE": "adaptive"},
    "mem-adaptive-word": {"TIDE_MEM_STORAGE": "adaptive", "TIDE_MEMBERSHIP": "word-runs"},
    "word-runs-incremental": {"TIDE_MEMBERSHIP": "word-runs", "TIDE_GRID_RECORD": "incremental"},
    "cell-bounds": {"TIDE_CELL_BOUNDS": "on"},
    "cell-subcell": {"TIDE_CELL_BOUNDS": "subcell"},
    "cell-subcell-bitmap": {"TIDE_CELL_BOUNDS": "subcell", "TIDE_GRID_LOOKUP": "bitmap"},
    "mem-window": {"TIDE_MEM_STORAGE": "window"},
    "mem-window-grouped": {"TIDE_MEM_STORAGE": "window", "TIDE_MEMBERSHIP": "grouped"},
    "mem-tagged": {"TIDE_MEM_STORAGE": "tagged"},
    "mem-departures-direct": {"TIDE_MEM_DEPARTURES": "direct"},
    "mem-tagged-direct": {"TIDE_MEM_STORAGE": "tagged", "TIDE_MEM_DEPARTURES": "direct"},
    "mem-tagged-word": {"TIDE_MEM_STORAGE": "tagged", "TIDE_MEM_DEPARTURES": "direct", "TIDE_MEMBERSHIP": "word-runs", "TIDE_WORD_FAST": "on"},
    "mem-adaptive-direct": {"TIDE_MEM_STORAGE": "adaptive", "TIDE_MEM_DEPARTURES": "direct"},
    "mem-ranked": {"TIDE_MEM_STORAGE": "ranked"},
    "mem-ranked-adaptive": {"TIDE_MEM_STORAGE": "ranked-adaptive"},
    "mem-ranked-direct": {"TIDE_MEM_STORAGE": "ranked", "TIDE_MEM_DEPARTURES": "direct"},
    "mem-ranked-adaptive-grouped": {"TIDE_MEM_STORAGE": "ranked-adaptive", "TIDE_MEM_DEPARTURES": "direct", "TIDE_MEMBERSHIP": "grouped"},
    "mem-ranked-adaptive-word": {"TIDE_MEM_STORAGE": "ranked-adaptive", "TIDE_MEM_DEPARTURES": "direct", "TIDE_MEMBERSHIP": "word-runs", "TIDE_WORD_FAST": "on"},
    "cell-subcell-window": {"TIDE_CELL_BOUNDS": "subcell", "TIDE_MEM_STORAGE": "window", "TIDE_MEMBERSHIP": "grouped"},
    "grid-compact": {"TIDE_GRID_RECORD": "compact"},
    "grid-compact-radix": {"TIDE_GRID_RECORD": "compact", "TIDE_GRID_SORT": "radix"},
    "grid-packed": {"TIDE_GRID_RECORD": "packed"},
    "grid-packed-radix": {"TIDE_GRID_RECORD": "packed", "TIDE_GRID_SORT": "radix"},
    "grid-packed-prefetch-4": {"TIDE_GRID_RECORD": "packed", "TIDE_GRID_PREFETCH": "4"},
    "grid-packed-prefetch-8": {"TIDE_GRID_RECORD": "packed", "TIDE_GRID_PREFETCH": "8"},
    "grid-packed-prefetch-16": {"TIDE_GRID_RECORD": "packed", "TIDE_GRID_PREFETCH": "16"},
    "grid-packed-prefetch-32": {"TIDE_GRID_RECORD": "packed", "TIDE_GRID_PREFETCH": "32"},
    "grid-incremental-prefetch": {"TIDE_GRID_RECORD": "incremental", "TIDE_GRID_PREFETCH": "8"},
    "grid-parallel-1024": {"TIDE_GRID_PARALLEL": "1024"},
    "grid-parallel-4096": {"TIDE_GRID_PARALLEL": "4096"},
    "grid-parallel-8192": {"TIDE_GRID_PARALLEL": "8192"},
    "grid-packed-parallel": {"TIDE_GRID_RECORD": "packed", "TIDE_GRID_PARALLEL": "4096", "TIDE_INFO_CACHE": "on"},
    "grid-incremental-parallel": {"TIDE_GRID_RECORD": "incremental", "TIDE_GRID_PARALLEL": "4096", "TIDE_INFO_CACHE": "on"},
    "grid-packed-word": {"TIDE_GRID_RECORD": "packed", "TIDE_MEMBERSHIP": "word-runs"},
    "grid-incremental": {"TIDE_GRID_RECORD": "incremental"},
    "info-cache": {"TIDE_INFO_CACHE": "on"},
    "grid-combined": {"TIDE_GRID_RECORD": "incremental", "TIDE_INFO_CACHE": "on", "TIDE_CELL_BOUNDS": "on"},
    "reference": {"TIDE_AOI": "scalar", "TIDE_GRID_LOOKUP": "binary",
                  "TIDE_MOVEMENT": "reference", "TIDE_RX_BATCH": "0", "TIDE_MEMBERSHIP": "lanes"},
    "baseline": {},  # optional older binary, not the reference profile
}
STAGE = re.compile(
    r"tick (\d+) online (\d+) fanout p99 (\d+)us candidates/tick (\d+) "
    r"bytes/player/s (\d+) tx drops (\d+) work p95/p99 (\d+)/(\d+)us "
    r"input/sim/grid/wake p99 (\d+)/(\d+)/(\d+)/(\d+)us "
    r"schedule_late p99 (\d+)us work_overruns (\d+)/100"
)
STAGE_KEYS = ("tick", "online", "fanout_p99_us", "candidates_per_tick",
              "server_bytes_player_s", "tx_drops", "work_p95_us", "work_p99_us",
              "input_p99_us", "sim_p99_us", "grid_p99_us", "wake_p99_us",
              "late_p99_us", "overruns")

def delivery_summary(log, ticks):
    """Only aggregate windows retained by the population and duration filter."""
    out = {}
    workers = []
    tails = []
    shared = []
    for line in log.splitlines():
        if not line.startswith(("worker_window ", "udp_tail_window ", "fanout_window ")):
            continue
        fields = {key: int(n) for key, n in re.findall(r"\b(\w+)=(\d+)", line)}
        if fields.get("tick") not in ticks:
            continue
        if line.startswith("fanout_window "):
            if "shared_surveys" in fields:
                shared.append(fields["shared_surveys"])
        elif line.startswith("udp_tail_window "):
            tails.append(fields)
        else:
            workers.append((fields, line))
    if shared:
        out["shared_surveys"] = sum(shared)
    if tails:
        if "predicted_ticks" in tails[0]:
            for k in ("predicted_ticks", "early_batches"):
                out["tail_" + k] = sum(r.get(k, 0) for r in tails)
            out["tail_max_lead_us"] = max(r.get("max_lead_us", 0) for r in tails)
        for k in ("batches", "descriptors", "bytes", "drops", "assists", "fence_us_sum"):
            out["tail_" + k] = sum(r.get(k, 0) for r in tails)
        for k in ("max_age_us", "max_fence_us"):
            out["tail_" + k] = max(r.get(k, 0) for r in tails)
    if workers:
        # Preserve the CPU and wall time from the same worker on the same tick.
        worst, line = max(workers, key=lambda r: r[0].get("finish_us", 0))
        for k in ("slow_tick", "worker", "finish_us", "worker_wall_us"):
            out["last_" + k] = worst.get(k)
        match = re.search(r"worker_user_us_system_us_voluntary_involuntary=\[(\d+), (\d+), (\d+), (\d+)\]", line)
        if match:
            for k, n in zip(("user_us", "system_us", "voluntary", "involuntary"), match.groups()):
                out["last_worker_" + k] = int(n)
        host = [m.groups() for _, line in workers if
                (m := re.search(r"host_softnet_processed_dropped_squeezed=Some\(\[(\d+), (\d+), (\d+)\]\)", line))]
        out["host_softnet_windows"] = len(host)
        if host:
            for k, counts in zip(("processed", "dropped", "squeezed"), zip(*host)):
                out["host_softnet_" + k] = sum(map(int, counts))
    return out

def stage_summary(log, count, secs):
    rows = [dict(zip(STAGE_KEYS, map(int, match.groups())))
            for match in STAGE.finditer(log)]
    # Last requested hold-length of five-second reports at >=99% population.
    # Window medians are descriptive, NOT percentiles over all individual ticks.
    eligible = [r for r in rows if r["online"] * 100 >= count * 99]
    rows = eligible[-max(1, secs // 5):]
    out = {"stage_windows": len(rows)}
    if not rows:
        return out
    for k in ("fanout_p99_us", "work_p95_us", "work_p99_us", "input_p99_us",
              "sim_p99_us", "grid_p99_us", "wake_p99_us", "late_p99_us",
              "candidates_per_tick"):
        out["median_window_" + k] = statistics.median(r[k] for r in rows)
    out["max_window_work_p99_us"] = max(r["work_p99_us"] for r in rows)
    out["work_overruns_in_windows"] = sum(r["overruns"] for r in rows)
    out["last_tx_drops_cumulative"] = rows[-1]["tx_drops"]
    out.update(delivery_summary(log, {r["tick"] for r in rows}))
    return out

def classify(report, code, count):
    if code == 3 or report.get("void"):
        return "void"
    if not report:
        return "no-report"
    if code != 0 or not report.get("valid"):
        return "invalid"
    return "pass" if report.get("score") == count else "fail"

def preflight(port):
    sockets = []
    try:
        for p in range(port, port + 16):
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            sockets.append(s)
            s.bind(("127.0.0.1", p))
    finally:
        for s in sockets:
            s.close()

def wait_ready(proc, port):
    deadline = time.monotonic() + 30
    wanted = set(range(port, port + 16))
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            return False
        # Linux / WSL. Verify every expected UDP socket is bound; referee
        # checks HELLO and the actual protocol independently.
        table = Path("/proc/net/udp").read_text().splitlines()[1:]
        bound = {int(line.split()[1].rsplit(":", 1)[1], 16) for line in table}
        if wanted <= bound:
            return True
        time.sleep(0.1)
    return False

def stop(proc, timeout=5):
    if proc.poll() is None:
        proc.terminate()
        try:
            proc.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
    return proc.returncode

def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()

def profile_threads(profile, settings):
    if not profile.startswith("threshold"):
        return None, 0 if settings.get("TIDE_FANOUT") == "port-phase" else None
    active = profile in {"threshold", "threshold-active", "threshold-inline-active",
                         "threshold-survey-active", "threshold-inline-survey-active",
                         "threshold-persistent-active", "threshold-inline-persistent-active"}
    if profile == "threshold-async-active":
        return LEGACY_WORKERS, LEGACY_SENDERS
    active = active or profile.startswith("threshold-active-")
    workers, senders = ((THRESHOLD_WORKERS, THRESHOLD_SENDERS) if active else
                        (LEGACY_WORKERS, LEGACY_SENDERS))
    if settings.get("TIDE_FANOUT") == "port-phase":
        senders = 0
    return workers, senders

def host_cpu_sample(path=Path("/proc/stat")):
    """Linux guest-wide ticks, independent of server and referee affinity."""
    try:
        with path.open() as source:
            fields = source.readline().split()
        if len(fields) < 9 or fields[0] != "cpu":
            return None
        # user through steal. Later guest counters are already in user/nice.
        ticks = list(map(int, fields[1:9]))
        return sum(ticks), ticks[7]
    except (OSError, ValueError):
        return None


def host_steal_pct(start, end):
    if start is None or end is None:
        return None
    total, stolen = end[0] - start[0], end[1] - start[1]
    if total <= 0 or not 0 <= stolen <= total:
        return None
    return round(100 * stolen / total, 3)


def run_case(args, profile, seed, out):
    out.mkdir()
    server = args.baseline_server if profile == "baseline" else args.server
    env = os.environ.copy()
    # Never let the caller's previous A/B settings leak into a new trial.
    # Unregistered server experiments must not leak in invisibly either.
    for k in list(env):
        if k.startswith("TIDE_"):
            env.pop(k)
    anchor = {**DEFAULT, **args.config_settings}
    if profile == "baseline":
        settings = ({} if args.baseline_profile is None else
                    {**anchor, **PROFILES[args.baseline_profile]})
    else:
        settings = {**anchor, **PROFILES[profile]}
    settings.update(dict(args.baseline_setting if profile == "baseline" else args.setting))
    # Allocator experiments are server-only. Clear inherited preload
    # so the unmodified load generator is not accidentally changed.
    env.pop("LD_PRELOAD", None)
    preload = args.baseline_preload if profile == "baseline" else args.server_preload
    if preload is not None:
        settings["LD_PRELOAD"] = str(preload)
    for role in ("FAN","IO","SEND","SIM","FISH"):
        name = "TIDE_PIN_" + role
        env.pop(name,None)
        value = getattr(args,"pin_" + role.lower())
        if value is not None:
            settings[name] = value
    for name in ("TIDE_WORKERS","TIDE_SENDERS"):
        env.pop(name,None)
    env.update(settings)
    env["HOTSPOT_SEED"] = str(seed)
    env.pop("TIDE_PGO_TRAIN", None)
    env.pop("LLVM_PROFILE_FILE", None)
    if args.normal_exit or args.profile_dir is not None:
        env["TIDE_PGO_TRAIN"] = "1"
        settings["TIDE_PGO_TRAIN"] = "1"
    if args.profile_dir is not None:
        env["LLVM_PROFILE_FILE"] = str(args.profile_dir / f"{seed}-{profile}-%p-%m.profraw")
        settings["TIDE_PGO_TRAIN"] = env["TIDE_PGO_TRAIN"]
        settings["LLVM_PROFILE_FILE"] = env["LLVM_PROFILE_FILE"]
    bot_seed = seed ^ 0x5A17C0DE
    scmd = [str(server), "--bind", "127.0.0.1", "--port", str(args.port),
            "--ports", "16", "--terrain", str(args.terrain), "--transport", "udp"]
    # Threshold profiles reproduce run.sh's eight-vCPU deployment even
    # though this runner launches the binary directly. Explicit arguments
    # (or the supplied saved config) still take precedence.
    effective_profile = (args.baseline_profile or "") if profile == "baseline" else profile
    workers_default, senders_default = profile_threads(effective_profile, settings)
    workers = args.workers if args.workers is not None else workers_default
    senders = args.senders if args.senders is not None else senders_default
    if workers is not None:
        scmd += ["--workers", str(workers)]
    if senders is not None:
        scmd += ["--senders", str(senders)]
    mode = getattr(args, "mode", "hold")
    step_secs = getattr(args, "step_secs", None)
    if step_secs is None:
        step_secs = 45 if mode == "ramp" else 60
    bcmd = [str(args.bot), "--host", "127.0.0.1", "--port", str(args.port),
            "--ports", "16", "--seed", str(seed), "--bot-seed", str(bot_seed),
            "--transport", "udp", "--terrain", str(args.terrain), "--mode", mode,
            "--out", str(out / "referee.json")]
    if mode == "ramp":
        bcmd += ["--start", str(args.ramp_start),
                 "--step", str(args.ramp_step),
                 "--step-secs", str(step_secs),
                 "--window", str(args.judgment_window),
                 "--max", str(args.count), "--half", "0"]
        run_seconds = ((args.count - args.ramp_start) // args.ramp_step + 1) * step_secs
    elif mode == "check":
        # The unmodified referee exits with the checklist verdict and
        # deliberately does not emit a scored JSON report in check mode.
        bcmd += ["--count", str(args.count), "--secs", str(args.secs), "--warmup", "instant"]
        run_seconds = args.secs + 60
    else:
        bcmd += ["--count", str(args.count), "--secs", str(args.secs),
                 "--warmup", args.warmup]
        if args.warmup == "ramp":
            bcmd += ["--step-secs", str(step_secs)]
        run_seconds = args.secs + (args.count // 1000 + 2) * step_secs
    if args.bot_threads is not None:
        bcmd += ["--threads", str(args.bot_threads)]
    if args.server_cpus:
        scmd = ["taskset","-c",args.server_cpus] + scmd
    if args.bot_cpus:
        bcmd = ["taskset","-c",args.bot_cpus] + bcmd
    (out / "config.json").write_text(json.dumps({
        "profile": profile, "seed": seed, "bot_seed": bot_seed,
        "settings": settings, "server": scmd, "bot": bcmd,
        "server_sha256": digest(server), "bot_sha256": digest(args.bot),
        "terrain_sha256": digest(args.terrain),
        "allocator_preload_sha256": digest(preload) if preload is not None else None,
    }, indent=2) + "\n")
    row = {"profile": profile, "seed": seed, "count": args.count,
           "mode": mode, "seconds": args.secs if mode in ("hold", "check") else run_seconds,
           "warmup": "instant" if mode == "check" else args.warmup if mode == "hold" else None,
           "step_seconds": step_secs}
    if mode == "ramp":
        row.update(start=args.ramp_start, step=args.ramp_step,
                   judgment_window=args.judgment_window)
    code = None
    preflight(args.port)
    with (out / "server.log").open("w") as server_log:
        proc = subprocess.Popen(scmd, cwd=ENTRY, env=env,
                                stdout=server_log, stderr=subprocess.STDOUT)
        try:
            if not wait_ready(proc, args.port):
                row["status"] = "startup-failed"
            else:
                with (out / "bot.log").open("w") as bot_log:
                    timeout = run_seconds + 180
                    try:
                        bot_env = os.environ.copy()
                        bot_env.pop("LD_PRELOAD", None)
                        cpu_start = host_cpu_sample()
                        code = subprocess.run(bcmd, stdout=bot_log,
                                              stderr=subprocess.STDOUT,
                                              env=bot_env, timeout=timeout).returncode
                        # A noisy VM can distort both sides of a local pair.
                        # Record context only. The referee owns the verdict.
                        row["host_steal_pct"] = host_steal_pct(cpu_start, host_cpu_sample())
                    except subprocess.TimeoutExpired:
                        row["status"] = "timeout"
        finally:
            server_exit = stop(proc,args.shutdown_timeout)
    row["server_exit"] = server_exit
    if args.normal_exit and server_exit != 0:
        row["status"] = "profile-shutdown-failed"
    if args.profile_dir is not None:
        if server_exit != 0:
            row["status"] = "profile-shutdown-failed"
        elif not any(args.profile_dir.glob(f"{seed}-{profile}-*.profraw")):
            row["status"] = "profile-missing"
    row["bot_exit"] = code
    report = {}
    if (out / "referee.json").exists():
        try:
            report = json.loads((out / "referee.json").read_text())
        except (ValueError, OSError):
            row["status"] = "bad-report"
    if mode == "check":
        row.setdefault("status", "pass" if code == 0 else "check-failed")
    else:
        row.setdefault("status", classify(report, code, args.count))
    row["score"] = report.get("score")
    row["valid"] = report.get("valid")
    row["void"] = code == 3 or bool(report.get("void"))
    # Retire a path only after a valid ramp establishes a below-floor ceiling.
    row["stopped_below_10k"] = bool(mode == "ramp" and args.count >= 10000 and
                                    report.get("valid") is True and
                                    row["status"] == "fail" and
                                    isinstance(row.get("score"), int) and row["score"] < 10000)
    row["odds_conclusive"] = report.get("odds_conclusive")
    row["bytes_per_player_s"] = report.get("bytes_per_player_s")
    steps = report.get("steps", [])
    if steps:
        step = steps[-1]
        for k in ("tick_p95", "tick_p99", "input_p95", "input_p99",
                  "visibility", "missed", "drops"):
            row[k] = step.get(k)
        row["failures"] = "; ".join(step.get("failures", []))
    stage_count = steps[-1]["players"] if mode == "ramp" and steps else args.count
    stage_seconds = args.judgment_window if mode == "ramp" else args.secs
    server_text = (out / "server.log").read_text(errors="replace")
    row.update(stage_summary(server_text, stage_count, stage_seconds))
    # Preserve raw samples in server.log; aggregate the tile preparation
    # samples separately rather than treating their medians as tick p99.
    tile_samples = [tuple(map(int, m.groups())) for m in re.finditer(
        r"tile_prep_sample tick=(\d+) bin=(\d+) us=(\d+) eligible=(\d+) "
        r"resolved=(\d+) mixed_pair_lanes=(\d+)", server_text)]
    if tile_samples:
        tail = tile_samples[-max(1, stage_seconds * 20 // 101):]
        row.update(tile_samples=len(tail),
                   tile_prep_sample_median_us=statistics.median(x[2] for x in tail),
                   tile_bin_eligible=sum(x[3] for x in tail),
                   tile_bin_resolved=sum(x[4] for x in tail),
                   tile_mixed_pair_lanes=sum(x[5] for x in tail))
    if row["status"] == "startup-failed" or (server_exit is not None and server_exit > 0):
        print(f"Server exit={server_exit}; log: {out / 'server.log'}", flush=True)
        print("\n".join(server_text.splitlines()[-40:]) or "(empty server log)", flush=True)
    if row["status"] == "check-failed":
        log = out / "bot.log"
        if log.exists():
            print(f"Referee checklist: {log}", flush=True)
            print("\n".join(log.read_text(errors="replace").splitlines()[-40:]), flush=True)
    (out / "summary.json").write_text(json.dumps(row, indent=2) + "\n")
    return row

def runtime_setting(value):
    key, sep, val = value.partition("=")
    if not sep or key not in DEFAULT or not val or "\n" in val or "\r" in val:
        raise argparse.ArgumentTypeError("expected a supported TIDE_* KEY=VALUE")
    try:
        validate_mode(key, val)
    except ValueError as e:
        raise argparse.ArgumentTypeError(str(e)) from e
    return key, val

def read_tuning_config(path):
    raw = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(raw, dict):
        raise ValueError("expected JSON object")
    cfg = raw.get("config", raw)
    if not isinstance(cfg, dict) or set(cfg) != {"settings", "workers", "senders"}:
        raise ValueError("expected settings, workers and senders")
    settings = cfg["settings"]
    if (not isinstance(settings, dict) or set(settings) - set(DEFAULT)
            or set(DEFAULT) - set(settings) - set(RESEARCH_DEFAULTS)):
        raise ValueError("saved runtime registry differs from current registry")
    settings = {**RESEARCH_DEFAULTS, **settings}
    cfg = {**cfg, "settings": settings}
    for k, v in settings.items():
        if not isinstance(v, str) or not v or "\n" in v or "\r" in v:
            raise ValueError(f"invalid saved runtime setting: {k}")
        validate_mode(k, v)
    for k, minimum in (("workers", 1), ("senders", 0)):
        if type(cfg[k]) is not int or cfg[k] < minimum:
            raise ValueError(f"invalid saved {k}")
    return cfg

def positive(s):
    n = int(s)
    if n < 1:
        raise argparse.ArgumentTypeError("must be positive")
    return n

def self_test():
    import tempfile
    windows = delivery_summary(
        "udp_tail_window tick=100 batches=8 drops=3\n"
        "udp_tail_window tick=200 batches=1 drops=0 max_age_us=87 predicted_ticks=9 early_batches=1 max_lead_us=870\n"
        "fanout_window tick=100 shared_surveys=99\nfanout_window tick=200 shared_surveys=8\n"
        "worker_window tick=200 slow_tick=188 worker=2 finish_us=62000 worker_wall_us=53000 "
        "worker_user_us_system_us_voluntary_involuntary=[30000, 20000, 3, 8] "
        "host_softnet_processed_dropped_squeezed=Some([994, 7, 12])\n"
        "worker_window tick=300 slow_tick=233 worker=0 finish_us=42000 worker_wall_us=20000 "
        "host_softnet_processed_dropped_squeezed=None", {200, 300})
    assert windows["tail_batches"] == 1 and windows["tail_drops"] == 0
    assert windows["tail_predicted_ticks"] == 9 and windows["tail_early_batches"] == 1
    assert windows["tail_max_lead_us"] == 870 and windows["shared_surveys"] == 8
    assert windows["last_slow_tick"] == 188 and windows["last_worker_involuntary"] == 8
    assert windows["host_softnet_windows"] == 1 and windows["host_softnet_dropped"] == 7
    with tempfile.TemporaryDirectory() as scratch:
        stat = Path(scratch) / "stat"
        assert host_cpu_sample(stat) is None
        stat.write_text("cpu  1 2 3 4 5 6 7 8 12 50\ncpu0 1 1 1 1 1 1 1 1\n")
        assert host_cpu_sample(stat) == (36, 8)
        stat.write_text("cpu 1 2 3\n")
        assert host_cpu_sample(stat) is None
    assert host_steal_pct((36, 8), (236, 38)) == 15
    assert host_steal_pct(None, (1, 0)) is None
    assert host_steal_pct((36, 8), (36, 8)) is None
    assert host_steal_pct((36, 8), (46, 7)) is None
    assert host_steal_pct((36, 8), (46, 19)) is None
    assert PROFILES["threshold"] == THRESHOLD
    assert THRESHOLD_WORKERS == 8 and THRESHOLD_SENDERS == 0
    assert profile_threads("threshold", THRESHOLD) == (8, 0)
    for name, flags in [("before-tail", ("off","off","off")), ("tail-control", ("off","off","on")),
                        ("tail-only", ("on","off","on")), ("prefetch-only", ("off","on","on")),
                        ("tail-combined", ("on","on","on")), ("before-peak", ("on","on","off"))]:
        key = "threshold-active-" + name if name else "threshold"
        chosen = PROFILES[key]
        assert profile_threads(key, chosen) == (8, 0)
        assert chosen == {**BEFORE_PEAK, "TIDE_TX_TAIL_OVERLAP": flags[0],
                          "TIDE_FAN_PREFETCH": flags[1], "TIDE_WORKER_DIAGNOSTICS": flags[2]}
    for key, tx, dense in [("threshold-active-before-peak","off","off"),
                           ("threshold-active-predictive","on","off"),
                           ("threshold-active-dense","off","on"), ("threshold","on","on")]:
        assert PROFILES[key] == {**THRESHOLD,"TIDE_TX_PREDICTIVE":tx,"TIDE_SURVEY_CONVERGENCE":dense}
        assert profile_threads(key, PROFILES[key]) == (8, 0)
    for suffix, changed in (("control", 0), ("ready40", 1), ("ready46", 2),
                            ("split", 1), ("adaptive-split", 1), ("ranges", 1), ("route", 1)):
        key = "threshold-active-" + suffix
        assert profile_threads(key, PROFILES[key]) == (8, 0)
        assert sum(PROFILES[key][k] != v for k, v in BEFORE_CONVERGENCE.items()) == changed
    assert profile_threads("threshold-async-active", ACTIVE_ASYNC) == (4, 2)
    assert profile_threads("threshold-legacy", LEGACY_THRESHOLD) == (4, 2)
    assert profile_threads("threshold-inline-active", ACTIVE_INLINE) == (8, 0)
    assert THRESHOLD["TIDE_CURRENT"] == "on"
    assert THRESHOLD["TIDE_AOI_HISTORY"] == "survey"
    assert THRESHOLD["TIDE_TX_GROUPED_SCATTER"] == "on"
    assert THRESHOLD["TIDE_TX_GROUP_SHAPE_REUSE"] == "on"
    assert THRESHOLD["TIDE_TX_PLAN_HOT_REUSE"] == "on"
    assert THRESHOLD["TIDE_TX_SHARED_BODY_POOL"] == "on"
    assert THRESHOLD["TIDE_TX_INLINE_LOCAL_POOL"] == "on"
    assert THRESHOLD["TIDE_TX_INLINE_OWNER_BANK"] == "on"
    assert THRESHOLD["TIDE_TX_INLINE_BODY_BANK"] == "on"
    assert THRESHOLD["TIDE_TX_SCATTER_FUSED"] == "on"
    assert THRESHOLD["TIDE_FAN_SPATIAL_DELTA"] == "on"
    assert THRESHOLD["TIDE_FAN_SPATIAL_ADAPTIVE"] == "on"
    assert THRESHOLD["TIDE_FAN_SPATIAL_STEAL"] == "32"
    assert THRESHOLD["TIDE_FAN_SPATIAL_COST"] == "phase"
    assert THRESHOLD["TIDE_FAN_SPATIAL_STEAL_COST"] == "weighted"
    assert THRESHOLD["TIDE_FAN_PORT_ADAPTIVE"] == "on"
    assert THRESHOLD["TIDE_PORT_PARTITION"] == "bounded"
    assert THRESHOLD["TIDE_VIEW_DELTA"] == "on"
    assert THRESHOLD["TIDE_WIRE_DENSE_SUFFIX"] == "on"
    assert THRESHOLD["TIDE_TILE_EXTENT_DELTA"] == "on"
    assert THRESHOLD["TIDE_TILE_EXTENT_LOOKUP"] == "adaptive"
    assert THRESHOLD["TIDE_VIEW_REPLAY"] == "bulk"
    assert ACTIVE_ASYNC["TIDE_FAN_PORT_ADAPTIVE"] == "off"
    assert PROFILES["threshold-active-spatial-only"]["TIDE_FAN_PORT_ADAPTIVE"] == "off"
    assert PROFILES["threshold-active-no-steal"]["TIDE_FAN_PORT_ADAPTIVE"] == "off"
    assert THRESHOLD["TIDE_REL_EVENT_MOVE"] == "shared"
    assert LEGACY_WORKERS == 4 and LEGACY_SENDERS == 2
    assert LEGACY_THRESHOLD["TIDE_TX_BATCH_WIDTH"] == "32"
    assert LEGACY_THRESHOLD["TIDE_TX_PLAN_MEMO"] == "off"
    assert THRESHOLD["TIDE_TX_BATCH_WIDTH"] == "64"
    assert THRESHOLD["TIDE_TX_SELECTION_PLAN"] == "on"
    assert THRESHOLD["TIDE_TX_BATCH_BYTES"] == "262144"
    for key in ("TIDE_TX_PLAN_MEMO", "TIDE_TX_HEADER_REUSE", "TIDE_TX_FRAME_POOL",
                "TIDE_TX_REL_META_POOL", "TIDE_TX_RESOLVE_ONCE", "TIDE_TX_CACHE_DIRTY",
                "TIDE_TX_INLINE_SNAPSHOT", "TIDE_WIRE_REUSE"):
        assert THRESHOLD[key] == "on", key
    assert ACTIVE_INLINE["TIDE_TX_RING"] == "0"
    assert ACTIVE_INLINE["TIDE_TX_QUEUED_SCATTER"] == "on"
    assert ACTIVE_SURVEY["TIDE_TILE_AOI"] == "0"
    assert INLINE_MEASURED["TIDE_PORT_COST"] == "elapsed"
    assert INLINE_MEASURED["TIDE_TX_RING"] == "0"
    for key, value in (("TIDE_TX_BATCH_WIDTH", "65"), ("TIDE_TX_BATCH_BYTES", "-1")):
        try:
            validate_mode(key, value)
        except ValueError:
            pass
        else:
            raise AssertionError(f"invalid batch setting accepted: {key}")
    try:
        runtime_setting("TIDE_REL_EVENT_MOVE=on")
    except argparse.ArgumentTypeError:
        pass
    else:
        raise AssertionError("boolean accepted for enum mode")
    s = "tick 100 online 200 fanout p99 101us candidates/tick 300 bytes/player/s 42 tx drops 0 work p95/p99 500/900us input/sim/grid/wake p99 40/50/60/10us schedule_late p99 100us work_overruns 0/100"
    a = stage_summary(s, 200, 300)
    assert a["stage_windows"] == 1 and a["median_window_grid_p99_us"] == 60
    assert stage_summary(s, 500, 300) == {"stage_windows": 0}
    assert classify({"valid": True, "score": 200}, 0, 200) == "pass"
    assert classify({"valid": True, "score": 0}, 0, 200) == "fail"
    assert classify({"void": True}, 0, 200) == "void"
    assert classify({}, 2, 200) == "no-report"
    assert classify({"valid": False, "score": 200}, 2, 200) == "invalid"
    print("Parser self-test: PASS")

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--self-test", action="store_true")
    p.add_argument("--list-profiles", action="store_true",
                   help="print defaults, named profile overrides, build and browser variants as JSON; no binaries needed")
    p.add_argument("--profiles", nargs="+", choices=PROFILES,
                   default=["default", "reference"])
    p.add_argument("--seeds", nargs="+", type=positive, default=[42])
    p.add_argument("--count", type=positive, default=2000)
    p.add_argument("--secs", type=positive, default=300)
    p.add_argument("--warmup", choices=["ramp", "instant"], default="ramp")
    p.add_argument("--mode", choices=["hold", "ramp", "check"], default="hold",
                   help="hold, stepped capacity screen, or unscored referee conformance check")
    p.add_argument("--step-secs", type=positive,
                   help="seconds per ramp step (default: 45 in ramp mode, 60 for hold warmup)")
    p.add_argument("--ramp-start", type=positive, default=1000)
    p.add_argument("--ramp-step", type=positive, default=1000)
    p.add_argument("--judgment-window", type=positive, default=25,
                   help="ramp judgment seconds; must be shorter than --step-secs")
    p.add_argument("--port", type=positive, default=7300)
    p.add_argument("--workers", type=positive)
    p.add_argument("--senders", type=int)
    p.add_argument("--bot-threads", type=positive)
    p.add_argument("--server-cpus", help="taskset CPU list for the server process")
    p.add_argument("--bot-cpus", help="taskset CPU list for the load generator")
    for role in ("fan","io","send","sim","fish"):
        p.add_argument("--pin-"+role, help="server role-specific CPU list (Linux)")
    p.add_argument("--config", type=Path,
                   help="saved tune.py config; profiles and explicit settings override")
    p.add_argument("--server", type=Path, default=ENTRY / "target/release/tide-server")
    p.add_argument("--baseline-server", type=Path)
    p.add_argument("--setting", action="append", type=runtime_setting, default=[],
                   help="explicit runtime override; repeat for multiple keys")
    p.add_argument("--baseline-setting", action="append", type=runtime_setting, default=[],
                   help="explicit runtime override for baseline only")
    p.add_argument("--baseline-profile", choices=[x for x in PROFILES if x != "baseline"],
                   help="use identical selected runtime settings on an older/control binary")
    p.add_argument("--server-preload", type=Path,
                   help="optional locally installed allocator .so, server only")
    p.add_argument("--baseline-preload", type=Path,
                   help="optional locally installed allocator .so, baseline server only")
    p.add_argument("--profile-dir", type=Path,
                   help="LLVM raw profile directory; training binaries only")
    p.add_argument("--normal-exit", action="store_true",
                   help="training-only SIGTERM normal exit for post-link instrumentation")
    p.add_argument("--shutdown-timeout", type=positive, default=5,
                   help="seconds to wait for server shutdown before killing it")
    p.add_argument("--bot", type=Path, default=ROOT / "target/release/tide-bot")
    p.add_argument("--terrain", type=Path, default=ENTRY / "terrain.txt")
    p.add_argument("--out", type=Path,
                   default=ENTRY / "results/optimization" /
                   dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ"))
    args = p.parse_args()
    if args.list_profiles:
        print(json.dumps({"defaults": DEFAULT, "profiles": PROFILES, "build_variants": BUILD_VARIANTS, "browser_variants": BROWSER_VARIANTS}, indent=2, sort_keys=True))
        return 0
    if args.self_test:
        self_test()
        return 0
    if not sys.platform.startswith("linux"):
        p.error("use Linux or WSL2 for this runner")
    args.config_settings = {}
    if args.config is not None:
        try:
            cfg = read_tuning_config(args.config)
        except (OSError, ValueError) as e:
            p.error(f"cannot load --config: {e}")
        args.config_settings = cfg["settings"]
        if args.workers is None:
            args.workers = cfg["workers"]
        if args.senders is None:
            args.senders = cfg["senders"]
    if args.port > 65520 or (args.senders is not None and args.senders < 0):
        p.error("port must leave room for 16 sockets; senders cannot be negative")
    effective_step_secs = args.step_secs or (45 if args.mode == "ramp" else 60)
    if args.mode == "ramp" and args.judgment_window >= effective_step_secs:
        p.error("--judgment-window must be shorter than --step-secs")
    if args.mode == "ramp" and args.count < args.ramp_start:
        p.error("--count must be at least --ramp-start")
    if args.mode == "ramp" and (args.count - args.ramp_start) % args.ramp_step:
        p.error("--count must land on a configured ramp step")
    if len(set(args.seeds)) != len(args.seeds) or len(set(args.profiles)) != len(args.profiles):
        p.error("seeds and profiles must be unique within a run")
    if any(s >= 1 << 64 for s in args.seeds):
        p.error("seed must fit u64")
    if "baseline" in args.profiles and args.baseline_server is None:
        p.error("baseline profile requires --baseline-server")
    for name in ("server", "baseline_server", "bot", "terrain", "out",
                 "server_preload", "baseline_preload"):
        path = getattr(args, name)
        if path is not None:
            path = path.resolve()
            setattr(args, name, path)
            if name != "out" and not path.is_file():
                p.error(f"missing {name}: {path}")
    if args.profile_dir is not None:
        args.profile_dir = args.profile_dir.resolve()
        if "baseline" in args.profiles:
            p.error("profile collection is for the instrumented current server only")
        args.profile_dir.mkdir(parents=True, exist_ok=True)
    args.out.mkdir(parents=True, exist_ok=False)
    print("LOCAL comparison only: server and load generator share this machine.")
    print(f"Results: {args.out}", flush=True)
    rows = []
    stopped_profiles = set()
    for i, seed in enumerate(args.seeds):
        # Reverse the order on alternating seeds to reduce systematic bias.
        profiles = args.profiles if i % 2 == 0 else args.profiles[::-1]
        for profile in profiles:
            if profile in stopped_profiles:
                continue
            print(f"{profile}, seed={seed}: starting fresh {args.mode}", flush=True)
            row = run_case(args, profile, seed, args.out / f"{seed}-{profile}")
            rows.append(row)
            fields = list(dict.fromkeys(k for r in rows for k in r))
            with (args.out / "summary.csv").open("w", newline="") as f:
                writer = csv.DictWriter(f, fieldnames=fields)
                writer.writeheader()
                writer.writerows(rows)
            print(f"{profile}, seed={seed}: {row['status']}; "
                  f"score={row.get('score')}, p99={row.get('tick_p99')} ms",
                  flush=True)
            if row["stopped_below_10k"]:
                stopped_profiles.add(profile)
                print(f"{profile}: stopped below 10,000 bots", flush=True)
            time.sleep(2)
    return 0 if all(r["status"] == "pass" for r in rows) else 1

if __name__ == "__main__":
    sys.exit(main())
