//! Dedicated sender threads (E2.4a, #74): own disjoint port subsets, drain
//! each port's bounded `TxBlock` queue FIFO with `sendmmsg` batches, recycle
//! every block, and sleep on a coalesced per-tick wake.
//!
//! Each port has exactly one owner (`port % senders`) using its own
//! `try_clone` of the socket; originals/RX clones are untouched (test/bench
//! socket-less ports recycle; production startup reports clone failure and
//! falls back to local drain). The wake bumps a generation under a mutex and
//! broadcasts a condvar, and the predicate is re-checked under the same lock so
//! notifies are never lost; one batch per port per round-robin pass keeps it
//! fair. Shutdown drains every owned port, then joins. `WouldBlock` drops this
//! batch's unsent tail (reliable frames retry after `RESEND_TICKS`); blocks are always recycled, never requeued.

use super::super::txmode;
use super::super::txqueue::{TxBlock, TxQueue};
use super::{send_batch, Out};
use crate::net::NetStats;
use std::net::UdpSocket;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

mod wake;
use wake::Wake;
use std::thread::JoinHandle;
use std::time::Instant;

/// Sender thread bounds (plan E2.4: 2-8 threads, batch 64-128).
pub(crate) const MIN_SENDERS: usize = 2;
pub(crate) const MAX_SENDERS: usize = 8;
pub(crate) const MIN_BATCH: usize = 64;
pub(crate) const MAX_BATCH: usize = 128;
pub(crate) const DEFAULT_BATCH: usize = 64;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct SenderConfig {
    senders: usize,
    batch: usize,
}

fn env_usize(name: &str) -> Option<usize> { std::env::var(name).ok().and_then(|s| s.parse().ok()) }

/// Default sender count: half the cores (2 on a 4-core host), clamped 2-8.
fn default_senders() -> usize { (std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4) / 2).clamp(MIN_SENDERS, MAX_SENDERS) }

fn resolve_for(nports: usize, cli: Option<usize>, env_senders: Option<usize>, env_batch: Option<usize>, default: usize) -> SenderConfig {
    let want = cli.filter(|n| *n > 0).or(env_senders).unwrap_or(default);
    SenderConfig { senders: want.clamp(MIN_SENDERS, MAX_SENDERS).min(nports), batch: env_batch.unwrap_or(DEFAULT_BATCH).clamp(MIN_BATCH, MAX_BATCH) }
}

impl SenderConfig {
    fn resolve(nports: usize, cli_senders: usize) -> Self {
        resolve_for(nports, Some(cli_senders), env_usize("TIDE_SENDERS"), env_usize("TIDE_TX_BATCH"), default_senders())
    }
}

/// Per-sender counters. `recycled == blocks` by construction (every dequeued
/// block is recycled on every path, including dropped/backpressured ones).
#[derive(Default)]
struct SenderCounters {
    passes: AtomicU64,
    batches: AtomicU64,
    blocks: AtomicU64,
    bytes: AtomicU64,
    recycled: AtomicU64,
    dropped: AtomicU64,
    /// Wall time spent inside successful `drain_once` calls, across all sender
    /// threads. Reported by the bench as the documented sender-busy metric.
    busy_ns: AtomicU64,
}

impl SenderCounters {
    fn record(&self, blocks: usize, bytes: usize, dropped: usize) {
        self.batches.fetch_add(1, Ordering::Relaxed);
        self.blocks.fetch_add(blocks as u64, Ordering::Relaxed);
        self.bytes.fetch_add(bytes as u64, Ordering::Relaxed);
        self.recycled.fetch_add(blocks as u64, Ordering::Relaxed);
        self.dropped.fetch_add(dropped as u64, Ordering::Relaxed);
    }
}

struct SenderPort { q: &'static TxQueue, sock: Option<UdpSocket>, gso: bool }

struct SenderPool {
    wake: Arc<Wake>,
    handles: Mutex<Vec<JoinHandle<()>>>,
    #[allow(dead_code)] // counters are asserted by tests; NetStats is the runtime log
    counters: Arc<SenderCounters>,
}

impl SenderPool {
    fn spawn(ports: Vec<SenderPort>, cfg: SenderConfig, stats: Arc<NetStats>) -> Self {
        let wake = Arc::new(Wake::default());
        let counters = Arc::new(SenderCounters::default());
        let mut groups: Vec<Vec<SenderPort>> = (0..cfg.senders).map(|_| Vec::new()).collect();
        for (i, p) in ports.into_iter().enumerate() {
            groups[i % cfg.senders].push(p);
        }
        let mut handles = Vec::with_capacity(groups.len());
        for (id, group) in groups.into_iter().enumerate() {
            let wake = Arc::clone(&wake);
            let counters = Arc::clone(&counters);
            let stats = Arc::clone(&stats);
            let batch = cfg.batch;
            handles.push(
                std::thread::Builder::new()
                    .name(format!("tx-sender-{id}"))
                    .spawn(move || run(group, wake, counters, stats, batch))
                    .expect("spawn tx sender"),
            );
        }
        SenderPool { wake, handles: Mutex::new(handles), counters }
    }

    fn wake(&self) {
        self.wake.notify();
    }

    /// Producer-side coalesced wake (enqueue hot path).
    fn notify_work(&self) {
        self.wake.notify_work();
    }


    /// Stop: wake, drain every owned port to empty, join.
    fn shutdown(&self) {
        self.wake.shutdown();
        let handles = std::mem::take(&mut *self.handles.lock().unwrap());
        for h in handles {
            h.join().expect("tx sender panicked");
        }
    }
}

impl Drop for SenderPool {
    fn drop(&mut self) {
        self.shutdown();
    }
}

/// Per-thread batch staging, reusing `tx`'s `Out`/`SendScratch`/`send_batch`
/// (no duplicated packer or kernel staging). Allocated once per sender thread.
#[derive(Default)]
struct Drain {
    blocks: Vec<TxBlock>,
    outs: Vec<Out>,
    #[cfg(target_os = "linux")]
    scratch: super::SendScratch,
}

impl Drain {
    /// Pop at most one batch from one port (FIFO), send it from `sock` (or just
    /// recycle without a socket), and recycle every block. `None` = empty.
    /// On `WouldBlock` the unsent tail is dropped (reliable frames retry from
    /// the session queue after `RESEND_TICKS`); blocks are never requeued.
    fn drain_once(&mut self, q: &TxQueue, sock: Option<&UdpSocket>, gso: bool, stats: &NetStats, batch: usize) -> Option<(usize, usize, usize)> {
        let Some(sock) = sock else {
            let n = q.discard_batch(batch);
            return (n > 0).then_some((n, 0, 0));
        };
        self.blocks.clear();
        q.try_pop_batch(&mut self.blocks, batch);
        if self.blocks.is_empty() {
            return None;
        }
        let blocks = self.blocks.len();
        self.outs.clear();
        self.outs.extend(self.blocks.iter_mut().map(|b| Out {
            addr: b.addr().expect("queued block has an address"),
            buf: std::mem::take(b.buf_mut()),
            segs: b.segs(),
        }));
        #[cfg(target_os = "linux")]
        let (dropped, bytes, _calls) = send_batch(sock, self.outs.iter().map(|o| (o.addr, &o.buf[..], o.segs)), &mut self.scratch, gso);
        #[cfg(not(target_os = "linux"))]
        let (dropped, bytes, _calls) = send_batch(sock, self.outs.iter().map(|o| (o.addr, &o.buf[..], o.segs)), gso);
        stats.bytes_out.fetch_add(bytes as u64, Ordering::Relaxed);
        if dropped > 0 {
            stats.tx_drops.fetch_add(dropped as u64, Ordering::Relaxed);
        }
        q.recycle_batch(self.blocks.drain(..).zip(self.outs.drain(..)).map(|(mut b, o)| {
            *b.buf_mut() = o.buf;
            b
        }));
        Some((blocks, bytes, dropped))
    }
}

fn run(ports: Vec<SenderPort>, wake: Arc<Wake>, counters: Arc<SenderCounters>, stats: Arc<NetStats>, batch: usize) {
    let mut drain = Drain::default();
    let mut next = 0usize;
    loop {
        let mut did_work = false;
        let seen;
        loop {
            let before = wake.generation();
            let mut worked = false;
            if !ports.is_empty() {
                for k in 0..ports.len() {
                    let p = &ports[(next + k) % ports.len()];
                    let t = Instant::now();
                    if let Some((blocks, bytes, dropped)) = drain.drain_once(p.q, p.sock.as_ref(), p.gso, &stats, batch) {
                        counters.record(blocks, bytes, dropped);
                        counters.busy_ns.fetch_add(t.elapsed().as_nanos() as u64, Ordering::Relaxed);
                        worked = true;
                    }
                }
                next = (next + 1) % ports.len();
            }
            did_work |= worked;
            let after = wake.generation();
            // Keep draining while a port still has backlog, or new work arrived.
            if !worked && after == before {
                seen = after;
                break;
            }
        }
        if did_work {
            counters.passes.fetch_add(1, Ordering::Relaxed);
        }
        // Idle transition: let producers notify again, then re-check every
        // queue before sleeping. A push that raced with the clear is either
        // seen here or sets `pending` (wait returns immediately).
        wake.clear_pending();
        if ports.iter().any(|p| !p.q.is_empty()) {
            continue;
        }
        match wake.wait(seen) {
            Some(_) => {}
            None => {
                for p in &ports {
                    loop {
                        let t = Instant::now();
                        match drain.drain_once(p.q, p.sock.as_ref(), p.gso, &stats, batch) {
                            Some((blocks, bytes, dropped)) => {
                                counters.record(blocks, bytes, dropped);
                                counters.busy_ns.fetch_add(t.elapsed().as_nanos() as u64, Ordering::Relaxed);
                            }
                            None => break,
                        }
                    }
                }
                return;
            }
        }
    }
}

static POOL: OnceLock<SenderPool> = OnceLock::new();

/// Spawn the production sender threads once (sender TX mode only): `--senders`
/// when > 0, then `TIDE_SENDERS`; `TIDE_TX_BATCH` sets the batch.
pub fn start_senders(nports: usize, cli_senders: usize, stats: Arc<NetStats>) -> bool {
    spawn_pool(nports, super::super::session::sockets(), cli_senders, stats, true)
}

/// Same as [`start_senders`] but with caller-provided port sockets (bench and
/// tests). `sockets[i]` is `try_clone`d for port i; a missing entry means that
/// port drains and recycles without a kernel send.
pub fn start_senders_on(nports: usize, sockets: &[UdpSocket], cli_senders: usize, stats: Arc<NetStats>) -> bool {
    spawn_pool(nports, sockets, cli_senders, stats, false)
}

fn spawn_pool(nports: usize, sockets: &[UdpSocket], cli_senders: usize, stats: Arc<NetStats>, strict: bool) -> bool {
    if nports == 0 || POOL.get().is_some() {
        return false;
    }
    let cfg = SenderConfig::resolve(nports, cli_senders);
    let queues: &'static [TxQueue] = txmode::queues();
    let ports: Vec<SenderPort> = queues
        .iter()
        .enumerate()
        .map(|(i, q)| SenderPort { q, sock: sockets.get(i).and_then(|s| s.try_clone().ok()), gso: super::super::sockopt::socket_gso(i) })
        .collect();
    if strict && ports.iter().any(|p| p.sock.is_none()) {
        eprintln!("udp: sender socket clone failed; using local drain");
        return false;
    }
    POOL.set(SenderPool::spawn(ports, cfg, stats)).is_ok()
}

/// Accumulated sender-thread busy wall time in nanoseconds (0 before start).
pub fn sender_busy_ns() -> u64 {
    POOL.get().map(|p| p.counters.busy_ns.load(Ordering::Relaxed)).unwrap_or(0)
}

/// Producer-edge wakeups actually signalled (0 before start / while idle).
pub fn producer_wakeups() -> u64 {
    POOL.get().map(|p| p.wake.producer_wakeups()).unwrap_or(0)
}

/// Wake, drain every port to empty and join the sender threads. Idempotent;
/// used by the bench before reading final queue/busy counters.
pub fn stop_senders() {
    if let Some(p) = POOL.get() {
        p.shutdown();
    }
}

/// Producer-side coalesced wake (sender TX mode): called after a successful
/// enqueue so senders drain concurrently with fan-out instead of only at tick
/// end. One wake per outstanding-work burst; no-op when no pool exists.
pub(crate) fn notify_work_available() {
    if let Some(p) = POOL.get() {
        p.notify_work();
    }
}

/// Tick-end handoff: wake sender threads when they exist, otherwise keep the
/// E2.3 local-drain stub (bench/tests and inline-less setups).
pub fn drain_or_wake(stats: &NetStats) {
    match POOL.get() {
        Some(p) => p.wake(),
        None => txmode::drain_local(stats),
    }
}


#[cfg(test)]
mod tests {
    use super::*;
    use crate::udp::txqueue::{TxQueueConfig, DEFAULT_BLOCK_BYTES};
    use std::time::Duration;

    fn leak_queue(cfg: TxQueueConfig) -> &'static TxQueue {
        Box::leak(Box::new(TxQueue::with_config(cfg)))
    }

    fn small() -> TxQueueConfig {
        TxQueueConfig { max_blocks: 8, max_queued_blocks: 8, block_bytes: DEFAULT_BLOCK_BYTES }
    }
    fn wait_until(mut f: impl FnMut() -> bool) {
        for _ in 0..3000 {
            if f() {
                return;
            }
            std::thread::sleep(Duration::from_millis(1));
        }
        panic!("timed out waiting");
    }

    fn push(q: &'static TxQueue, addr: std::net::SocketAddr, data: &[u8]) {
        let mut b = q.acquire().expect("pool slot");
        b.buf_mut().extend_from_slice(data);
        b.set_addr(addr);
        q.try_push(b).unwrap();
    }

    fn pool(ports: Vec<SenderPort>, senders: usize) -> SenderPool {
        SenderPool::spawn(ports, SenderConfig { senders, batch: 64 }, Arc::new(NetStats::default()))
    }

    #[test]
    fn config_defaults_and_clamps() {
        assert_eq!(resolve_for(16, None, None, None, 4), SenderConfig { senders: 4, batch: 64 });
        assert_eq!(resolve_for(16, Some(99), None, None, 4).senders, 8);
        assert_eq!(resolve_for(16, None, Some(1), Some(96), 4), SenderConfig { senders: 2, batch: 96 });
        assert_eq!(resolve_for(16, Some(3), Some(8), None, 4).senders, 3, "CLI wins over env");
        assert_eq!(resolve_for(2, Some(8), None, None, 4).senders, 2, "one owner per port");
        assert_eq!(resolve_for(0, Some(8), None, None, 4).senders, 0);
        assert_eq!(resolve_for(16, None, None, Some(1000), 4).batch, MAX_BATCH);
    }

    /// Per-port FIFO across ticks + byte-identical loopback delivery + full
    /// recycling accounting (checked_out 0, free+queued = pool, recycled =
    /// dequeued).
    #[test]
    fn per_port_fifo_bytes_identical_and_no_leak() {
        let q = leak_queue(small());
        let recv = UdpSocket::bind("127.0.0.1:0").unwrap();
        let send = UdpSocket::bind("127.0.0.1:0").unwrap();
        recv.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        let addr = recv.local_addr().unwrap();
        for m in [b"a1".as_slice(), b"b1", b"a2"] {
            push(q, addr, m);
        }
        let p = pool(vec![SenderPort { q, sock: Some(send), gso: false }], 1);
        p.wake();
        let mut got = Vec::new();
        let mut buf = [0u8; 2048];
        for _ in 0..3 {
            let (n, _) = recv.recv_from(&mut buf).unwrap();
            got.extend_from_slice(&buf[..n]);
        }
        assert_eq!(got, b"a1b1a2", "FIFO and exact bytes");
        p.shutdown();
        let s = q.stats();
        assert_eq!((s.checked_out_blocks, s.queued_depth), (0, 0));
        assert_eq!(s.free_blocks + s.queued_depth, 3, "every block back in the pool");
        assert_eq!(s.recycled_blocks, s.dequeued_blocks);
        assert_eq!(p.counters.recycled.load(Ordering::Relaxed), p.counters.blocks.load(Ordering::Relaxed));
    }

    #[test]
    fn full_backpressure_recovers_after_drain() {
        let q = leak_queue(TxQueueConfig { max_blocks: 4, max_queued_blocks: 2, block_bytes: 16 });
        let addr = "127.0.0.1:7000".parse().unwrap();
        push(q, addr, b"aa");
        push(q, addr, b"bb");
        let mut third = q.acquire().unwrap();
        third.buf_mut().extend_from_slice(b"cc");
        third.set_addr(addr);
        let mut third = q.try_push(third).unwrap_err().into_block();
        assert_eq!(q.stats().backpressure_blocks, 1);
        let p = pool(vec![SenderPort { q, sock: None, gso: false }], 1);
        p.wake();
        wait_until(|| q.stats().queued_depth == 0);
        // Retry the preserved block once the sender recycled the backlog.
        while let Err(e) = q.try_push(third) {
            third = e.into_block();
            std::thread::sleep(Duration::from_millis(1));
        }
        p.wake();
        wait_until(|| q.stats().queued_depth == 0);
        p.shutdown();
        assert_eq!(q.stats().checked_out_blocks, 0);
    }

    /// Idle senders sleep (no busy pass), a coalesced wake drains, and shutdown
    /// performs a final drain of work enqueued without a wake.
    #[test]
    fn wake_liveness_idle_and_final_drain() {
        let q = leak_queue(small());
        let addr = "127.0.0.1:7000".parse().unwrap();
        let p = pool(vec![SenderPort { q, sock: None, gso: false }], 1);
        std::thread::sleep(Duration::from_millis(30));
        assert_eq!(p.counters.passes.load(Ordering::Relaxed), 0, "idle sender must not spin");
        assert_eq!(p.wake.producer_wakeups(), 0, "idle sender must not be woken");
        (0..6).for_each(|_| push(q, addr, b"x"));
        p.wake();
        p.wake(); // coalesced: generations collapse into one drain
        wait_until(|| q.stats().dequeued_blocks >= 6);
        push(q, addr, b"tail"); // no wake: only the shutdown final drain sees it
        p.shutdown();
        assert_eq!((q.stats().queued_depth, q.stats().checked_out_blocks), (0, 0));
        assert_eq!(q.stats().dequeued_blocks, q.stats().recycled_blocks);
    }

    /// Each port is owned by exactly one sender and sends from that port's
    /// socket, so the source port is preserved.
    #[test]
    fn each_port_sends_from_its_own_socket() {
        let recv = UdpSocket::bind("127.0.0.1:0").unwrap();
        recv.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        let addr = recv.local_addr().unwrap();
        let (q0, q1) = (leak_queue(small()), leak_queue(small()));
        let s0 = UdpSocket::bind("127.0.0.1:0").unwrap();
        let s1 = UdpSocket::bind("127.0.0.1:0").unwrap();
        let mut want = [s0.local_addr().unwrap().port(), s1.local_addr().unwrap().port()];
        want.sort();
        push(q0, addr, b"p0");
        push(q1, addr, b"p1");
        let p = pool(vec![SenderPort { q: q0, sock: Some(s0), gso: false }, SenderPort { q: q1, sock: Some(s1), gso: false }], 2);
        p.wake();
        let mut got = [0u16; 2];
        for g in &mut got {
            *g = recv.recv_from(&mut [0u8; 64]).unwrap().1.port();
        }
        got.sort();
        assert_eq!(got, want);
        p.shutdown();
    }
}
