#!/usr/bin/env python3
"""Bounded coordinate search, then independent-seed 300-second local holds.

No changes to the bot, referee, server binaries or competition build. This
is not a global optimizer or an official capacity/score result.
"""
import argparse
import datetime as dt
import json
import math
from pathlib import Path
import os
import shlex
import subprocess
import sys

from bench import (DEFAULT, PROFILES, runtime_setting, positive, digest,
                   profile_threads, read_tuning_config)

ENTRY = Path(__file__).resolve().parents[1]
ROOT = ENTRY.parents[1]
BENCH = ENTRY / "tools/bench.py"

# Families are ordered so a limited budget can target selected bottlenecks
# first. Each choice changes only the declared knobs, except documented
# compatibility normalization. Cross-family combinations emerge by search.
GROUPS = {
    "threads": [
        {"workers": w, "senders": s}
        for w, s in [(4,0),(6,0),(8,0),(4,1),(6,1),(4,2),(6,2)]
    ],
    "io": [
        {"TIDE_UDP_IO": n, "TIDE_RX_WIDTH": width}
        for n,width in [("16","16"),("8","16"),("4","16"),("4","32"),("2","32")]
    ],
    "rx-index": [{"TIDE_RX_INDEX": k} for k in ("hash","direct","tagged","tagged4")],
    "rx-descriptors": [{"TIDE_RX_DESC_REUSE": k} for k in ("off","on")],
    "rx-adaptive": [{"TIDE_RX_ADAPTIVE": k,"TIDE_RX_WIDTH": str(n)} for n in (16,32,64) for k in ("off","on")],
    "tx-shared-gso": [{"TIDE_TX_SHARED_GSO": k} for k in ("off","on")],
    # Screen the complete sender paths, not a memcpy-only microbenchmark.
    # Both choices use the same sender count. Inline snapshot workers
    # and asynchronous senders can both serve queued scatter plans.
    "tx-shared-layout": [
        {"TIDE_TX_SHARED_STATE": "copy", "TIDE_TX_QUEUED_SCATTER": "off",
         "TIDE_TX_PARTIAL_SCATTER": "0"},
        {"TIDE_TX_SHARED_STATE": "scatter", "TIDE_TX_QUEUED_SCATTER": "on",
         "TIDE_TX_PARTIAL_SCATTER": "0"},
    ],
    "tx-batch-classify": [{"TIDE_TX_BATCH_CLASSIFY": k} for k in ("off","on")],
    "tx-contiguous": [{"TIDE_TX_CONTIG_SEND": c,"TIDE_TX_SHARED_GSO": g} for c in ("off","on") for g in ("off","on")],
    "tx-desc": [{"TIDE_TX_DESC": d,"TIDE_TX_SHARED_GSO": g,"senders": 2} for d in ("stack","rearm","template") for g in ("off","on")],
    "tx-desc-scatter": [{"TIDE_TX_DESC": d,"TIDE_TX_QUEUED_SCATTER": "on","TIDE_TX_SCATTER_COMPACT": "on","TIDE_TX_IOV_REUSE": "on","TIDE_TX_SHARED_GSO": "on","senders": 2} for d in ("stack","rearm","template")],
    "tx-ring-cache": [{"TIDE_TX_RING": str(n),"TIDE_TX_RING_CACHE": k,"senders": 2} for n in (8,32,128) for k in ("off","on")],
    "tx-ring-wake-burst": [{"TIDE_TX_RING": "32","TIDE_TX_RING_WAKE_GATE": w,"TIDE_TX_RING_COMPLETION_BURST": c,"senders": 2} for w in ("off","on") for c in ("off","on")],
    "tx-ring-sparse": [{"TIDE_TX_RING": "32","TIDE_TX_RING_SPARSE": s,"TIDE_TX_RING_WAKE_GATE": w,"senders": 2} for s in ("off","on") for w in ("off","on")],
    "tx-ring-coalesce": [{"TIDE_TX_RING": "32","TIDE_TX_RING_SPARSE": "on","TIDE_TX_RING_COALESCE": c,"TIDE_TX_RING_WAKE_GATE": w,"senders": 2} for c in ("off","on") for w in ("off","on")],
    "tx-ring-fused-wake": [{"TIDE_TX_RING": "32","TIDE_TX_RING_SPARSE": "on","TIDE_TX_RING_WAKE_GATE": "on","TIDE_TX_RING_COALESCE": c,"TIDE_TX_RING_FUSED_WAKE": f,"senders": 2} for c,f in [("off","off"),("on","off"),("off","on")]],
    "tx-ring-group-send": [{"TIDE_TX_RING": "32","TIDE_TX_RING_READ_BURST": "on","TIDE_TX_RING_COMPLETION_BURST": "on","TIDE_TX_RING_GROUP_SEND": g,"TIDE_TX_SHARED_GSO": s,"senders": 2} for g in ("off","on") for s in ("off","on")],
    "tx-ring-quantum": [{"TIDE_TX_RING": "32","TIDE_TX_RING_SPARSE": "on","TIDE_TX_RING_QUANTUM": q,"TIDE_TX_RING_READ_BURST": "on","TIDE_TX_RING_COMPLETION_BURST": "on","senders": 2} for q in ("4","8","16","adaptive")],
    "tx-ring-publish": [{"TIDE_TX_RING": "32","TIDE_TX_RING_PUBLISH": str(n),"TIDE_TX_RING_CACHE": "on","senders": 2} for n in (1,2,3,4)],
    "tx-ring-retry": [{"TIDE_TX_RING": "32","TIDE_TX_RING_RETRY_NOTIFY": str(n),"senders": 2} for n in (1,8,32,64)],
    "tx-ring-read-burst": [{"TIDE_TX_RING": "32","TIDE_TX_RING_READ_BURST": r,"TIDE_TX_RING_COMPLETION_BURST": c,"TIDE_TX_RING_CACHE": "on","senders": 2} for r in ("off","on") for c in ("off","on")],
    "tx-recycle-try": [{"TIDE_TX_RECYCLE_TRY": k,"TIDE_TX_SHARDED_POOL": "on","senders": 2} for k in ("off","on")],
    "tx-recycle-stage": [{"TIDE_TX_RECYCLE_STAGE": s,"TIDE_TX_RECYCLE_TRY": t,"TIDE_TX_SHARDED_POOL": "on","senders": 2} for s in ("off","on") for t in ("off","on")],
    "tx-batch-cache": [{"TIDE_TX_BATCH_CACHE": str(n),"TIDE_TX_SHARDED_POOL": "on","senders": 2} for n in (0,4,8,16)],
    "tx-recycle-affine": [{"TIDE_TX_RING": "32","TIDE_TX_SHARDED_POOL": "on","TIDE_TX_RECYCLE_AFFINE": a,"TIDE_TX_SIZE_CLASSES": c,"TIDE_TX_SHARED_CLASSES": c,"senders": 2} for a in ("off","on") for c in ("off","on")],
    "tx-reverse-sync": [{"TIDE_TX_RING": "32","TIDE_TX_SHARDED_POOL": "on","TIDE_TX_RECYCLE_REVERSE": "8","TIDE_TX_REVERSE_SYNC": k,"TIDE_TX_SIZE_CLASSES": "on","TIDE_TX_RING_CACHE": "on","TIDE_TX_BATCH_CACHE": "8","TIDE_TX_LAZY_QUEUE": "on","senders": 2} for k in ("tracked","untracked","burst")],
    "tx-recycle-reverse": [{"TIDE_TX_RING": "32","TIDE_TX_SHARDED_POOL": "on","TIDE_TX_RECYCLE_AFFINE": a,"TIDE_TX_RECYCLE_REVERSE": str(n),"TIDE_TX_SIZE_CLASSES": "on","TIDE_TX_SHARED_CLASSES": "on","TIDE_TX_BATCH_CACHE": "8","TIDE_TX_LAZY_QUEUE": "on","senders": 2} for a,n in [("off",0),("on",0),("off",2),("off",4),("off",8),("off",16),("off",32)]],
    "tx-shared-classes": [{"TIDE_TX_SIZE_CLASSES": "on","TIDE_TX_SHARDED_POOL": "on","TIDE_TX_SHARED_CLASSES": k,"TIDE_TX_CLASS_REFILL": str(n),"senders": 2} for k,n in [("off",8),("on",1),("on",4),("on",8),("on",16),("on",32)]],
    "tx-lazy-queue": [{"TIDE_TX_LAZY_QUEUE": k,"TIDE_TX_SHARDED_POOL": "on","senders": 2} for k in ("off","on")],
    "tx-dirty-flush": [{"TIDE_TX_DIRTY_FLUSH": k} for k in ("off","on")],
    "tx-ring-drain": [{"TIDE_TX_RING": "32","TIDE_TX_RING_DRAIN_ONCE": k,"senders": 2} for k in ("off","on")],
    "rx-buffer-layout": [{"TIDE_RX_BUFFER_LAYOUT": k} for k in ("full","split-1536","split-2048")],
    "rx-fast-data": [{"TIDE_RX_FAST_DATA": d,"TIDE_RX_FAST_FRAME": f} for d in ("off","on") for f in ("off","on")],
    "world-index": [{"TIDE_WORLD_INDEX": k} for k in ("hash","paged","flat")],
    "grid-live": [{"TIDE_GRID_LIVE": k} for k in ("off","on")],
    "grid-incremental": [{"TIDE_GRID_RECORD": "incremental","TIDE_GRID_LIVE": "on","TIDE_GRID_INCREMENTAL": k} for k in ("reference","lazy","reuse")],
    "grid-dirty-rows": [{"TIDE_GRID_RECORD": "incremental","TIDE_GRID_LIVE": "on","TIDE_GRID_INCREMENTAL": "reuse","TIDE_GRID_LOOKUP": "persistent","TIDE_GRID_DIRTY_ROWS": k} for k in ("off","on")],
    "rx-idle": [{"TIDE_RX_IDLE_INDEX": k} for k in ("off","on")],
    "rx-clock": [{"TIDE_RX_BATCH_CLOCK": k} for k in ("off","on")],
    "rx-ingress": [{"TIDE_RX_FAST_FRAME": f, "TIDE_RX_INBOX_SWAP": s} for f in ("off","on") for s in ("off","on")],
    "rx-inbox-batches": [{"TIDE_RX_INBOX_BATCHES": str(n)} for n in (0,8,32,64)],
    "rx-reorder-hint": [{"TIDE_RX_REORDER_HINT": h,"TIDE_RX_FLAT_REORDER": f} for h in ("off","on") for f in ("off","on")],
    "rx-ready": [{"TIDE_UDP_IO": "4","TIDE_RX_READY_ONLY": k} for k in ("off","on")],
    "rx-gro": [{"TIDE_RX_GRO": k} for k in ("off","on")],
    "socket-buffers": [{"TIDE_UDP_RCVBUF": str(m<<20),"TIDE_UDP_SNDBUF": str(m<<20)} for m in (4,16,32,64)],
    "rx-schedule": [{"TIDE_RX_BUDGET": str(b),"TIDE_RX_POLL_MS": str(ms)} for b,ms in ((64,20),(256,20),(1024,20),(256,5))],
    "grid": [
        {"TIDE_GRID_RECORD": record, "TIDE_GRID_SORT": sort}
        for record,sort in [("full","comparison"),("compact","radix"),
                            ("packed","comparison"),("packed","radix"),("packed","radix-fused"),("packed","hierarchical"),("packed","radix-parallel"),("packed","hierarchical-parallel"),
                            ("incremental","comparison")]
    ],
    "grid-lookup": [{"TIDE_GRID_LOOKUP": k} for k in ("direct","binary","bitmap","persistent")],
    "prefetch": [{"TIDE_GRID_PREFETCH": str(n)} for n in (0,4,8,16,32)],
    "grid-publish": [{"TIDE_GRID_PARALLEL": str(n)} for n in (0,1024,4096,8192)],
    "grid-parallel-sort": [{"TIDE_GRID_SORT": k,"TIDE_GRID_SORT_MIN": str(n),"TIDE_GRID_RECORD": "packed"} for k in ("radix-parallel","hierarchical-parallel") for n in (1024,4096,8192)],
    "aoi": [
        {"TIDE_AOI": k, "TIDE_CELL_BOUNDS": bounds}
        for k,bounds in [("avx2","off"),("avx2","on"),("avx2-asm","off"),
                         ("avx2-asm","on"),("avx512","off"),("avx512","on")]
    ],
    "membership": [
        {"TIDE_MEMBERSHIP": k, "TIDE_MEM_STORAGE": storage}
        for k,storage in [("mask","dense"),("word","dense"),("word-runs","dense"),
                          ("mask","indexed"),("mask","adaptive"),("word-runs","adaptive")]
    ],
    "membership-grouped": [
        {"TIDE_MEMBERSHIP": k, "TIDE_MEM_STORAGE": storage}
        for k,storage in [("mask","dense"),("grouped","dense"),("grouped","adaptive")]
    ],
    "cell-bounds": [{"TIDE_CELL_BOUNDS": k} for k in ("off","on","subcell")],
    "mem-storage": [{"TIDE_MEM_STORAGE": k} for k in ("dense","indexed","adaptive","window","tagged","ranked","ranked-adaptive")],
    "mem-ranked": [{"TIDE_MEM_STORAGE": k,"TIDE_MEM_DEPARTURES": dep} for k in ("indexed","ranked","ranked-adaptive") for dep in ("reference","direct")],
    "mem-departures": [{"TIDE_MEM_DEPARTURES": k} for k in ("reference","direct")],
    "word-fast": [{"TIDE_MEMBERSHIP": "word-runs","TIDE_WORD_FAST": k} for k in ("off","on")],
    "word-run-layout": [{"TIDE_MEMBERSHIP": "word-runs","TIDE_GRID_RECORD": "incremental","TIDE_GRID_LIVE": "on","TIDE_GRID_INCREMENTAL": "reuse","TIDE_GRID_LOOKUP": "persistent","TIDE_GRID_DIRTY_ROWS": "on","TIDE_WORD_RUN_LAYOUT": k} for k in ("flat","rows")],
    "movement": [
        {"TIDE_MOVEMENT": k, "TIDE_SIM_ITER": it}
        for k,it in [("specialized","scan"),("specialized","active"),
                     ("specialized","adaptive"),("cached","active"),
                     ("region","adaptive"),("region","parallel"),
                     ("specialized","simd"),("specialized","simd-parallel"),
                     ("specialized","persistent"),("specialized","persistent-parallel")]
    ],
    "fanout": [{"TIDE_FANOUT": k} for k in ("rayon","fine","weighted","spatial","affine","affine-balanced")],
    "fanout-affine": [{"TIDE_FANOUT": k,"TIDE_FAN_TILE": str(n)} for k in ("affine","affine-balanced") for n in (32,64,128,256)],
    "fanout-affine-jobs": [{"TIDE_FANOUT": k,"TIDE_FAN_AFFINE_JOBS": j} for k in ("affine","affine-balanced") for j in ("borrowed","indexed")],
    "fish-event-move": [{"TIDE_FISH_EVENT_MOVE": m,"TIDE_FISH_RECYCLE": r} for m in ("off","on") for r in ("off","on")],
    "shared-aoi": [{"TIDE_SHARED_AOI": str(n)} for n in (0,2,4,8)],
    "group-aoi": [{"TIDE_GROUP_AOI": str(n)} for n in (0,2,4,8)],
    "aoi-batch": [{"TIDE_AOI_BATCH": str(n)} for n in (0,32,64)],
    "state-count": [{"TIDE_STATE_COUNT": k} for k in ("runs","mask")],
    "event-move": [{"TIDE_REL_EVENT_MOVE": k} for k in ("off","single","shared")],
    "cache": [{"TIDE_INFO_CACHE": k} for k in ("off","on")],
    "fish": [{"TIDE_FISH_RECYCLE": k,"TIDE_FISH_SESSIONS": s}
             for k in ("off","on") for s in ("hash","paged")],
    "rank": [{"TIDE_RANK_BOARD": k} for k in ("sort","top")],
    "fish-tables": [{"TIDE_FISH_TABLES": k} for k in ("off","on")],
    "fish-deadlines": [{"TIDE_FISH_DEADLINES": k} for k in ("tree","bucket","wheel")],
    "fish-members": [{"TIDE_FISH_MEMBERS": k} for k in ("vec","inline")],
    "fish-departed": [{"TIDE_FISH_DEPARTED": k} for k in ("tokens","slots")],
    "fish-crew-scratch": [{"TIDE_FISH_CREW_SCRATCH": k} for k in ("vec","stack")],
    "fish-invites": [{"TIDE_FISH_INVITES": k} for k in ("hash","inline")],
    "account-keys": [{"TIDE_ACCOUNT_KEYS": k} for k in ("text","raw")],
    "progress-rows": [{"TIDE_PROGRESS_ROWS": k} for k in ("dense","sparse")],
    "packing": [
        {"TIDE_TX_DIRECT_PACK": direct,"TIDE_TX_SIZE_CLASSES": pool,"TIDE_TX_SCATTER": scatter}
        for direct,pool,scatter in [("off","off","off"),("on","off","off"),
                                    ("on","on","off"),("off","on","on")]
    ],
    "planned-pack": [{"TIDE_TX_PLANNED_PACK": k} for k in ("off","on")],
    "queued-scatter": [{"TIDE_TX_QUEUED_SCATTER": k,"senders": n} for n in (1,2,4) for k in ("off","on")],
    "scatter-reuse": [{"TIDE_TX_QUEUED_SCATTER": "on","TIDE_TX_SNAPSHOT_MOVE": move,"TIDE_TX_IOV_REUSE": iov,"senders": n} for n in (1,2) for move,iov in (("off","off"),("on","off"),("off","on"),("on","on"))],
    "scatter-compact": [{"TIDE_TX_QUEUED_SCATTER": "on","TIDE_TX_SCATTER_COMPACT": compact,"TIDE_TX_SCATTER_POOL": pool,"TIDE_TX_SHARDED_POOL": "on","senders": n} for n in (1,2,4) for compact,pool in (("off","off"),("on","off"),("on","on"))],
    "ack-fast": [{"TIDE_REL_ACK_FAST": k,"TIDE_UDP_SPLIT_RELIABLE": "on"} for k in ("off","on")],
    "ack-owner": [{"TIDE_REL_ACK_OWNER": k,"TIDE_REL_ACK_FAST": f,"TIDE_UDP_SPLIT_RELIABLE": "on"} for k in ("off","on") for f in ("off","on")],
    "ack-clear": [{"TIDE_REL_ACK_CLEAR": k} for k in ("off","on")],
    # Auto is safe on all builds; select udp-queue-soa for actual SIMD.
    "rel-scan": [{"TIDE_REL_SCAN": k} for k in ("scalar","auto")],
    "quiet-pack": [{"TIDE_TX_SINGLE_PACK": s,"TIDE_TX_PLANNED_PACK": p} for s in ("off","on") for p in ("off","on")],
    "queues": [
        {"TIDE_TX_QUEUE": q,"TIDE_TX_RING": ring,"TIDE_TX_SHARDED_POOL": pool}
        for q,ring,pool in [("0","0","off"),("0","0","on"),("32","0","on"),
                            ("0","8","on"),("0","32","on")]
    ],
    "reliable": [
        {"TIDE_UDP_SPLIT_RELIABLE": split,"TIDE_TX_RESEND_HINT": hint,
         "TIDE_REL_BODY": body,"TIDE_RX_FLAT_REORDER": flat}
        for split,hint,body,flat in [("off","off","vec","off"),("on","on","vec","off"),
                                    ("on","on","inline","on"),("on","on","slab","on")]
    ],
    "stats": [
        {"TIDE_NET_STATS_BATCH": stats,"TIDE_RX_LAZY_LIMITS": lazy,
         "TIDE_TX_EARLY_UNLOCK": early}
        for stats,lazy,early in [("off","off","off"),("on","on","on")]
    ],
}

def start_config(profile, settings=(), saved=None, workers=None, senders=None):
    # Match bench.py's precedence. Keep the exact control, including dormant
    # switches which may become active when a trial changes sender count.
    opts = {**(saved["settings"] if saved else DEFAULT), **PROFILES[profile], **dict(settings)}
    default_workers, default_senders = profile_threads(profile, opts)
    if workers is None:
        workers = saved["workers"] if saved else (default_workers or 6)
    if senders is None:
        senders = saved["senders"] if saved else (default_senders or 0)
    return {"settings": opts, "workers": workers, "senders": senders}

def normalize(cfg):
    # Normalize ineffective/incompatible experiments, not gameplay.
    cfg = {"settings": dict(cfg["settings"]), "workers": cfg["workers"],
           "senders": cfg["senders"]}
    s = cfg["settings"]
    if s["TIDE_FANOUT"] == "port-phase":
        cfg["senders"] = 0
    if cfg["senders"] == 0:
        s.update(TIDE_TX_RING="0", TIDE_TX_QUEUE="0", TIDE_TX_SHARDED_POOL="off")
        if s["TIDE_TX_INLINE_SNAPSHOT"] == "off":
            s["TIDE_TX_QUEUED_SCATTER"] = "off"
    else:
        s["TIDE_TX_SCATTER"] = "off"
    if s["TIDE_TX_QUEUED_SCATTER"] == "off":
        s.update(TIDE_TX_SNAPSHOT_MOVE="off", TIDE_TX_IOV_REUSE="off", TIDE_TX_SCATTER_COMPACT="off")
    # Inline TX returns compact plans to its own local cache.
    if s["TIDE_TX_SCATTER_COMPACT"] == "off" or (cfg["senders"] and s["TIDE_TX_SHARDED_POOL"] == "off"):
        s["TIDE_TX_SCATTER_POOL"] = "off"
    if s["TIDE_RX_BATCH"] == "0":
        s["TIDE_RX_GRO"] = "off"
        s["TIDE_RX_BATCH_CLOCK"] = "off"
    if s["TIDE_TX_RING"] != "0":
        s["TIDE_TX_QUEUE"] = "0"
    else:
        s["TIDE_TX_RING_SPARSE"] = "off"
        s["TIDE_TX_RING_READ_BURST"] = "off"
        s["TIDE_TX_RING_PUBLISH"] = "1"
        s["TIDE_TX_RING_RETRY_NOTIFY"] = "1"
        s["TIDE_TX_RING_QUANTUM"] = "4"
    if s["TIDE_TX_RING_SPARSE"] == "off":
        s["TIDE_TX_RING_COALESCE"] = "off"
    if s["TIDE_TX_RING_SPARSE"] == "off" or s["TIDE_TX_RING_WAKE_GATE"] == "off":
        s["TIDE_TX_RING_FUSED_WAKE"] = "off"
    if s["TIDE_TX_RING_FUSED_WAKE"] == "on":
        s["TIDE_TX_RING_COALESCE"] = "off"
    if s["TIDE_TX_RING_READ_BURST"] == "off" or s["TIDE_TX_RING_COMPLETION_BURST"] == "off":
        s["TIDE_TX_RING_GROUP_SEND"] = "off"
    if s["TIDE_TX_RING"] == "0" or s["TIDE_TX_SHARDED_POOL"] == "off":
        s["TIDE_TX_RECYCLE_AFFINE"] = "off"
        s["TIDE_TX_RECYCLE_REVERSE"] = "0"
    if s["TIDE_TX_RECYCLE_REVERSE"] == "0":
        s["TIDE_TX_REVERSE_SYNC"] = "tracked"
    if s["TIDE_TX_RECYCLE_REVERSE"] != "0":
        s["TIDE_TX_RECYCLE_AFFINE"] = "off"
        s["TIDE_TX_SHARED_CLASSES"] = "off"
        s["TIDE_TX_RECYCLE_STAGE"] = "off"
        s["TIDE_TX_RECYCLE_TRY"] = "off"
    if s["TIDE_FANOUT"] not in ("affine","affine-balanced"):
        s["TIDE_FAN_AFFINE_JOBS"] = "borrowed"
    if s["TIDE_GRID_RECORD"] != "incremental":
        s["TIDE_GRID_INCREMENTAL"] = "reference"
    if s["TIDE_GRID_INCREMENTAL"] != "reuse" or s["TIDE_GRID_LOOKUP"] != "persistent":
        s["TIDE_GRID_DIRTY_ROWS"] = "off"
    if s["TIDE_GRID_RECORD"] == "incremental":
        s["TIDE_GRID_SORT"] = "comparison"
    if s["TIDE_MEMBERSHIP"] != "word-runs":
        s["TIDE_WORD_RUN_LAYOUT"] = "flat"
    if s["TIDE_MEMBERSHIP"] not in ("word","word-runs"):
        s["TIDE_WORD_FAST"] = "off"
    if s["TIDE_GRID_RECORD"] == "full":
        s["TIDE_GRID_PREFETCH"] = "0"
    if s["TIDE_SIM_ITER"] in ("simd","simd-parallel","persistent","persistent-parallel") and s["TIDE_MOVEMENT"] != "specialized":
        s["TIDE_SIM_ITER"] = "parallel" if s["TIDE_SIM_ITER"].endswith("-parallel") else "scan"
    return cfg

def apply(cfg, change):
    out = {"settings": dict(cfg["settings"]), "workers": cfg["workers"],
           "senders": cfg["senders"]}
    for k,v in change.items():
        if k in ("workers","senders"):
            out[k] = v
        else:
            assert k in DEFAULT, k
            out["settings"][k] = v
    return normalize(out)

def key(cfg):
    return json.dumps(normalize(cfg), sort_keys=True, separators=(",",":"))

def save(path, obj):
    tmp = path.with_suffix(path.suffix+".tmp")
    tmp.write_text(json.dumps(obj, indent=2, allow_nan=False)+"\n")
    tmp.replace(path)

def numeric(v):
    return isinstance(v,(int,float)) and not isinstance(v,bool) and math.isfinite(v) and v>=0

def rank(rows, seeds, count):
    # Fixed-population local ranking: EVERY seed must have a valid pass.
    # Then minimize worst-seed jitter, worst-seed bytes, then input p99.
    # This is deliberately conservative, not a claim about true max capacity.
    if len(rows)!=len(seeds) or {r["seed"] for r in rows}!=set(seeds):
        return None
    if any(r.get("status")!="pass" or r.get("exit")!=0 or r.get("score")!=count
           or not all(numeric(r.get(k)) for k in ("tick_p99","bytes_per_player_s","input_p99"))
           for r in rows):
        return None
    return [max(r[k] for r in rows) for k in ("tick_p99","bytes_per_player_s","input_p99")]

def hold(a, cfg, seed, secs, trial):
    cmd = [sys.executable,str(BENCH),"--profiles","default","--server",str(a.server),
           "--bot",str(a.bot),"--terrain",str(a.terrain),"--count",str(a.count),
           "--secs",str(secs),"--seeds",str(seed),"--warmup",a.warmup,
           "--port",str(a.port),"--workers",str(cfg["workers"]),
           "--senders",str(cfg["senders"]),"--out",str(trial)]
    for k,v in sorted(cfg["settings"].items()):
        if v != DEFAULT[k]:
            cmd += ["--setting",f"{k}={v}"]
    for field in ("bot_threads","server_cpus","bot_cpus","pin_fan","pin_io","pin_send","pin_sim","pin_fish",
                  "server_preload"):
        v = getattr(a,field)
        if v is not None:
            cmd += ["--"+field.replace("_","-"),str(v)]
    env=os.environ.copy()
    env.pop("LD_PRELOAD",None)
    print("+ "+shlex.join(cmd),flush=True)
    code = subprocess.run(cmd,cwd=ENTRY,env=env).returncode
    path = trial / f"{seed}-default" / "summary.json"
    row = {"seed":seed,"status":"no-summary"}
    if path.is_file():
        try:
            row.update(json.loads(path.read_text()))
        except (OSError,ValueError):
            row["status"]="bad-summary"
    row["exit"]=code
    row["seed"]=seed
    return row

def self_test():
    c=start_config("default")
    assert apply(c,{"TIDE_TX_RING":"32"})==c
    c=apply(c,{"senders":2,"TIDE_TX_RING":"32","TIDE_TX_QUEUE":"8"})
    assert c["settings"]["TIDE_TX_QUEUE"]=="0"
    active=start_config("threshold")
    assert (active["workers"],active["senders"])==profile_threads("threshold",PROFILES["threshold"])
    assert active["settings"]=={**DEFAULT,**PROFILES["threshold"]}
    assert key(active)==key(apply(active,{}))
    trial=apply(active,{"workers":4})
    for knob in ("QUEUED_SCATTER","SNAPSHOT_MOVE","IOV_REUSE","SCATTER_COMPACT","SCATTER_POOL"):
        assert trial["settings"]["TIDE_TX_"+knob]=="on",knob
    assert apply(trial,{"TIDE_TX_INLINE_SNAPSHOT":"off"})["settings"]["TIDE_TX_QUEUED_SCATTER"]=="off"
    assert apply(start_config("threshold-inline-active"),{"senders":2})["senders"]==0
    asynchronous=start_config("threshold-async-active")
    assert (asynchronous["workers"],asynchronous["senders"])==(4,2)
    override=start_config("threshold",saved=asynchronous,senders=0)
    assert (override["workers"],override["senders"])==(4,0)
    a={"seed":1,"status":"pass","exit":0,"score":100,
       "tick_p99":7,"bytes_per_player_s":1000,"input_p99":12}
    assert rank([a],[1],100)==[7,1000,12]
    assert rank([a],[1,2],100) is None
    assert rank([{**a,"status":"void"}],[1],100) is None
    print("tuning configuration helper: PASS")

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--self-test",action="store_true")
    p.add_argument("--list-groups",action="store_true")
    p.add_argument("--groups",nargs="+",choices=GROUPS,
                   default=["threads","io","grid","aoi","membership","movement","fanout","packing","reliable"])
    p.add_argument("--start-profile",choices=[x for x in PROFILES if x!="baseline"],default="default")
    p.add_argument("--setting",action="append",type=runtime_setting,default=[])
    p.add_argument("--count",type=positive,default=2000)
    p.add_argument("--secs",type=positive,default=90)
    p.add_argument("--seeds",nargs="+",type=positive,default=[42])
    p.add_argument("--final-seeds",nargs="+",type=positive,default=[617,2027])
    p.add_argument("--final-secs",type=positive,default=300)
    p.add_argument("--finalists",type=positive,default=3)
    p.add_argument("--skip-final",action="store_true")
    p.add_argument("--max-configs",type=positive,default=30,
                   help="exploratory configuration budget, excluding final holds")
    p.add_argument("--rounds",type=positive,default=1)
    p.add_argument("--config",type=Path,help="saved configuration from a previous tuning pass")
    p.add_argument("--workers",type=positive)
    p.add_argument("--senders",type=int)
    p.add_argument("--port",type=positive,default=7300)
    p.add_argument("--warmup",choices=["ramp","instant"],default="ramp")
    p.add_argument("--bot-threads",type=positive)
    p.add_argument("--server-cpus")
    p.add_argument("--bot-cpus")
    for role in ("fan","io","send","sim","fish"):
        p.add_argument("--pin-"+role)
    p.add_argument("--server-preload",type=Path)
    p.add_argument("--server",type=Path,default=ENTRY/"target/release/tide-server")
    p.add_argument("--bot",type=Path,default=ROOT/"target/release/tide-bot")
    p.add_argument("--terrain",type=Path,default=ENTRY/"terrain.txt")
    p.add_argument("--out",type=Path,default=ENTRY/"results/tune"/
                   dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ"))
    a=p.parse_args()
    if a.self_test:
        self_test()
        return 0
    if a.list_groups:
        print(json.dumps(GROUPS,indent=2))
        return 0
    if not sys.platform.startswith("linux"):
        p.error("use Linux or WSL2")
    saved = None
    if a.config is not None:
        try:
            saved = read_tuning_config(a.config)
        except (OSError, ValueError) as e:
            p.error(f"cannot load --config: {e}")
    base = start_config(a.start_profile,a.setting,saved,a.workers,a.senders)
    a.workers, a.senders = base["workers"], base["senders"]
    if base["settings"]["TIDE_FANOUT"] == "port-phase" and a.senders:
        p.error("port-phase requires --senders 0")
    if a.port>65520 or a.senders<0 or a.final_secs<300:
        p.error("invalid port, sender count or final hold shorter than 300 seconds")
    if (len(set(a.seeds))!=len(a.seeds) or len(set(a.final_seeds))!=len(a.final_seeds)
        or set(a.seeds)&set(a.final_seeds)
        or any(s>=1<<64 for s in a.seeds+a.final_seeds)):
        p.error("exploratory and final seeds must be unique, disjoint u64 values")
    for name in ("server","bot","terrain","server_preload"):
        path=getattr(a,name)
        if path is not None:
            path=path.resolve()
            if not path.is_file():p.error(f"missing {name}: {path}")
            setattr(a,name,path)
    out=a.out.resolve()
    out.mkdir(parents=True,exist_ok=False)
    args={k:str(v) if isinstance(v,Path) else v for k,v in vars(a).items()}
    save(out/"config.json",{"args":args,"server_sha256":digest(a.server),
                            "bot_sha256":digest(a.bot),"terrain_sha256":digest(a.terrain),
                            "allocator_sha256":digest(a.server_preload) if a.server_preload else None,
                            "note":"Fixed-population local search; not official capacity or global optimum"})
    results={}
    def evaluate(cfg,group):
        k=key(cfg)
        if k in results:return results[k]
        if len(results)>=a.max_configs:return None
        name=f"c{len(results):04d}"
        item={"id":name,"group":group,"config":cfg,"rows":[],"rank":None}
        results[k]=item
        for seed in a.seeds:
            item["rows"].append(hold(a,cfg,seed,a.secs,out/"explore"/f"{name}-{seed}"))
            save(out/"exploration.json",list(results.values()))
            # A failed trial cannot be promoted; do not waste remaining
            # exploratory seeds on this configuration.
            if item["rows"][-1]["status"]!="pass" or item["rows"][-1]["exit"]!=0:break
        item["rank"]=rank(item["rows"],a.seeds,a.count)
        save(out/"exploration.json",list(results.values()))
        print(name,group,"rank=",item["rank"],flush=True)
        return item
    baseline=evaluate(base,"control")
    current=baseline
    for _ in range(a.rounds):
        before=key(current["config"])
        for group in a.groups:
            # All choices within one family share the same starting point.
            anchor=current["config"]
            best=current
            for change in GROUPS[group]:
                trial=evaluate(apply(anchor,change),group)
                if trial is None:break
                if trial["rank"] is not None and (best["rank"] is None or trial["rank"]<best["rank"]):
                    best=trial
            current=best
            if len(results)>=a.max_configs:break
        if len(results)>=a.max_configs or key(current["config"])==before:break
    passing=sorted((r for r in results.values() if r["rank"] is not None),key=lambda r:r["rank"])
    if not passing:
        print("No passing exploratory configuration. Reduce count or inspect referee failures.",file=sys.stderr)
        return 1
    save(out/"exploratory-best.json",passing[0])
    if a.skip_final:
        print("Exploratory result only; final validation skipped.")
        return 0
    selected=passing[:a.finalists]
    if baseline["rank"] is not None and baseline not in selected:
        selected.append(baseline)
    final=[{"id":r["id"],"config":r["config"],"rows":[],"rank":None} for r in selected]
    for i,seed in enumerate(a.final_seeds):
        order=final if i%2==0 else final[::-1]
        for item in order:
            row=hold(a,item["config"],seed,a.final_secs,out/"final"/f"{item['id']}-{seed}")
            item["rows"].append(row)
            save(out/"final.json",final)
    for item in final:item["rank"]=rank(item["rows"],a.final_seeds,a.count)
    save(out/"final.json",final)
    finalists=sorted((r for r in final if r["rank"] is not None),key=lambda r:r["rank"])
    if not finalists:
        print("No configuration passed all final holds.",file=sys.stderr)
        return 1
    best=finalists[0]
    save(out/"selected.json",best)
    cfg=best["config"]
    settings={**cfg["settings"],"TIDE_WORKERS":str(cfg["workers"]),"TIDE_SENDERS":str(cfg["senders"])}
    (out/"selected.env").write_text(
        "# Local finalist, not official score or automatic production setting.\n"+
        "".join(f"export {k}={shlex.quote(v)}\n" for k,v in sorted(settings.items())))
    print("Selected local finalist:",best["id"],best["rank"],flush=True)
    return 0

if __name__=="__main__":
    sys.exit(main())
