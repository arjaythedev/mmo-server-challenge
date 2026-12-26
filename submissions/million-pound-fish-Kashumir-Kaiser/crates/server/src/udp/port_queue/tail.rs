//! A late inline producer can hand its last, self-contained batch to a
//! sleeping port writer. One batch per writer per tick, no new threads.
//! Never mixed with the whole-port pipeline or the async sender rings.
use super::*;

const MAX_BYTES: usize = 256 << 10;
const MAX_US: u64 = 1500;
const TICK_US: u64 = 50_000;
const MAX_LEAD_US: u64 = 2 * MAX_US;

// Ramp up only in the last 3 ms of forecast headroom. The lead cannot
// exceed two measured service budgets, even with a large start delay.
fn lead_us(finish: u64, budget: u64) -> u64 {
    finish.saturating_sub(TICK_US - MAX_LEAD_US).min(2 * budget.min(MAX_US))
}

#[derive(Clone, Copy)]
pub(crate) struct Window {
    after: Instant,
    end: Instant,
    bytes: usize,
}

impl Window {
    pub(crate) fn due(self, now: Instant) -> bool { now >= self.after }
    pub(in crate::udp) fn predictive(self) -> bool { self.after < self.end }
}

// Owned wire bytes only. A multi-message flight is eligible only at its
// final ready descriptor. No continuation or auxiliary send can depend on
// it later in this tick. The original receipt still owns the session.
fn eligible(q: &[Out], port: usize, limit: usize) -> bool {
    if q.is_empty() || q.len() > BATCH { return false; }
    let mut left = limit;
    for o in q {
        if o.socket_index() != port || o.buf.is_scatter() { return false; }
        let Some(n) = left.checked_sub(o.batch_bytes()) else { return false };
        left = n;
        let Some(receipt) = &o.receipt else { return false };
        if let Some((f, i)) = receipt.flight() {
            if f.aux != 0 || i + o.segment_count() != f.total
                || f.accepted.load(Ordering::Acquire) != i { return false; }
        }
    }
    true
}

#[derive(Default, Clone, Copy)]
struct Outcome {
    lead_us: u64,
    descriptors: usize,
    bytes: usize,
    drops: usize,
    service_us: u64,
    meter: InlineMeter,
}

struct Slot {
    q: Vec<Out>,
    recycled: Vec<Vec<u8>>,
    offered: Instant,
    result: Outcome,
}

impl Default for Slot {
    fn default() -> Self {
        Self { q: Vec::with_capacity(BATCH), recycled: Vec::with_capacity(BATCH),
               offered: Instant::now(), result: Outcome::default() }
    }
}

#[derive(Default)]
#[repr(align(64))]
pub(super) struct Tail {
    used: AtomicBool,
    ready: AtomicBool,
    slot: Mutex<Slot>,
}

impl Tail {
    // The broadcast join precedes the simulation's retirement check.
    // used remains set even if the writer immediately finishes the batch.
    fn offer(&self, tx: &mut Tx, port: usize, window: Window) -> bool {
        if self.used.load(Ordering::Relaxed)
            || tx.pending.get(port).is_some_and(|p| !p.trains.is_empty())
            || !tx.queues.get(port).is_some_and(|q| eligible(q, port, window.bytes))
            || self.used.swap(true, Ordering::AcqRel) {
            return false;
        }
        let mut slot = self.slot.lock().unwrap();
        debug_assert!(slot.q.is_empty());
        std::mem::swap(&mut slot.q, &mut tx.queues[port]);
        if let Some(n) = tx.queued_bytes.get_mut(port) { *n = 0; }
        tx.dirty.clear(port);
        for buf in slot.recycled.drain(..) { tx.recycle(buf); }
        slot.offered = Instant::now();
        slot.result.lead_us = window.end.saturating_duration_since(slot.offered).as_micros() as u64;
        self.ready.store(true, Ordering::Release);
        true
    }

    // Either the port writer or the simulation at the next fence sends
    // the batch. The second check also handles a stale wake after assist.
    pub(super) fn send(&self, sockets: &[UdpSocket], stats: &NetStats) -> bool {
        if !self.ready.load(Ordering::Acquire) { return false; }
        let mut slot = self.slot.lock().unwrap();
        if !self.ready.load(Ordering::Acquire) { return false; }
        let Slot { q, recycled, offered, result } = &mut *slot;
        let port = q[0].socket_index();
        // An assisting thread may have inline work of its own. Count only
        // this submission and leave that producer's counters untouched.
        let previous = take_inline_meter();
        let prior_extra = WIDENED.with(|v| v.replace(0));
        let (drops, bytes) = send_batch(&sockets[port], q);
        let meter = INLINE_METER.with(|m| m.replace(previous));
        account(port, q, (drops, bytes), WIDENED.with(|v| v.replace(prior_extra)));
        stats.bytes_out.fetch_add(bytes as u64, Ordering::Relaxed);
        stats.tx_drops.fetch_add(drops as u64, Ordering::Relaxed);
        let descriptors = q.len();
        let mut spare = MAX_BYTES;
        for o in q.drain(..) {
            if let Some(buf) = o.buf.recycle() {
                if buf.capacity() <= spare {
                    spare -= buf.capacity();
                    recycled.push(buf);
                }
            }
        }
        *result = Outcome { descriptors, bytes, drops, meter, lead_us:result.lead_us,
            service_us: offered.elapsed().as_micros() as u64 };
        self.ready.store(false, Ordering::Release);
        true
    }

    // Only the simulation retires, between joined publications.
    fn retire(&self, sockets: &[UdpSocket], stats: &NetStats) -> Option<(Outcome, bool)> {
        if !self.used.load(Ordering::Acquire) { return None; }
        let helped = self.send(sockets, stats);
        let mut slot = self.slot.lock().unwrap();
        let outcome = std::mem::take(&mut slot.result);
        debug_assert!(slot.q.is_empty() && outcome.descriptors != 0);
        self.used.store(false, Ordering::Release);
        Some((outcome, helped))
    }
}

pub(in crate::udp) fn offer(window: Window, tx: &mut Tx, port: usize) {
    let Some(pool) = POOL.get() else { return };
    if pool.active.load(Ordering::Acquire) { return; }
    let lane = port % pool.lanes.len();
    if pool.dispatch.tails[lane].offer(tx, port, window) {
        let _ = pool.lanes[lane].wake.try_send(());
    }
}

pub(crate) fn outstanding() -> bool {
    POOL.get().is_some_and(|p| p.dispatch.tails.iter().any(|t| t.used.load(Ordering::Acquire)))
}

#[derive(Default)]
struct Report {
    armed: u64,
    early: u64,
    max_lead: u64,
    batches: u64,
    descriptors: usize,
    bytes: usize,
    drops: usize,
    helped: u64,
    max_age: u64,
    fence_us: u64,
    max_fence: u64,
    sends: InlineMeter,
}

#[derive(Default)]
pub(crate) struct Overlap {
    enabled: bool,
    predictive: bool,
    prep_us: u64,
    budget_us: u64,
    cost_us: u64,
    cooldown: u8,
    report: Report,
}

impl Overlap {
    pub(crate) fn new() -> Self {
        let enabled = available() && std::env::var("TIDE_TX_TAIL_OVERLAP").as_deref() == Ok("on");
        let predictive = enabled && std::env::var("TIDE_TX_PREDICTIVE").as_deref() == Ok("on");
        eprintln!("udp_tail_overlap={enabled} predictive={predictive} max_batches=2 max_bytes_per_batch={MAX_BYTES}");
        Self { enabled, predictive, cost_us: 256, ..Self::default() }
    }

    // Estimate available time from the work actually preceding the fence.
    // This is an admission estimate, never a timeout for a submitted send.
    pub(crate) fn window(&mut self, deadline: Instant, prep: u64, finish: u64) -> Option<Window> {
        if !self.enabled { return None; }
        self.prep_us = (self.prep_us * 7 + prep.min(10_000)) / 8;
        self.budget_us = (self.prep_us * 4 / 5).min(MAX_US);
        if self.cooldown > 0 {
            self.cooldown -= 1;
            return None;
        }
        if self.budget_us < 50 { return None; }
        let bytes = MAX_BYTES * self.budget_us as usize / self.cost_us.max(self.budget_us) as usize;
        let lead=if self.predictive { lead_us(finish,self.budget_us) } else { 0 };
        self.report.armed+=u64::from(lead!=0);
        let end=deadline+Duration::from_micros(TICK_US);
        Some(Window { after:end-Duration::from_micros(lead), end, bytes })
    }

    pub(crate) fn retire(&mut self) -> bool {
        if !self.enabled || !outstanding() { return false; }
        let pool = POOL.get().unwrap();
        let begin = Instant::now();
        let r = &mut self.report;
        let mut age = 0;
        let mut lost = false;
        for t in &pool.dispatch.tails {
            if let Some((o, helped)) = t.retire(sockets(), &pool.dispatch.stats) {
                age = age.max(o.service_us);
                lost |= o.drops != 0;
                r.batches += 1;
                r.early += u64::from(o.lead_us!=0);
                r.max_lead = r.max_lead.max(o.lead_us);
                r.descriptors += o.descriptors;
                r.bytes += o.bytes;
                r.drops += o.drops;
                r.helped += u64::from(helped);
                r.sends.merge(o.meter);
            }
        }
        let wait = begin.elapsed().as_micros() as u64;
        r.max_age = r.max_age.max(age);
        r.max_fence = r.max_fence.max(wait);
        r.fence_us += wait;
        self.cost_us = ((7 * self.cost_us + age.min(10_000)) / 8).max(50);
        if lost || wait > 100 || age > self.budget_us { self.cooldown = 4; }
        true
    }

    pub(crate) fn report(&mut self, tick: u32) {
        if !self.enabled { return; }
        let r = std::mem::take(&mut self.report);
        eprintln!(concat!("udp_tail_window tick={} batches={} descriptors={} bytes={} drops={} assists={}",
            " max_age_us={} fence_us_sum={} max_fence_us={} budget_us={} sendmmsg_calls={} syscall_us={}",
            " predicted_ticks={} early_batches={} max_lead_us={}"),
            tick, r.batches, r.descriptors, r.bytes, r.drops, r.helped, r.max_age, r.fence_us,
            r.max_fence, self.budget_us, r.sends.calls, r.sends.ns / 1000,
            r.armed, r.early, r.max_lead);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::udp::delivery_tests::session;

    fn due_window() -> Window {
        let now = Instant::now();
        Window { after:now, end:now, bytes:MAX_BYTES }
    }

    fn row(tick: u32, addr: SendAddress, s: &Arc<Session>) -> Out {
        let mut pk = Packer::new(Vec::new(), (s.id, 1, tick, 1));
        pk.unrel(&[1, 0, tide::proto::S_TICK_END]);
        let (bytes, n) = pk.finish();
        Out::new(0, addr, PacketBuf::Own(bytes), n).tracked(Receipt::Single(s.clone(), tick))
    }

    #[test]
    fn only_ready_final_owned_packets_fit() {
        let s = session();
        let addr = s.send_address();
        let mut q = vec![row(1, addr, &s)];
        let size = q[0].batch_bytes();
        assert!(eligible(&q, 0, size));
        assert!(!eligible(&q, 1, size));
        assert!(!eligible(&q, 0, size-1));
        assert!(!eligible(&[], 0, size));
        q[0].receipt = None;
        assert!(!eligible(&q, 0, size));
        let r = flight(&s, 5, 0, 2, SequenceIndex::default());
        q[0].receipt = Some(r.offset(0));
        assert!(!eligible(&q, 0, size));
        q[0].receipt = Some(r.offset(1));
        assert!(!eligible(&q, 0, size));
        r.accept(0, 1);
        assert!(eligible(&q, 0, size));
        r.accept(1, 1);
        assert!(!eligible(&q, 0, size));
        let r = flight(&s, 6, 1, 2, SequenceIndex::default());
        r.accept(0, 1);
        q[0].receipt = Some(r.offset(1));
        assert!(!eligible(&q, 0, size));
        r.accept(1, 1);
        let rows = Arc::new(vec![[0; 13]; 300]);
        let runs = [0..300];
        let mut tail = [0; 21];
        tail[0] = 19;
        tail[2] = tide::proto::S_TICK_END;
        let layout = scatter::Layout::new_optimized(300, &runs, &tail).unwrap();
        let plan = scatter::Plan::from_layout((s.id, 1, 7, 1), layout);
        let owned = scatter::OwnedPlan::new(plan, &rows, &runs, &tail);
        q[0] = Out::new(0, addr, PacketBuf::Scatter(Box::new(owned)), layout.segs)
            .tracked(Receipt::Single(s.clone(), 7));
        assert!(!eligible(&q, 0, MAX_BYTES));
    }

    #[test]
    fn parked_writer_and_racing_fence_emit_each_tick_once_in_order() {
        let sockets = [UdpSocket::bind("127.0.0.1:0").unwrap()];
        let rx = UdpSocket::bind("127.0.0.1:0").unwrap();
        rx.set_read_timeout(Some(Duration::from_secs(1))).unwrap();
        let addr = test_send_address(rx.local_addr().unwrap());
        let s = session();
        let lane = Tail::default();
        let stats = NetStats::default();
        let mut tx = Tx::default();
        tx.queues.push(Vec::new());
        tx.queued_bytes.push(0);
        let mut bytes = 0;
        for tick in [u32::MAX-1, u32::MAX, 0, 1, 2, 3, 4, 5, 6, 7] {
            tx.queues[0].push(row(tick, addr, &s));
            tx.queued_bytes[0] = tx.queues[0][0].batch_bytes();
            tx.dirty.mark(0);
            let ptr = tx.queues[0][0].buf.bytes().as_ptr();
            assert!(lane.offer(&mut tx, 0, due_window()));
            assert_eq!(lane.slot.lock().unwrap().q[0].buf.bytes().as_ptr(), ptr);
            assert_eq!((tx.queues[0].len(), tx.queued_bytes[0], tx.dirty.0), (0, 0, 0));
            let (result, helped) = std::thread::scope(|scope| {
                if tick % 3 == 0 {
                    scope.spawn(|| lane.send(&sockets, &stats));
                } else if tick % 3 == 1 {
                    assert!(lane.send(&sockets, &stats));
                }
                tx.queues[0].push(row(99, addr, &s));
                assert!(!lane.offer(&mut tx, 0, due_window()));
                assert_eq!(tx.queues[0].len(), 1);
                tx.queues[0].clear();
                lane.retire(&sockets, &stats).unwrap()
            });
            if tick % 3 == 2 { assert!(helped); }
            if tick % 3 == 1 { assert!(!helped); }
            assert_eq!((result.descriptors, result.drops), (1, 0));
            bytes += result.bytes;
            assert_eq!(s.snapshot.load(Ordering::Acquire), tick);
            assert!(!lane.send(&sockets, &stats));
            assert!(lane.retire(&sockets, &stats).is_none());
        }
        let mut buf = [0; DGRAM_MAX];
        for tick in [u32::MAX-1, u32::MAX, 0, 1, 2, 3, 4, 5, 6, 7] {
            let n = rx.recv(&mut buf).unwrap();
            let data = parse_data(&buf[..n]).unwrap();
            assert_eq!(data.tick, tick);
            assert_eq!(data.unrel, [1, 0, tide::proto::S_TICK_END]);
        }
        rx.set_nonblocking(true).unwrap();
        assert_eq!(rx.recv(&mut buf).unwrap_err().kind(), ErrorKind::WouldBlock);
        assert_eq!(stats.bytes_out.load(Ordering::Relaxed), bytes as u64);
        assert_eq!(stats.tx_drops.load(Ordering::Relaxed), 0);
    }

    #[test]
    fn reliable_sequence_is_unpublished_until_real_submission() {
        let sockets = [UdpSocket::bind("127.0.0.1:0").unwrap()];
        let rx = UdpSocket::bind("127.0.0.1:0").unwrap();
        rx.set_read_timeout(Some(Duration::from_secs(1))).unwrap();
        let addr = test_send_address(rx.local_addr().unwrap());
        let s = session();
        let mut st = s.st.lock().unwrap();
        let mut bodies = Vec::new();
        body_chunks(&[1,0,tide::proto::S_INFO], BodyMode::Slab, |b| bodies.push(b));
        assert!(st.enqueue(&mut bodies, 1, 1));
        let p = Prepared::encode(Some(&st),0,(s.id,1,12,1),0,false,true,1,|pk| {
            pk.unrel(&[1,0,tide::proto::S_TICK_END]);
        });
        drop(st);
        let receipt = flight(&s,12,0,1,p.sequences);
        let mut tx = Tx::default();
        tx.queues.push(vec![Out::new(0,addr,PacketBuf::Own(p.snapshot),1).tracked(receipt.offset(0))]);
        let lane = Tail::default();
        tx.pending.push(Continuations::default());
        tx.pending[0].trains.push(Train { addr, bytes: Arc::new(vec![0; 1]), receipt, next: 0 });
        assert!(!lane.offer(&mut tx,0,due_window()));
        tx.pending[0].trains.clear();
        assert!(lane.offer(&mut tx,0,due_window()));
        assert_eq!(s.mailbox.tx.published_next.load(Ordering::Acquire),1);
        assert_eq!(s.snapshot.load(Ordering::Acquire),0);
        assert!(lane.retire(&sockets, &NetStats::default()).unwrap().1);
        assert_eq!(s.mailbox.tx.published_next.load(Ordering::Acquire),2);
        assert_eq!(s.snapshot.load(Ordering::Acquire),12);
        let mut buf=[0;DGRAM_MAX];
        let n=rx.recv(&mut buf).unwrap();
        let data=parse_data(&buf[..n]).unwrap();
        assert_eq!((data.tick,data.rel[0].0),(12,1));
    }

    #[test]
    #[ignore = "uses the global 16-port directory, run alone with threshold.env"]
    fn late_inline_to_queued_to_inline_loopback() {
        let bind = || UdpSocket::bind("127.0.0.1:0").unwrap();
        SOCKETS.set((0..P).map(|_| bind()).collect()).unwrap();
        let stats = Arc::new(NetStats::default());
        init(stats.clone());
        let mut overlap = Overlap::new();
        assert!(overlap.enabled);
        let clients: Vec<_> = (0..P).map(|_| {
            let rx = bind();
            rx.set_read_timeout(Some(Duration::from_secs(1))).unwrap();
            (rx, session())
        }).collect();
        let window = due_window();
        for tick in 1..=32 {
            let queued = tick % 3 == 0;
            assert!(!outstanding());
            assert_eq!(begin(queued), queued);
            for (port,(rx,session)) in clients.iter().enumerate() {
                let addr = test_send_address(rx.local_addr().unwrap());
                let mut packet = row(tick,addr,session);
                if queued {
                    framed(port,addr,packet.buf.bytes(),1,packet.receipt.take().unwrap());
                } else {
                    packet.sock = port as OutSocket;
                    TX.with(|tx|tx.borrow_mut().push(port,packet,&stats));
                }
                if tick % 2 == 0 || queued { flush_current_port(port,&stats,Some(window)); }
            }
            finish_worker(&stats,Some(window));
            if queued { drain(); }
            assert_eq!(outstanding(), !queued);
            if tick == 1 {
                // Both idle writers must wake even with no simulation help.
                for (rx,_) in &clients[..2] {
                    rx.peek(&mut [0;DGRAM_MAX]).unwrap();
                }
            }
            assert_eq!(overlap.retire(), !queued);
            assert!(!outstanding());
            let usage = sample().unwrap();
            for (port,(rx,s)) in clients.iter().enumerate() {
                let mut packet=[0;DGRAM_MAX];
                let n=rx.recv(&mut packet).unwrap();
                let data=parse_data(&packet[..n]).unwrap();
                assert_eq!((data.tick,s.snapshot.load(Ordering::Acquire)),(tick,tick));
                assert_eq!(usage[port],(n as u64,n as u64,0,false));
            }
        }
        assert_eq!(overlap.report.batches,2*(32-32/3));
        assert_eq!(overlap.report.sends.accepted,overlap.report.batches);
        assert_eq!(take_inline_meter().accepted,22*(P as u64-2));
        assert_eq!(stats.tx_drops.load(Ordering::Relaxed),0);
        assert_eq!(stats.bytes_out.load(Ordering::Relaxed),32*P as u64*(DATA_HDR as u64+3));
        overlap.report(32);
        // At peak density a socket can finish with a multi-round snapshot.
        // Its prefix must be accepted before a writer may own the suffix.
        assert!(!begin(false));
        for tick in 33..=34 {
            let (rx,s)=&clients[0];
            let limit=tuning().reliable_gso;
            let total=limit+1;
            let mut payload=vec![0;limit*DGRAM_MAX+32];
            for (i,part) in payload.chunks_mut(DGRAM_MAX).enumerate(){part.fill(i as u8);}
            let mut train=Train{addr:test_send_address(rx.local_addr().unwrap()),
                bytes:Arc::new(payload),receipt:flight(s,tick,0,total,SequenceIndex::default()),next:0};
            TX.with(|cell|{
                let mut tx=cell.borrow_mut();
                tx.pending.resize_with(1,Default::default);
                let first=train.take(0,limit);
                tx.pending[0].trains.push(train);
                tx.push(0,first,&stats);
            });
            let start=Instant::now()-Duration::from_micros(47_000);
            let mut early=Overlap{enabled:true,predictive:true,prep_us:3000,cost_us:256,..Default::default()};
            let w=early.window(start,3000,51_000).unwrap();
            assert!(w.predictive() && w.due(Instant::now()));
            if tick==33{flush_current_port(0,&stats,Some(w));}
            finish_worker(&stats,Some(w));
            if tick==33 {
                // This turn must finish on the port writer without an assist.
                let timeout=Instant::now()+Duration::from_secs(2);
                while s.snapshot.load(Ordering::Acquire)!=tick && Instant::now()<timeout {
                    std::thread::yield_now();
                }
                assert_eq!(s.snapshot.load(Ordering::Acquire),tick);
            }
            assert!(early.retire());
            if tick==33 {assert_eq!(early.report.helped,0);}
            assert_eq!((early.report.batches,early.report.descriptors,early.report.bytes),(1,1,32));
            assert_eq!(early.report.drops,0);
            assert!(early.report.max_lead<=MAX_LEAD_US);
            assert_eq!(s.snapshot.load(Ordering::Acquire),tick);
            for i in 0..total{
                let mut buf=[0;DGRAM_MAX];
                let n=rx.recv(&mut buf).unwrap();
                assert_eq!(n,if i==limit{32}else{DGRAM_MAX});
                assert!(buf[..n].iter().all(|&b|b==i as u8));
            }
            early.report(tick);
        }
        stop();
    }

    #[test]
    fn deadline_only_mode_preserves_budget_and_cooldown() {
        let now = Instant::now();
        assert!(Overlap::default().window(now, 2_000, 60_000).is_none());
        let mut state = Overlap { enabled:true, cost_us:256, ..Overlap::default() };
        assert!(state.window(now, 20, 60_000).is_none());
        let w = state.window(now, 1000, 60_000).unwrap();
        assert!(w.bytes > 0 && w.bytes < MAX_BYTES);
        assert!(!w.due(now+Duration::from_micros(49_999)));
        assert!(w.due(now+Duration::from_micros(50_000)));
        state.cooldown=4;
        for _ in 0..4 { assert!(state.window(now, 100_000, 60_000).is_none()); }
        assert_eq!(state.window(now, 100_000, 60_000).unwrap().bytes,MAX_BYTES);
        assert_eq!(state.budget_us,MAX_US);
    }

    #[test]
    fn predicted_lead_scales_with_risk_and_stops_during_cooldown() {
        let start = Instant::now();
        let mut s = Overlap { enabled:true, predictive:true, prep_us:3_000,
            cost_us:256, ..Overlap::default() };
        for (estimate, expected) in [(0,0),(47_000,0),(47_001,1),(48_500,1500),
            (50_000,3000),(u64::MAX,3000)] {
            let w=s.window(start,3_000,estimate).unwrap();
            assert_eq!(w.end,start+Duration::from_millis(50));
            let cutoff=w.end-Duration::from_micros(expected);
            assert!(!w.due(cutoff-Duration::from_nanos(1)));
            assert!(w.due(cutoff));
            assert!(w.bytes<=MAX_BYTES);
        }
        assert_eq!(s.report.armed,4);
        assert_eq!(lead_us(u64::MAX,80),160);
        s.cooldown=4;
        for _ in 0..4 {assert!(s.window(start,3_000,80_000).is_none());}
        assert_eq!(s.report.armed,4);
        assert!(s.window(start,3_000,80_000).is_some());
    }
}
