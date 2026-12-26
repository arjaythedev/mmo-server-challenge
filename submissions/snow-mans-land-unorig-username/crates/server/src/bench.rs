//! Offline send-phase harness for `examples/sendbench.rs`: the production join (`tick::apply`), grid
//! build and per-worker send phase (`tick::send`: vis, packer, net) on a crowd the caller moves. Clients
//! ack everything sent at once, and datagrams go to one local UDP sink nobody reads, or nowhere when
//! `send` is off (`SendBatch::dry`).

use crate::net::bind_ports;
use crate::players::Players;
use crate::server::{Msg, Net, Session, St};
use crate::stats::Stats;
use crate::tick::{self, Game, SendScratch};
use std::io;
use std::net::UdpSocket;
use std::sync::atomic::Ordering::Relaxed;
use tide::rng::SplitMix64;

pub use crate::stats::SendSplit;

/// Ports the server binds; worker w owns 2w and 2w + 1.
const PORTS: u32 = 16;

pub struct Bench {
    g: Game,
    sess: Vec<Vec<Session>>,
    nets: Vec<Net>,
    scratch: Vec<SendScratch>,
    stats: Stats,
    _sink: UdpSocket,
    /// SML_SPATIAL set: each worker's Morton send order (`server::respace`), one re-sorted a tick as in the server.
    order: Option<Vec<Vec<u64>>>,
}

/// One worker's send phase of a tick; `errs` counts `sendmmsg` EAGAIN and other errors.
pub struct WorkerTick {
    pub split: SendSplit,
    pub dgrams: u64,
    pub bytes: u64,
    pub errs: u64,
}

impl Bench {
    /// `n` players joined on tick 0 through phase 2, each from a uniformly random port of the 16 as the bots
    /// connect, so the worker slot blocks fill the way the server fills them. Spawn positions are the
    /// server's; move players with `players` before the first `tick`.
    pub fn new(n: usize, workers: usize, send: bool, seed: u64) -> io::Result<Bench> {
        let sink = UdpSocket::bind("127.0.0.1:0")?;
        let to = sink.local_addr()?;
        let mut rng = SplitMix64(seed);
        let mut sess: Vec<Vec<Session>> = (0..workers).map(|_| Vec::new()).collect();
        for k in 0..n {
            let port = rng.below(PORTS) as usize;
            let mut s = Session::new(St::Open, k as u32, to, port % 2, 0, 0);
            s.inbox.push(Msg::Hello(format!("Snow{}", k % 1000).into_bytes()));
            sess[port / 2 % workers].push(s);
        }
        let (mut g, stats) = (Game::new(Players::new(workers), seed, seed, tide::map::TerrainMap::open()), Stats::default());
        tick::apply(&mut g, &mut sess.iter_mut().collect::<Vec<_>>(), 0, &stats);
        let mut nets = Vec::new();
        for _ in 0..workers {
            let mut socks = bind_ports(to.ip(), 0, 1)?;
            socks.extend(bind_ports(to.ip(), 0, 1)?);
            let mut net = Net::new(socks);
            net.batches.iter_mut().for_each(|b| b.dry = !send);
            nets.push(net);
        }
        let scratch = (0..workers).map(|_| SendScratch::default()).collect();
        let order = std::env::var_os("SML_SPATIAL").map(|_| vec![Vec::new(); workers]);
        Ok(Bench { g, sess, nets, scratch, stats, _sink: sink, order })
    }

    pub fn players(&mut self) -> &mut Players {
        &mut self.g.players
    }

    /// The grid from the current positions, then each worker's send phase in turn, after its clients ack
    /// everything sent so far.
    pub fn tick(&mut self, tick: u32) -> Vec<WorkerTick> {
        self.g.grid.build(&self.g.players, tick);
        let mut out = Vec::new();
        for w in 0..self.sess.len() {
            for s in &mut self.sess[w] {
                s.out.on_ack(s.max_sent + 1);
            }
            let split = match &mut self.order {
                None => tick::send(&mut self.nets[w], &self.g, self.sess[w].iter_mut(), w, tick, &mut self.scratch[w], &self.stats, false),
                Some(order) => {
                    let n = order.len();
                    crate::server::respace(&mut order[w], &self.sess[w], &self.g.players, w == tick as usize % n);
                    let base = self.sess[w].as_mut_ptr();
                    // SAFETY: `order[w]` is a permutation of this table's indices, so each session is borrowed once.
                    let it = order[w].iter().map(|&e| unsafe { &mut *base.add(e as u32 as usize) });
                    tick::send(&mut self.nets[w], &self.g, it, w, tick, &mut self.scratch[w], &self.stats, false)
                }
            };
            let st = &self.stats;
            let errs = st.eagain.swap(0, Relaxed) + st.other_err.swap(0, Relaxed);
            out.push(WorkerTick { split, dgrams: st.tx_pkts.swap(0, Relaxed), bytes: st.tx_bytes.swap(0, Relaxed), errs });
        }
        out
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::alloc::{GlobalAlloc, Layout, System};
    use std::cell::Cell;

    thread_local! {
        /// Heap allocations and reallocations on this thread while counting; `None` when not counting.
        static ALLOCS: Cell<Option<u64>> = const { Cell::new(None) };
        /// Bytes asked for on this thread, always counted (the fuzz tests bound them).
        static BYTES: Cell<usize> = const { Cell::new(0) };
    }

    struct Counting;

    fn count(bytes: usize) {
        let _ = ALLOCS.try_with(|c| c.set(c.get().map(|n| n + 1)));
        let _ = BYTES.try_with(|c| c.set(c.get() + bytes));
    }

    /// Bytes this thread has asked the allocator for so far.
    pub(crate) fn allocated() -> usize {
        BYTES.with(Cell::get)
    }

    // SAFETY: forwards every call to the system allocator unchanged; counting only touches a thread-local Cell.
    unsafe impl GlobalAlloc for Counting {
        unsafe fn alloc(&self, l: Layout) -> *mut u8 {
            count(l.size());
            System.alloc(l)
        }
        unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
            System.dealloc(p, l)
        }
        unsafe fn realloc(&self, p: *mut u8, l: Layout, size: usize) -> *mut u8 {
            count(size);
            System.realloc(p, l, size)
        }
    }

    #[global_allocator]
    static COUNTING: Counting = Counting;

    /// Once every buffer has grown to its working size, a send phase allocates nothing. A crowd stands still
    /// within 110 of each other; ticks 400..800 repeat every push cadence of 0..400 (MINIMAP is the longest).
    #[test]
    fn warm_send_phase_allocates_nothing() {
        let mut b = Bench::new(100, 2, true, 5).unwrap();
        let p = b.players();
        for s in (0..p.alive.len()).filter(|&s| p.alive[s]) {
            (p.x[s], p.y[s]) = (5000.0 + (s % 10) as f32 * 11.0, 5000.0 + (s / 10 % 10) as f32 * 11.0);
        }
        (0..400).for_each(|t| drop(b.tick(t)));
        let mut n = 0;
        for t in 400..800 {
            // Bench::tick, counting only inside tick::send
            b.g.grid.build(&b.g.players, t);
            for w in 0..2 {
                b.sess[w].iter_mut().for_each(|s| s.out.on_ack(s.max_sent + 1));
                ALLOCS.set(Some(0));
                tick::send(&mut b.nets[w], &b.g, b.sess[w].iter_mut(), w, t, &mut b.scratch[w], &b.stats, false);
                n += ALLOCS.take().unwrap();
            }
        }
        assert_eq!(n, 0, "allocations in 400 warm ticks of 100 clients");
    }

    /// 400 players within 135 units of each other: each sees the other 399, those within 50 every tick
    /// and the rest a quarter at a time; the sink and dry runs build the same datagrams.
    #[test]
    fn sink_and_dry_runs_match() {
        let run = |send: bool| {
            let mut b = Bench::new(400, 2, send, 7).unwrap();
            let p = b.players();
            for s in (0..p.alive.len()).filter(|&s| p.alive[s]) {
                (p.x[s], p.y[s]) = (5000.0 + (s % 20) as f32 * 5.0, 5000.0 + (s / 20 % 20) as f32 * 5.0);
            }
            (0..8).map(|t| b.tick(t).iter().map(|w| (w.split.records, w.dgrams, w.bytes, w.errs)).collect::<Vec<_>>()).collect::<Vec<_>>()
        };
        let (sink, dry) = (run(true), run(false));
        assert_eq!(sink, dry);
        let recs: u64 = sink[7].iter().map(|w| w.0).sum();
        assert!(recs > 400 * 399 / 4 && recs <= 400 * 399, "{recs}");
        assert!(sink[7].iter().all(|w| w.1 > 0 && w.2 > 0 && w.3 == 0));
    }

    /// Resume tokens are keyed from OS randomness: hashes and comparisons zero each one's 8 bytes first.
    fn tokens(b: &Bench) -> Vec<[u8; 8]> {
        (0..b.g.players.alive.len()).map(|s| b.g.tokens.of(s)).filter(|&t| t != 0).map(u64::to_le_bytes).collect()
    }

    fn zero_tokens(toks: &[[u8; 8]], m: &mut [u8]) {
        for i in 0..m.len().saturating_sub(7) {
            if toks.iter().any(|t| m[i..i + 8] == *t) {
                m[i..i + 8].fill(0);
            }
        }
    }

    /// Tail work-stealing (`server::send_phase`) with 4 workers on threads, worker 0 holding its first
    /// chunk until the others have claimed the rest of its table. Over 6 ticks every client gets the
    /// same messages a one-thread send gives it, each tick from one sender; each sender's queue on a
    /// socket comes in table order; and a client over its backlog limit in a stolen chunk is marked
    /// Refused and sent nothing, not closed (no sender but its owner's ingest may close).
    #[test]
    fn forced_steal_sends_each_client_once_in_table_order() {
        use crate::server::{send_phase, tests::SLOW, Hold, Table, CHUNK};
        let workers = 4;
        let mut bs = [0, 1].map(|_| Bench::new(300, workers, false, 13).unwrap());
        let last = bs[1].sess[0].len() - 1;
        assert!(last >= 2 * CHUNK, "worker 0 has chunks to steal");
        for b in &mut bs {
            let p = b.players();
            for s in (0..p.alive.len()).filter(|&s| p.alive[s]) {
                (p.x[s], p.y[s]) = (5000.0 + (s % 20) as f32 * 7.0, 5000.0 + (s / 20 % 20) as f32 * 7.0);
            }
            let out = &mut b.sess[0][last].out;
            while !out.over_limit() {
                out.push(&[1, 0, 0xB4].repeat(1000));
            }
            b.nets.iter_mut().flat_map(|n| &mut n.batches).for_each(|t| t.tap = Some(Vec::new()));
        }
        let [mut want, mut got] = bs;
        let sid = |m: &[u8]| u32::from_le_bytes(m[1..5].try_into().unwrap());
        for t in 0..6 {
            want.tick(t);
            let toks = tokens(&want);
            let mut by_sid = std::collections::BTreeMap::<u32, Vec<Vec<u8>>>::new();
            for (_, mut m, _) in want.nets.iter_mut().flat_map(|n| &mut n.batches).flat_map(|b| b.tap.replace(Vec::new()).unwrap()) {
                zero_tokens(&toks, &mut m);
                by_sid.entry(sid(&m)).or_default().push(m);
            }
            // Bench::tick, with the send phase on one thread per worker
            got.g.grid.build(&got.g.players, t);
            got.sess.iter_mut().flatten().for_each(|s| s.out.on_ack(s.max_sent + 1));
            let tables: Vec<Table> = (0..workers).map(|_| Table::new()).collect();
            tables.iter().zip(&mut got.sess).for_each(|(tb, s)| tb.open(s));
            let socks: Vec<Vec<Vec<UdpSocket>>> = (0..workers).map(|_| got.nets.iter().map(|n| n.socks.iter().map(|s| s.try_clone().unwrap()).collect()).collect()).collect();
            let (g, stats, tables) = (&got.g, &got.stats, &tables);
            // per sender: ((table, socket), its messages in order)
            let sent: Vec<Vec<((usize, usize), Vec<u8>)>> = std::thread::scope(|sc| {
                let hs: Vec<_> = socks
                    .into_iter()
                    .enumerate()
                    .map(|(me, socks)| {
                        sc.spawn(move || {
                            let mut nets: Vec<Net> = socks.into_iter().map(Net::new).collect();
                            nets.iter_mut().flat_map(|n| &mut n.batches).for_each(|b| (b.dry, b.tap) = (true, Some(Vec::new())));
                            SLOW.set(me == 0);
                            // SAFETY: phase 3 as in the server: the game is read-only and every table was opened above.
                            unsafe { send_phase(me, tables, &mut nets, g, t, &mut SendScratch::default(), stats, &mut Hold::default()) };
                            nets.into_iter().enumerate().flat_map(|(v, n)| n.batches.into_iter().enumerate().flat_map(move |(k, b)| b.tap.unwrap().into_iter().map(move |m| ((v, k), m.1)))).collect()
                        })
                    })
                    .collect();
                hs.into_iter().map(|h| h.join().unwrap()).collect()
            });
            assert!(tables.iter().all(|tb| tb.done.load(Relaxed) == tb.n.load(Relaxed)));
            let toks = tokens(&got);
            let mut got_sid = std::collections::BTreeMap::<u32, (usize, Vec<Vec<u8>>)>::new();
            for (me, msgs) in sent.into_iter().enumerate() {
                let mut prev = std::collections::HashMap::new();
                for ((v, q), mut m) in msgs {
                    zero_tokens(&toks, &mut m);
                    let k = sid(&m);
                    assert!(prev.insert((v, q), k).is_none_or(|p| p <= k), "tick {t}: sender {me} sent table {v} out of order");
                    if v == 0 && me == 0 {
                        assert!(got.sess[0][..CHUNK].iter().any(|s| s.sid == k), "tick {t}: slow worker 0 sent only its first chunk");
                    }
                    let e = got_sid.entry(k).or_insert((me, Vec::new()));
                    assert_eq!(e.0, me, "tick {t}: client {k} from two senders");
                    e.1.push(m);
                }
            }
            let stolen = got_sid.iter().filter(|(&k, e)| e.0 != 0 && got.sess[0].iter().any(|s| s.sid == k)).count();
            assert!(stolen > CHUNK, "tick {t}: the others sent worker 0's tail ({stolen} clients)");
            assert_eq!(got_sid.into_iter().map(|(k, e)| (k, e.1)).collect::<Vec<_>>(), by_sid.into_iter().collect::<Vec<_>>(), "tick {t}");
            let s = &got.sess[0][last];
            assert!(s.st == St::Refused && s.slot.is_some(), "tick {t}: over its backlog, left for its owner's ingest");
        }
    }

    /// A late tick's held chunks (`server::Hold`) go out from `flush_held` as the same messages, in the same
    /// per-socket order, as an unheld send gives, before the next tick's; the hold stops at its budget and
    /// before the next deadline; and a held flush drops whatever EAGAIN leaves, as `send` does.
    #[test]
    fn held_chunks_go_out_whole_before_the_next_tick() {
        use crate::server::{send_phase, Hold, Table, CHUNK};
        fn phase(b: &mut Bench, t: u32, h: &mut Hold) -> Vec<Vec<u8>> {
            b.g.grid.build(&b.g.players, t);
            b.sess.iter_mut().flatten().for_each(|s| s.out.on_ack(s.max_sent + 1));
            let tables = [Table::new()];
            tables[0].open(&mut b.sess[0]);
            // SAFETY: phase 3 on one thread: the game is read-only and the table was opened above.
            unsafe { send_phase(0, &tables, &mut b.nets, &b.g, t, &mut SendScratch::default(), &b.stats, h) };
            taps(b)
        }
        fn taps(b: &mut Bench) -> Vec<Vec<u8>> {
            let toks = tokens(b);
            let mut ms: Vec<Vec<u8>> = b.nets.iter_mut().flat_map(|n| &mut n.batches).flat_map(|t| t.tap.replace(Vec::new()).unwrap()).map(|m| m.1).collect();
            ms.iter_mut().for_each(|m| zero_tokens(&toks, m));
            ms
        }
        let flush_held = |b: &mut Bench| b.nets.iter_mut().for_each(|n| tick::flush_held(n, &b.stats));
        let all = || Hold { after: 0, budget: u64::MAX, chunk_flush: 1, held: 0 };
        let mut bs = [0, 1].map(|_| Bench::new(200, 1, true, 17).unwrap());
        assert!(bs[0].sess[0].len() > 3 * CHUNK);
        for b in &mut bs {
            let p = b.players();
            for s in (0..p.alive.len()).filter(|&s| p.alive[s]) {
                (p.x[s], p.y[s]) = (5000.0 + (s % 20) as f32 * 7.0, 5000.0 + (s / 20 % 20) as f32 * 7.0);
            }
            b.nets.iter_mut().flat_map(|n| &mut n.batches).for_each(|t| t.tap = Some(Vec::new()));
        }
        let [mut want, mut got] = bs;
        for t in 0..4 {
            let w = phase(&mut want, t, &mut Hold::default());
            let mut h = all();
            assert!(phase(&mut got, t, &mut h).is_empty() && h.held > 0, "tick {t}: held, nothing sent");
            flush_held(&mut got);
            assert_eq!(taps(&mut got), w, "tick {t}");
        }
        // sent chunks fold real flush times into chunk_flush, negligible next to these
        let mut h = Hold { chunk_flush: 1 << 40, budget: 2 << 40, ..all() };
        assert!(!phase(&mut got, 4, &mut h).is_empty() && h.held > 0 && h.held <= h.budget, "the budget stops the hold");
        flush_held(&mut got);
        assert!(!taps(&mut got).is_empty(), "the last chunks stay held, not flushed by a later one");
        let mut h = Hold { after: u64::MAX, ..all() };
        assert!(!phase(&mut got, 5, &mut h).is_empty() && h.held == 0, "no hold before the next deadline");
        flush_held(&mut got);
        assert!(taps(&mut got).is_empty());
        let eagain = got.stats.eagain.load(Relaxed);
        phase(&mut got, 6, &mut all());
        crate::net::tests::ROOM.set(Some(1));
        flush_held(&mut got);
        crate::net::tests::ROOM.set(None);
        assert!(taps(&mut got).len() > 1 && got.stats.eagain.load(Relaxed) > eagain);
        flush_held(&mut got);
        assert!(taps(&mut got).is_empty(), "what EAGAIN left was dropped");
    }

    /// SML_SPATIAL: a table sent in Morton order (`server::respace`) gives every client the same messages,
    /// tick by tick, as table order does; only the order clients are served changes.
    #[test]
    fn spatial_order_sends_each_client_the_same_bytes() {
        use crate::server::{send_phase, Hold, Table};
        let mut bs = [0, 1].map(|_| Bench::new(300, 1, false, 19).unwrap());
        for b in &mut bs {
            let p = b.players();
            for s in (0..p.alive.len()).filter(|&s| p.alive[s]) {
                // clumps scattered over the map, so Morton order is far from table order
                (p.x[s], p.y[s]) = ((s * 7919 % 40) as f32 * 230.0 + (s % 5) as f32 * 9.0, (s * 104_729 % 40) as f32 * 230.0 + (s % 3) as f32 * 9.0);
            }
            b.nets.iter_mut().flat_map(|n| &mut n.batches).for_each(|t| t.tap = Some(Vec::new()));
        }
        // kept across ticks, as the server keeps it: re-sorted on even ticks only
        let (spatial, mut order) = (Table::new(), Vec::new());
        for t in 0..6 {
            let mut sids = Vec::new();
            for (k, b) in bs.iter_mut().enumerate() {
                b.g.grid.build(&b.g.players, t);
                b.sess[0].iter_mut().for_each(|s| s.out.on_ack(s.max_sent + 1));
                if k == 1 {
                    let a = allocated();
                    // SAFETY: one thread: nothing else touches the table.
                    unsafe { spatial.respace(&b.sess[0], &b.g.players, t % 2 == 0) };
                    assert!(t == 0 || allocated() == a, "a warm re-sort allocates nothing");
                }
                let plain = [Table::new()];
                let tables = if k == 1 { std::slice::from_ref(&spatial) } else { &plain };
                tables[0].open(&mut b.sess[0]);
                // SAFETY: phase 3 on one thread: the game is read-only and the table was opened above.
                unsafe { send_phase(0, tables, &mut b.nets, &b.g, t, &mut SendScratch::default(), &b.stats, &mut Hold::default()) };
                let toks = tokens(b);
                let mut by_sid = std::collections::BTreeMap::<u32, Vec<Vec<u8>>>::new();
                let mut seq = Vec::new();
                for (_, mut m, _) in b.nets.iter_mut().flat_map(|n| &mut n.batches).flat_map(|t| t.tap.replace(Vec::new()).unwrap()) {
                    zero_tokens(&toks, &mut m);
                    let sid = u32::from_le_bytes(m[1..5].try_into().unwrap());
                    seq.push(sid);
                    by_sid.entry(sid).or_default().push(m);
                }
                order.push(seq);
                sids.push(by_sid);
            }
            assert!(!sids[0].is_empty());
            assert_eq!(sids[0], sids[1], "tick {t}");
        }
        assert!(order.chunks(2).skip(1).all(|o| o[0] != o[1]), "the spatial table was served out of table order");
    }

    /// Every message `send` queues for a fixed scene, in queue order per socket, against the GSO message
    /// count, byte count and FNV-1a hash captured from the build that copied each record three times
    /// (cda107e), then recaptured when view began leaving at 150 instead of 155 (more LEAVE and INFO
    /// for the walkers), and again when every join bundle gained a RESUME_TOKEN (the only change: with
    /// it switched off the merged build matches the old hash; the random token bytes are zeroed), and again when
    /// a tick after a gap (11 to 1200, 1201 to 1300) began restarting every view from nobody, as the
    /// stateless view's epoch (`Grid::epoch`) does (every player gets INFO again, and nobody a LEAVE), and again when
    /// buckets were ordered by Morton subcell (the same records and INFO in another order; INFO names differ in
    /// length, so reliable messages pack a few bytes differently). The scene has joins, near and phased far records, multi-segment clients, leaves
    /// and re-entries, extension pushes (a MINIMAP on tick 1300) and a hotspot tick.
    #[test]
    fn fixed_scene_bytes_unchanged() {
        let mut b = Bench::new(300, 2, false, 11).unwrap();
        b.nets.iter_mut().flat_map(|n| &mut n.batches).for_each(|t| t.tap = Some(Vec::new()));
        let mut counted = (0, 0);
        for t in (0..12).chain([1200, 1201, 1300]) {
            let p = b.players();
            for s in (0..p.alive.len()).filter(|&s| p.alive[s]) {
                // every 7th player steps 200 east on ticks 5-8 (leaves), then comes back (re-entries)
                let away = if s % 7 == 0 && (5..9).contains(&t) { 200.0 } else { 0.0 };
                (p.x[s], p.y[s]) = (5000.0 + (s % 20) as f32 * 9.5 + (s % 3) as f32 * 0.37 + away, 5000.0 + (s / 20 % 15) as f32 * 9.5 + t as f32 * 0.25);
            }
            for w in b.tick(t) {
                counted = (counted.0 + w.dgrams, counted.1 + w.bytes);
            }
        }
        let (mut msgs, mut dgrams, mut bytes, mut multi, mut h) = (0, 0, 0, 0, 0xcbf2_9ce4_8422_2325u64);
        let toks = tokens(&b);
        for (_, mut m, segs) in b.nets.iter_mut().flat_map(|n| &mut n.batches).flat_map(|t| t.tap.take().unwrap()) {
            zero_tokens(&toks, &mut m);
            (msgs, dgrams, bytes, multi) = (msgs + 1, dgrams + segs as u64, bytes + m.len(), multi + (segs > 1) as usize);
            for &x in segs.to_le_bytes().iter().chain(&(m.len() as u32).to_le_bytes()).chain(&m) {
                h = (h ^ x as u64).wrapping_mul(0x100_0000_01b3);
            }
        }
        assert!(multi > 0, "some clients need more than one segment");
        assert_eq!((msgs, bytes, h), (4500, 10_895_677, 0x7a4b_cb3e_2beb_9d50));
        assert_eq!(counted, (dgrams, bytes as u64), "tx_pkts and tx_bytes count every queued datagram and byte");
    }

    /// SML_EXTDEFER: a deferred tick sends no extension pushes and the next tick sends both ticks' due ones,
    /// so over the pair every push still goes out; the other ticks are untouched.
    #[test]
    fn deferred_ext_pushes_go_out_next_tick() {
        let run = |defer: Option<u32>| {
            let mut b = Bench::new(200, 2, false, 3).unwrap();
            (1..7)
                .map(|t| {
                    b.scratch.iter_mut().for_each(|x| (x.defer_ext, x.deferred_ext) = (defer == Some(t), defer == Some(t - 1)));
                    drop(b.tick(t));
                    b.stats.ext_bytes.swap(0, Relaxed)
                })
                .collect::<Vec<_>>()
        };
        let (base, d) = (run(None), run(Some(3)));
        assert!(base[2] > 0, "pushes due on tick 3");
        assert_eq!((d[2], d[3]), (0, base[2] + base[3]));
        assert_eq!((&d[..2], &d[4..]), (&base[..2], &base[4..]));
    }
}
