//! Million-Pound Fish challenge server.
//!
//! Build alternatives: --features compact-accounts (lazy optional account records),
//!   udp-mailbox-isolated (64-byte writer-local frontier alignment),
//!   udp-queue-soa (separate reliable metadata and payload rings),
//!   udp-lazy-reorder (allocate reorder container only after first sequence gap),
//!   udp-native-address (pre-encode immutable Linux destination socket addresses),
//!   udp-class-bitmap (exact local/shared size-class occupancy bitmaps),
//!   udp-reverse-compact (reuse the emptied packet batch allocation as a return record),
//!   udp-wake-isolated (128-byte isolation of sender ready and arm words),
//!   udp-compact-out (u16 socket index + u8 segment count in Out),
//!   udp-inline-stage (four inline publication-staging owners per endpoint).
//! Env / flags:
//!   TIDE_AOI      auto (AVX2 if supported), scalar, avx2, avx2-asm, or avx512
//!   TIDE_AOI_BATCH 0 (default), 32 or 64 contiguous candidate lanes
//!   TIDE_STATE_COUNT runs (default) or mask (accumulate exact visible count during AOI)
//!   TIDE_GRID_SORT comparison (default), radix, radix-fused, hierarchical, radix-parallel, or hierarchical-parallel
//!   TIDE_GRID_LOOKUP direct (default), binary, bitmap, or persistent (row-relative reuse)
//!   TIDE_GRID_RECORD full (default), compact, incremental, or packed (experimental)
//!   TIDE_GRID_PREFETCH 0 (default), 4, 8, 16 or 32 records ahead in indirect gather
//!   TIDE_GRID_SORT_MIN minimum live records for parallel sorting (default 4096, 1..1048576)
//!   TIDE_GRID_PARALLEL 0 (default), 1024, 4096 or 8192 minimum live rows for parallel publication
//!   TIDE_INFO_CACHE off (default) or on
//!   TIDE_MEMBERSHIP mask (default), lanes, grouped (portable word batching), word, or word-runs (experimental BMI2)
//!   TIDE_WORD_FAST off (default) or on (shortcut redundant BMI2 bit mappings)
//!   TIDE_MEM_STORAGE dense (default), indexed, adaptive, window, tagged, ranked, or ranked-adaptive
//!   TIDE_MEM_DEPARTURES reference (default) or direct (layout-specialized set difference)
//!   TIDE_VIEW_REUSE off (default) or stationary (bounded local fixed-point membership and current STATE runs)
//!   TIDE_CELL_BOUNDS off (default), on (cell bands), or subcell (tighter 5-unit bands)
//!   TIDE_MOVEMENT specialized (default), reference, table, cached, region, or certified (collision-free movement horizon)
//!   TIDE_SIM_ITER scan (default), active, adaptive, sleeping, parallel, simd, simd-parallel, persistent, or persistent-parallel
//!   TIDE_INTERACTION_MAP off (default) or on (build-time conservative static interaction masks)
//!   TIDE_FANOUT rayon (default), fine, weighted, spatial, affine, affine-balanced, or spatial-owned
//!   TIDE_FAN_SPATIAL_REBALANCE 4/8(default)/16/32 ticks (spatial-owned weighted cut checks)
//!   TIDE_FAN_TILE affine viewer tile size 16/32/64/128/256 (default 64)
//!   TIDE_FAN_AFFINE_JOBS borrowed (default) or indexed (allocation-free disjoint tile dispatch)
//!   TIDE_WORLD_INDEX hash (default), paged, or flat (exact tagged slot directories)
//!   TIDE_GRID_LIVE off (default) or on (cached sorted live-slot gathering)
//!   TIDE_SPATIAL_EVENTS off (default), event, or horizon (scalar lifecycle/motion journal, shared by grid and spatial workers)
//!   TIDE_GRID_INCREMENTAL reference (default), lazy, or reuse (incremental record mode)
//!   TIDE_GRID_DIRTY_ROWS off (default) or on (incremental reuse + persistent lookup)
//!   TIDE_WORD_RUN_LAYOUT flat (default) or rows (row-relative word-run metadata)
//!   TIDE_SHARED_AOI 0 (default) or 2..64 bit-identical viewers per shared geometry plan
//!   TIDE_GROUP_AOI 0 (default) or 2..64 viewers with the same query-window/band key
//!   TIDE_TILE_AOI 0 (default) or 2..64 viewers per occupied 25-unit cell (exact tile join)
//!   TIDE_TILE_BULK steady (default) or partial (bounded minority row enumeration)
//!   TIDE_TILE_PREP reference (default) or certified (cell-pair classes and structural epoch reuse)
//!   TIDE_TILE_BIN_LOOKUP off (default) or on (five-unit bounds for coarse mixed pairs, certified preparation only)
//!   TIDE_TILE_HORIZON off (default), stationary, or guarded (bounded temporal mixed-tile masks; takes priority over symmetry)
//!   TIDE_TILE_SYMMETRIC off (default) or on (bounded reciprocal mixed tile matrices)
//!   TIDE_TILE_STATE_ORDER reference (default) or common-first (precomputed full-tile STATE prefix)
//!   TIDE_RX_BATCH 0 for recv_from, otherwise batched on Linux
//!   TIDE_RX_WIDTH 1..64 (default 16), Linux recvmmsg slots
//!   TIDE_RX_ADAPTIVE off (default) or on (per-socket adaptive submitted batch width)
//!   TIDE_RX_GRO off (default) or on (Linux UDP_GRO, requires batched receive)
//!   TIDE_UDP_IO 1..port count (default port count), grouped receivers
//!   TIDE_RX_LAZY_LIMITS off (default) or on
//!   TIDE_TX_EARLY_UNLOCK off (default) or on
//!   TIDE_UDP_SPLIT_RELIABLE off (default) or on
//!   TIDE_TX_SHARDED_POOL off (default) or on (async senders only)
//!   TIDE_TX_QUEUE 0 (unbounded, default) or positive batches per sender
//!   TIDE_TX_SIZE_CLASSES off (default) or on (capacity-aware local recycling)
//!   TIDE_TX_RING 0 (default) or power-of-two 2..1024 slots per producer/sender
//!   TIDE_TX_RING_CACHE off (default) or on (endpoint-local cursors, refresh at capacity boundaries)
//!   TIDE_TX_RING_WAKE_GATE off (default) or on (arm/recheck before sleeping, conditional unpark)
//!   TIDE_TX_RING_COMPLETION_BURST off (default) or on (one completion store per <=4 batches)
//!   TIDE_TX_RING_READ_BURST off (default) or on (move <=4 forward owners before one read release)
//!   TIDE_TX_RING_SPARSE off (default) or on (ready bitmap for <=64 producer lanes)
//!   TIDE_TX_RING_COALESCE off (default) or on (one wake notification per nonempty ready epoch)
//!   TIDE_TX_RING_FUSED_WAKE off (default) or on (sparse+gated, <=63 lanes, fused arm and ready bits)
//!   TIDE_TX_RING_GROUP_SEND off (default) or on (Linux, both consumer bursts, adjacent same-socket contiguous groups)
//!   TIDE_TX_RING_QUANTUM 4 (default), 8, 16, or adaptive (16/8/4 by ready-lane count)
//!   TIDE_TX_RING_PUBLISH 1 (default) or 2..4 (stage and publish bounded batch prefixes)
//!   TIDE_TX_RING_RETRY_NOTIFY 1..1024 (default 1), notify every N full-ring retries
//!   TIDE_TX_RING_DRAIN_ONCE off (default) or on (fixed published targets after joined fan-out)
//!   TIDE_TX_TICK_BARRIER end (default) or pre-fanout (bounded previous-tick ring overlap)
//!   TIDE_TX_TAIL_OVERLAP off (default) or on (Linux inline tails, requires TIDE_PORT_PIPELINE)
//!   TIDE_TX_PREDICTIVE off (default) or on (advance eligible tail handoff during dense fanout)
//!   TIDE_SURVEY_CONVERGENCE off (default) or on (share dense scans and fuse visibility radii)
//!   TIDE_FAN_PREFETCH off (default) or on (x86-64, claimed viewer ranges)
//!   TIDE_WORKER_DIAGNOSTICS off (default) or on (Linux per-pass CPU and host softnet counters)
//!   TIDE_TX_DRAIN_WAIT reference (default) or round (retire completed lanes, coalesce notifications)
//!   TIDE_TX_DIRTY_FLUSH off (default) or on (exact nonempty socket mask up to 64 ports)
//!   TIDE_TX_RECYCLE_TRY off (default) or on (discard processed cache allocations on pool contention)
//!   TIDE_TX_RECYCLE_STAGE off (default) or on (extract recycle ownership before sharded pool lock)
//!   TIDE_TX_SHARED_CLASSES off (default) or on (classified shared cache with sharded + size classes)
//!   TIDE_TX_RECYCLE_AFFINE off (default) or on (per producer/sender lane recycle pools with sharded SPSC)
//!   TIDE_TX_RECYCLE_REVERSE 0 (default) or power-of-two 2..32 reverse return slots per lane; requires sharded SPSC
//!   TIDE_TX_REVERSE_SYNC tracked (default), untracked (no completion store), or burst (one read release per <=4 returns)
//!   TIDE_TX_CLASS_REFILL 1..32 (default 8), max direct classified buffers per refill
//!   TIDE_TX_BATCH_CACHE 0 (default) or 1..16 empty batches per producer refill
//!   TIDE_TX_LAZY_QUEUE off (default) or on (defer async replacement until next packet)
//!   TIDE_TX_DIRECT_PACK off (default) or on (direct initialized frame writes)
//!   TIDE_TX_PLANNED_PACK off (default) or on (preplanned quiet-reliable snapshots)
//!   TIDE_TX_SHARED_STATE off (default), copy, or scatter (worker-local shared framed STATE bodies)
//!   TIDE_REL_ACK_FAST off (default) or on (split-reliable frontier fast paths)
//!   TIDE_REL_ACK_OWNER off (default) or on (single-writer release store, skip empty TX ACK read)
//!   TIDE_REL_ACK_CLEAR off (default) or on (whole covered contiguous reliable queue)
//!   TIDE_REL_SCAN scalar (default), auto (AVX2 if SoA and supported), or avx2 (requires both)
//!   TIDE_TX_SELECTION_PLAN off (default) or on (preplan multi-packet STATE from direct survey masks)
//!   TIDE_TX_SINGLE_PACK off (default) or on (exact quiet single-datagram layout)
//!   TIDE_TX_SCATTER off (default) or on (Linux inline dense snapshots)
//!   TIDE_TX_QUEUED_SCATTER off (default) or on (Linux async shared tick snapshots)
//!   TIDE_TX_SNAPSHOT_MOVE off (default) or on (transfer grid wire allocation)
//!   TIDE_WIRE_REUSE off (default) or on (exact delta patch/immutable snapshot reuse on serial structural refresh)
//!   TIDE_TX_SHARED_REUSE off (default), repeat, or persistent (exact shared STATE plan/payload reuse)
//!   TIDE_TX_IOV_REUSE off (default) or on (sender-local fragment descriptor scratch)
//!   TIDE_TX_DESC stack (default), rearm (persistent header bank), or template (also reuse constant GSO control bytes)
//!   TIDE_TX_SHARED_GSO off (default) or on (one read-only UDP_SEGMENT control per sendmmsg)
//!   TIDE_TX_BATCH_CLASSIFY off (default) or on (single pass scatter batch classification)
//!   TIDE_TX_CONTIG_SEND off (default) or on (specialized contiguous-only sendmmsg)
//!   TIDE_TX_SCATTER_COMPACT off (default) or on (deferred segment headers, narrow checked ranges)
//!   TIDE_TX_SCATTER_POOL off (default) or on (reuse compact boxes with sharded TX pools)
//!   TIDE_NET_STATS_BATCH off (default) or on (owner-local traffic diagnostics)
//!   TIDE_TX_RESEND_HINT off (default) or on (skip quiet reliable prefixes)
//!   TIDE_TX_QUIET off (default), empty, or deadline (split-reliable owner-local queue certificate)
//!   TIDE_PENDING_EXPIRY scan (default) or indexed (application handshake opening-time index)
//!   TIDE_FISH_RECYCLE off (default) or on (reuse fishery reply storage)
//!   TIDE_FISH_EVENT_MOVE off (default) or on (swap eligible fish reply into an empty view event stream)
//!   TIDE_FISH_SESSIONS hash (default) or paged (direct account session directory)
//!   TIDE_FISH_DEADLINES tree (default), bucket, or wheel (exact tick/round order)
//!   TIDE_FISH_MEMBERS vec (default) or inline (solo member storage)
//!   TIDE_FISH_DEPARTED tokens (default) or slots (stable account identities)
//!   TIDE_FISH_CREW_SCRATCH vec (default) or stack (bounded participant snapshots)
//!   TIDE_FISH_INVITES hash (default) or inline (reservation and reverse-owner storage)
//!   TIDE_ACCOUNT_KEYS text (default) or raw (exact canonical 128-bit tokens)
//!   TIDE_PROGRESS_ROWS dense (default) or sparse (bitmap-ranked atlas and quest rows)
//!   TIDE_RANK_BOARD sort (default) or top (borrowed exact top ten)
//!   TIDE_FISH_TABLES off (default) or on (exact catalog-derived lookup tables)
//!   TIDE_REL_BODY vec (default), inline, or slab (inline plus shared chunks)
//!   TIDE_REL_EVENT_MOVE off (default), single, or shared (transfer fully framed event buffers)
//!   TIDE_RX_FLAT_REORDER off (default) or on (bounded descending flat buffer)
//!   TIDE_RX_INDEX hash (default), direct, tagged, or tagged4 (exact IPv4 cookie/address cache)
//!   TIDE_RX_DESC_REUSE off (default) or on (rearm Linux batched receive descriptors)
//!   TIDE_RX_BUFFER_LAYOUT full (default), split-1536, or split-2048 (dense prefixes, full capacity)
//!   TIDE_RX_IDLE_INDEX off (default) or on (lazy exact timeout deadlines)
//!   TIDE_RX_BATCH_CLOCK off (default) or on (timestamp one receive batch)
//!   TIDE_RX_READY_ONLY off (default) or on (grouped socket readiness)
//!   TIDE_RX_FAST_FRAME off (default) or on (exact single-frame core decoding)
//!   TIDE_RX_FAST_DATA off (default) or on (validate and decode one reliable header once)
//!   TIDE_RX_INBOX_SWAP off (default) or on (transfer event vectors into empty tick inboxes)
//!   TIDE_RX_INBOX_BATCHES 0 (default flat), or 2..64 owned batches per IO inbox
//!   TIDE_RX_REORDER_HINT off (default) or on (exact minimum pending reliable key)
//!   TIDE_UDP_RCVBUF / TIDE_UDP_SNDBUF requested bytes (64 KiB..128 MiB, default 32 MiB)
//!   TIDE_UDP_BUSY_POLL Linux SO_BUSY_POLL microseconds (0..100, default 0)
//!   TIDE_RX_BUDGET grouped receiver datagrams per port/pass (64..8192, default 256)
//!   TIDE_RX_POLL_MS idle poll timeout (1..20 ms, default 20)
//!   TIDE_PIN_{FAN,IO,SEND,SIM,FISH} optional Linux CPU lists (default unpinned)
//!   TIDE_PIN_LAYOUT off (default), physical (primary-first SMT) or split (reserve whole service cores)
//!   TIDE_PIN_SERVICE_CORES number of physical core groups reserved in split mode (default 1)
//!   TIDE_WORKERS / TIDE_SENDERS defaults for --workers / --senders
//!   HOTSPOT_SEED  u64 seed for the core hotspot path (required by the rules; default 1; FRENZY_SEED also accepted)
//!   --bind ADDR   default 0.0.0.0
//!   --port N      first port, default 7000 (listens on N..N+16)
//!   --ports K     how many ports, default 16
//!   --io N        IO threads, default = 2 x cores (more threads sending in
//!                 parallel shortens the time to reach the last client)
//!   --workers N   fan-out threads, default = cores
//!   --transport T udp (default, as in official runs; see tide::udp) or tcp; UDP uses one IO thread per port
//!   --senders N   UDP only: N threads do the sendmmsg calls (0 = fan-out workers send inline)
//!   --terrain P   core terrain map (docs/CORE.md -> Terrain), default terrain.txt;
//!                 `none` = the open map. Pass the same file to tide-bot --terrain.

#![recursion_limit = "256"]

#[cfg(feature = "devtools")]
mod dev;
mod fish;
mod balance;
mod market_tides;
mod progression;
mod combat;
mod quest;
mod species;
mod conditions;
mod roamers;
mod field;
mod spirit;
mod records;
mod progress_store;
mod cold_account;
mod career;
mod prestige;
mod mastery_collections;
mod voyages;
mod village;
mod association;
mod tavern;
mod specialist;
mod legendary;
mod festival;
mod starter_economy;
mod party;
mod guild;
mod chat;
mod duel;
mod tournament;
mod ranking;
mod crew;
mod crew_contract;
mod trade;
mod social_safety;
mod equipment;
mod tackle;
mod supplies;
mod skiff;
mod skills;
mod bosses;
mod harbor;
mod interaction_map;
mod game;
mod net;
mod udp;
mod spsc;
mod view;
mod affinity;
mod kernels;
mod kernel_probe;
mod movement;
mod training;
#[cfg(target_os = "linux")]
mod rx_batch;

use std::sync::Arc;

fn arg(name: &str) -> Option<String> {
    let args: Vec<String> = std::env::args().collect();
    args.iter()
        .position(|a| a == name)
        .and_then(|i| args.get(i + 1).cloned())
}

fn main() {
    if std::env::args().any(|a|a=="--research-kernel-probe") {
        let width=arg("--probe-width").map(|v|v.parse().expect("probe width")).unwrap_or(64);
        let rounds=arg("--probe-rounds").map(|v|v.parse().expect("probe rounds")).unwrap_or(7);
        let passes=arg("--probe-passes").map(|v|v.parse().expect("probe passes")).unwrap_or(32);
        kernel_probe::run(width,rounds,passes);
        return;
    }
    let cores = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4);
    // HOTSPOT_SEED (FRENZY_SEED is the old name)
    let seed: u64 = std::env::var("HOTSPOT_SEED")
        .or_else(|_| std::env::var("FRENZY_SEED"))
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(1);
    let bind = arg("--bind").unwrap_or_else(|| "0.0.0.0".into());
    // A developer binary can never accidentally serve public clients or
    // masquerade as the normal release entrypoint.
    let requested_dev=std::env::args().any(|a|a=="--dev");
    #[cfg(feature="devtools")]
    {
        if !requested_dev||bind!="127.0.0.1"{
            eprintln!("The devtools binary requires --dev --bind 127.0.0.1. Use run.sh for competition runs.");
            std::process::exit(2);
        }
        dev::enable();
        eprintln!("LOCAL DEVELOPMENT MODE: test accounts and debug jumps enabled; do not benchmark this binary.");
    }
    #[cfg(not(feature="devtools"))]
    if requested_dev{
        eprintln!("Developer commands are not compiled into this binary. Use bash dev.sh.");
        std::process::exit(2);
    }
    let port: u16 = arg("--port").and_then(|s| s.parse().ok()).unwrap_or(7000);
    let nports: u16 = arg("--ports").and_then(|s| s.parse().ok()).unwrap_or(16);
    let io: usize = arg("--io")
        .and_then(|s| s.parse().ok())
        .unwrap_or(cores * 2);
    let workers: usize = arg("--workers")
        .or_else(|| std::env::var("TIDE_WORKERS").ok())
        .map(|s| s.parse().expect("workers must be a positive integer"))
        .unwrap_or(cores);
    assert!(workers > 0, "workers must be positive");
    let udp = arg("--transport").as_deref() != Some("tcp");
    let senders: usize = arg("--senders")
        .or_else(|| std::env::var("TIDE_SENDERS").ok())
        .map(|s| s.parse().expect("senders must be a nonnegative integer"))
        .unwrap_or(0);

    if std::env::var("TIDE_FANOUT").as_deref()==Ok("port-phase") {
        assert!(udp&&senders==0,"TIDE_FANOUT=port-phase requires UDP and TIDE_SENDERS=0 (or --senders 0)");
    }
    raise_fd_limit();
    crate::training::init();
    let io_threads=if udp{udp::io_groups(nports as usize)}else{io};
    affinity::init(workers,io_threads,if udp{senders}else{0});
    rayon::ThreadPoolBuilder::new()
        .num_threads(workers)
        .thread_name(|i| format!("fan-{i}"))
        .start_handler(|i| affinity::pin(affinity::Role::Fan,i))
        .build_global()
        .expect("rayon pool");

    let stats = Arc::new(net::NetStats::default());
    let ios = if udp {
        udp::start(&bind, port..port + nports, senders, stats.clone()).expect("failed to bind")
    } else {
        net::start(&bind, port..port + nports, io, stats.clone()).expect("failed to listen")
    };
    eprintln!(
        "Million-Pound Fish on {bind}:{port}-{} ({}) | io threads {} | fan-out threads {workers} | frenzy seed {seed}",
        port + nports - 1,
        if udp { "udp" } else { "tcp" },
        ios.len()
    );
    let terrain = arg("--terrain").unwrap_or_else(|| "terrain.txt".into());
    let map = if terrain == "none" {
        tide::map::TerrainMap::open()
    } else {
        match tide::map::TerrainMap::load(&terrain) {
            Ok(m) => m,
            Err(e) => {
                eprintln!("terrain map: {e}");
                std::process::exit(1);
            }
        }
    };
    match map.validate() {
        Ok(s) => eprintln!(
            "terrain: {terrain} ({} layers, {:.2}% blocked, valid)",
            s.layers,
            100.0 * s.blocked_share()
        ),
        Err(e) => {
            eprintln!(
                "terrain map {terrain} breaks the core map rules: {}",
                e.join("; ")
            );
            std::process::exit(1);
        }
    }
    let world = game::World::new(seed, map);

    // Pin only after spawning the other workers.
    affinity::pin(affinity::Role::Sim,0);
    game::run(world, ios, stats);
}

/// Raise the soft fd limit to the hard limit (the setup script raises the hard limit to 1M).
fn raise_fd_limit() {
    #[cfg(unix)]
    unsafe {
        let mut r = libc_rlimit { cur: 0, max: 0 };
        if getrlimit(RLIMIT_NOFILE, &mut r) == 0 {
            let want = if cfg!(target_os = "macos") {
                r.max.min(24576)
            } else {
                r.max
            };
            if r.cur < want {
                r.cur = want;
                setrlimit(RLIMIT_NOFILE, &r);
            }
            getrlimit(RLIMIT_NOFILE, &mut r);
            eprintln!("fd limit: {}", r.cur);
        }
    }
}

#[repr(C)]
struct libc_rlimit {
    cur: u64,
    max: u64,
}
#[cfg(target_os = "linux")]
const RLIMIT_NOFILE: i32 = 7;
#[cfg(target_os = "macos")]
const RLIMIT_NOFILE: i32 = 8;
extern "C" {
    fn getrlimit(resource: i32, rlim: *mut libc_rlimit) -> i32;
    fn setrlimit(resource: i32, rlim: *const libc_rlimit) -> i32;
}
