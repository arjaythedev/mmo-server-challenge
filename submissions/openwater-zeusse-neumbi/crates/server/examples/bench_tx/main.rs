//! E1.3 TX/send microbenchmark (issue #31) — the shipped name is
//! `bench_tx`, chosen over extending `bench_fanout --mode send-null`
//! because send-null sends per-chunk `send_to` and so cannot measure
//! the production batching. E2 gates must use this name.
//!
//! What it measures that `bench_fanout --mode pack` excludes: kernel
//! send cost of the *production* path — buffers are packed with the
//! production `tide_server::udp::Packer` and sent with the exact
//! production `sendmmsg` + UDP_SEGMENT GSO staging via
//! `tide_server::udp::send_packed_batch` (the same `send_batch`
//! `flush_one`/`flush_workers` use, Bench v2 B3/#82); no packer or
//! send implementation is duplicated here.
//!
//! Requires the `bench` feature: run with `cargo run --release --features
//! bench -p tide-server --example bench_tx`, and test with `cargo test
//! --release --features bench`.
//!
//! Traffic: synthetic per-viewer STATE record counts from a fixed
//! mixture (see `record_count`), scaled by `--profile`
//! (steady/mix/peak; peak approximates the official converge spike)
//! and hashed deterministically from `(seed, viewer, tick)`, so every
//! rep packs byte-identical buffers. `--players` is 19000/20000/22000
//! for the baseline matrix.
//!
//! Sink: one bound loopback UDP socket with a minimal receive buffer
//! that is never read — a local discard sink. No root, no raw sockets,
//! normal kernel networking only. The sending socket mirrors
//! production: nonblocking, 32 MiB send buffer, unconnected, explicit
//! destination per message.
//!
//! Timing (unpaced back-to-back ticks): `pack` per tick, `send` per
//! batch (`--batch` messages per `sendmmsg`) and per tick, plus
//! pack+send per tick; counts of syscalls/messages/segments/bytes
//! (attempted vs kernel-reported), process rusage and RSS (rusage
//! covers the whole process including warmup).
//! "Per second" byte rates use the simulated 20 Hz tick rate, as in
//! `bench_fanout`.

use std::net::{SocketAddr, UdpSocket};
use std::time::Instant;
use tide::proto::STATE_RECORD;
use tide::rng::SplitMix64;
use tide_server::udp::{send_packed_batch, Packer, STATE_SEG};

const REC_POOL: usize = 8192;
const REL_BODY: [u8; 36] = [7u8; 36];
type Slot = (SocketAddr, Vec<u8>, usize); // (dest, packed buffer, GSO segments)

struct Args {
    players: usize,
    ticks: usize,
    warmup: usize,
    batch: usize,
    seed: u64,
    profile_scale: u32, // permille applied to record counts
    profile: String,
    json: bool,
}

fn bad(f: &str) -> ! {
    eprintln!("bad value for --{f}");
    std::process::exit(2);
}

fn parse_args() -> Args {
    let raw: Vec<String> = std::env::args().collect();
    let mut a = Args { players: 27000, ticks: 100, warmup: 10, batch: 32, seed: 42, profile_scale: 850, profile: "steady".into(), json: false };
    let mut i = 1;
    while i < raw.len() {
        let val = |i: usize, raw: &Vec<String>| raw.get(i + 1).cloned().unwrap_or_else(|| bad(&raw[i][2..]));
        match raw[i].as_str() {
            "--players" => { a.players = val(i, &raw).parse().unwrap_or_else(|_| bad("players")); i += 2; }
            "--ticks" => { a.ticks = val(i, &raw).parse().unwrap_or_else(|_| bad("ticks")); i += 2; }
            "--warmup" => { a.warmup = val(i, &raw).parse().unwrap_or_else(|_| bad("warmup")); i += 2; }
            "--batch" => { a.batch = val(i, &raw).parse().unwrap_or_else(|_| bad("batch")); i += 2; }
            "--seed" => { a.seed = val(i, &raw).parse().unwrap_or_else(|_| bad("seed")); i += 2; }
            "--profile" => {
                a.profile = val(i, &raw);
                a.profile_scale = match a.profile.as_str() {
                    "steady" => 850,
                    "mix" => 1000,
                    "peak" => 1200,
                    _ => bad("profile (steady|mix|peak)"),
                };
                i += 2;
            }
            "--json" => { a.json = true; i += 1; }
            "--help" | "-h" => {
                println!("usage: bench_tx [--players N] [--ticks T] [--warmup W] [--batch B] [--seed U64] [--profile steady|mix|peak] [--json]");
                std::process::exit(0);
            }
            other => { eprintln!("unknown flag {other}"); std::process::exit(2); }
        }
    }
    if a.players == 0 || a.ticks == 0 || !(1..=256).contains(&a.batch) {
        eprintln!("--players/--ticks must be > 0 and --batch in 1..=256 (production clamp)");
        std::process::exit(2);
    }
    a
}

/// Deterministic per-(viewer, tick) traffic: STATE record count and
/// whether one reliable frame is packed. Mixture over permille bucket:
/// 10% sparse (20..140), 65% typical (140..360), 20% dense (360..600),
/// 5% hotspot (600..1100); mean ~309 records at scale 1000, i.e. ~3
/// GSO segments per viewer-tick, between the official steady
/// (~72k B/p/s) and converge-peak (~106k B/p/s) anchors.
fn record_plan(seed: u64, viewer: usize, tick: u32, scale: u32) -> (usize, bool) {
    let mut rng = SplitMix64(seed ^ (viewer as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15) ^ (tick as u64).wrapping_mul(0xC2B2_AE3D_27D4_EB4F));
    let h = rng.next_u64();
    let (lo, span) = match h % 1000 {
        0..=99 => (20u64, 120u64),
        100..=749 => (140, 220),
        750..=949 => (360, 240),
        _ => (600, 500),
    };
    let n = (lo + h % span) * scale as u64 / 1000;
    (n.max(1) as usize, (h >> 32).is_multiple_of(8))
}

fn pct(sorted: &[f64], pct: f64) -> f64 {
    if sorted.is_empty() { return 0.0; }
    sorted[((pct / 100.0 * sorted.len() as f64).ceil() as usize).saturating_sub(1).min(sorted.len() - 1)]
}

fn p50_p95(v: &[f64]) -> (f64, f64) {
    let mut s = v.to_vec();
    s.sort_by(|a, b| a.partial_cmp(b).unwrap());
    (pct(&s, 50.0), pct(&s, 95.0))
}

fn rss_mib() -> f64 {
    std::fs::read_to_string("/proc/self/status").ok()
        .and_then(|t| t.lines().find(|l| l.starts_with("VmHWM:")).and_then(|l| l.split_whitespace().nth(1)).and_then(|v| v.parse::<f64>().ok()))
        .map(|kb| kb / 1024.0).unwrap_or(0.0)
}

fn rusage() -> (f64, f64, i64, i64, i64) {
    unsafe {
        let mut ru: libc::rusage = std::mem::zeroed();
        libc::getrusage(libc::RUSAGE_SELF, &mut ru);
        let ms = |t: libc::timeval| t.tv_sec as f64 * 1000.0 + t.tv_usec as f64 / 1000.0;
        (ms(ru.ru_utime), ms(ru.ru_stime), ru.ru_minflt as i64, ru.ru_nvcsw as i64, ru.ru_nivcsw as i64)
    }
}

fn fnum(x: f64) -> String { if x.is_finite() { format!("{x:.6}") } else { "0.000000".into() } }

/// Pack one viewer exactly as production `send_tick` does after the
/// reliable enqueue: Packer -> reliable frames -> STATE spans ->
/// TICK_END -> finish. Returns (records, buffer, segments).
#[allow(clippy::too_many_arguments)]
fn pack_viewer(slot: &mut Slot, seq: &mut u32, tick: u32, id: u32, rec_pool: &[[u8; STATE_RECORD]], off: usize, count: usize, rel: bool) {
    let mut buf = std::mem::take(&mut slot.1);
    buf.clear(); // recycled slot buffers hold last tick's bytes; production Tx::buf() clears too
    let mut pk = Packer::new(buf, (id, 1, tick, *seq));
    if rel {
        pk.rel(*seq, &REL_BODY);
        *seq += 1;
    }
    pk.push_state_spans(tick, &[(off as u32, (off + count) as u32)], rec_pool);
    pk.push_tick_end(tick, 0, 0.0, 0.0, 0, 0);
    let (buf, segs) = pk.finish();
    slot.1 = buf;
    slot.2 = segs;
}

fn main() {
    let args = parse_args();
    // Discard sink: bound loopback socket, minimal RCVBUF, never read.
    let sink = UdpSocket::bind("127.0.0.1:0").expect("sink socket");
    #[cfg(unix)]
    unsafe {
        use std::os::fd::AsRawFd;
        let v: libc::c_int = 4096;
        libc::setsockopt(sink.as_raw_fd(), libc::SOL_SOCKET, libc::SO_RCVBUF, &v as *const _ as *const _, std::mem::size_of::<libc::c_int>() as libc::socklen_t);
    }
    let dest = sink.local_addr().expect("sink addr");
    let sock = UdpSocket::bind("127.0.0.1:0").expect("send socket");
    sock.set_nonblocking(true).expect("nonblocking");
    // Socket-level UDP_SEGMENT once (TIDE_SOCK_GSO=0 or a refusal keeps cmsg).
    let gso = tide_server::udp::bench_enable_socket_gso(&sock);
    #[cfg(unix)]
    unsafe {
        use std::os::fd::AsRawFd;
        let v: libc::c_int = 32 << 20; // production SOCK_BUF (session::set_buffers)
        libc::setsockopt(sock.as_raw_fd(), libc::SOL_SOCKET, libc::SO_SNDBUF, &v as *const _ as *const _, std::mem::size_of::<libc::c_int>() as libc::socklen_t);
    }

    // Shared deterministic STATE record pool (content is irrelevant to
    // send cost; the copy through the Packer is what is measured).
    let mut pool_rng = SplitMix64(args.seed ^ 0xB34D_C0DE_1234_5678);
    let rec_pool: Vec<[u8; STATE_RECORD]> = (0..REC_POOL).map(|_| {
        let (a, b) = (pool_rng.next_u64().to_le_bytes(), pool_rng.next_u64().to_le_bytes());
        let mut r = [0u8; STATE_RECORD];
        r[..8].copy_from_slice(&a);
        r[8..].copy_from_slice(&b[..STATE_RECORD - 8]);
        r
    }).collect();

    let mut slots: Vec<Slot> = (0..args.players).map(|_| (dest, Vec::new(), 0)).collect();
    let mut seqs: Vec<u32> = vec![1; args.players];

    // Deterministic self-check (untimed, before warmup): packing the
    // same viewer/tick twice must be byte-identical.
    {
        let (count, rel) = record_plan(args.seed, 0, 0, args.profile_scale);
        let off = ((count as u64).wrapping_mul(2654435761) as usize) % (REC_POOL - count);
        let mut a: Slot = (dest, Vec::new(), 0);
        let mut sa = 1u32;
        pack_viewer(&mut a, &mut sa, 0, 7, &rec_pool, off, count, rel);
        let fresh = (a.1.clone(), a.2);
        // Reuse the same slot (recycled buffer) with a fresh seq: output
        // must match the fresh pack byte-for-byte.
        sa = 1;
        pack_viewer(&mut a, &mut sa, 0, 7, &rec_pool, off, count, rel);
        assert_eq!((&a.1, a.2), (&fresh.0, fresh.1), "reused-slot pack must equal fresh pack (buffer cleared)");
        assert!(a.2 > 0 && (a.2 - 1) * STATE_SEG < a.1.len() && a.1.len() <= a.2 * STATE_SEG, "only the final GSO segment may be short");
    }

    let (mut tick_ms, mut pack_ms, mut send_tick_ms, mut send_batch_ms) = (Vec::new(), Vec::new(), Vec::new(), Vec::new());
    let (mut tick_bytes, mut tick_segs) = (Vec::new(), Vec::new());
    let (mut syscalls, mut messages, mut segments, mut bytes_att, mut bytes_sent, mut dropped, mut recs_tot) =
        (0u64, 0u64, 0u64, 0u64, 0u64, 0u64, 0u64);
    let wall0 = Instant::now();

    for iter in 0..args.warmup + args.ticks {
        let warm = iter < args.warmup;
        let tick = iter as u32;
        let t0 = Instant::now();
        for v in 0..args.players {
            let (count, rel) = record_plan(args.seed, v, tick, args.profile_scale);
            let off = ((v as u64 * 2654435761 + tick as u64 * 40503) as usize) % (REC_POOL - count);
            pack_viewer(&mut slots[v], &mut seqs[v], tick, v as u32 + 1, &rec_pool, off, count, rel);
            if !warm {
                recs_tot += count as u64; // planned == packed (counts are far below the 255-segment cap)
            }
        }
        let t1 = Instant::now();
        let (mut c_att, mut c_sent, mut c_drop, mut c_seg, mut c_call, mut c_msgs) = (0u64, 0u64, 0u64, 0u64, 0u64, 0u64);
        for chunk in slots.chunks_mut(args.batch) {
            let att: u64 = chunk.iter().map(|s| s.1.len() as u64).sum();
            let segs: u64 = chunk.iter().map(|s| s.2 as u64).sum();
            let tb = Instant::now();
            let (d, b, calls) = send_packed_batch(&sock, chunk, gso);
            let dt = tb.elapsed().as_secs_f64() * 1000.0;
            if !warm {
                send_batch_ms.push(dt);
                c_att += att; c_sent += b as u64; c_drop += d as u64; c_seg += segs; c_call += calls as u64; c_msgs += chunk.len() as u64;
            }
        }
        let t2 = Instant::now();
        if !warm {
            bytes_att += c_att; bytes_sent += c_sent; dropped += c_drop; segments += c_seg; syscalls += c_call; messages += c_msgs;
            tick_bytes.push(c_att); tick_segs.push(c_seg);
            pack_ms.push((t1 - t0).as_secs_f64() * 1000.0);
            send_tick_ms.push((t2 - t1).as_secs_f64() * 1000.0);
            tick_ms.push((t2 - t0).as_secs_f64() * 1000.0);
        }
    }
    let wall_ms = wall0.elapsed().as_secs_f64() * 1000.0;
    let (ru_u, ru_s, ru_minflt, ru_vol, ru_invol) = rusage();
    let (tp50, tp95) = p50_p95(&tick_ms);
    let (pp50, pp95) = p50_p95(&pack_ms);
    let (sp50, sp95) = p50_p95(&send_tick_ms);
    let (bp50, bp95) = p50_p95(&send_batch_ms);
    let n = args.players.max(1) as f64;
    let hz = 20.0f64; // simulated production tick rate (bench_fanout convention)
    let avg_bps = bytes_att as f64 / args.ticks.max(1) as f64 / n * hz;
    let peak_bps = tick_bytes.iter().max().copied().unwrap_or(0) as f64 / n * hz;
    let rec_mean = recs_tot as f64 / (args.ticks.max(1) as f64 * n);

    if args.json {
        println!(
            "{{\"bench\":\"bench_tx\",\"players\":{},\"ticks\":{},\"warmup\":{},\"batch\":{},\"seed\":{},\"profile\":\"{}\",\"tick_ms_p50\":{},\"tick_ms_p95\":{},\"pack_ms_p50\":{},\"pack_ms_p95\":{},\"send_tick_ms_p50\":{},\"send_tick_ms_p95\":{},\"send_batch_ms_p50\":{},\"send_batch_ms_p95\":{},\"syscalls\":{},\"messages\":{},\"segments\":{},\"bytes_attempted\":{},\"bytes_sent\":{},\"dropped_segments\":{},\"avg_records_per_viewer_tick\":{},\"avg_bytes_per_player_s\":{},\"peak_bytes_per_player_s\":{},\"wall_ms\":{},\"rusage_user_ms\":{},\"rusage_sys_ms\":{},\"rusage_minor_faults\":{},\"rusage_vol_ctx_sw\":{},\"rusage_invol_ctx_sw\":{},\"rss_mib\":{}}}",
            args.players, args.ticks, args.warmup, args.batch, args.seed, args.profile,
            fnum(tp50), fnum(tp95), fnum(pp50), fnum(pp95), fnum(sp50), fnum(sp95), fnum(bp50), fnum(bp95),
            syscalls, messages, segments, bytes_att, bytes_sent, dropped,
            fnum(rec_mean), fnum(avg_bps), fnum(peak_bps), fnum(wall_ms),
            fnum(ru_u), fnum(ru_s), ru_minflt, ru_vol, ru_invol, fnum(rss_mib())
        );
    } else {
        println!("bench_tx players={} ticks={} warmup={} batch={} seed={} profile={}", args.players, args.ticks, args.warmup, args.batch, args.seed, args.profile);
        println!("{:<22} {:>10} {:>10}", "metric", "p50", "p95");
        println!("{:<22} {:>10.3} {:>10.3}", "tick_ms(pack+send)", tp50, tp95);
        println!("{:<22} {:>10.3} {:>10.3}", "pack_ms", pp50, pp95);
        println!("{:<22} {:>10.3} {:>10.3}", "send_tick_ms", sp50, sp95);
        println!("{:<22} {:>10.3} {:>10.3}", "send_batch_ms", bp50, bp95);
        println!("syscalls                 {syscalls} ({:.1}/tick)", syscalls as f64 / args.ticks.max(1) as f64);
        println!("messages                 {messages} ({} per tick)", args.players);
        println!("segments                 {segments} ({:.2}/message, {:.2}/viewer-tick)", segments as f64 / messages.max(1) as f64, segments as f64 / (args.ticks.max(1) as f64 * n));
        println!("bytes attempted/sent     {bytes_att} / {bytes_sent}  dropped_segments {dropped}");
        println!("avg_records/viewer-tick  {rec_mean:.1}");
        println!("avg_bytes_per_player_s   {avg_bps:.1}  peak {peak_bps:.1} (simulated 20 Hz)");
        println!("wall_ms                  {wall_ms:.1}  (ticks {}..{} measured of {})", args.warmup, args.warmup + args.ticks, args.warmup + args.ticks);
        println!("rusage user/sys ms       {ru_u:.1} / {ru_s:.1}  minor_faults {ru_minflt}  vol_ctx {ru_vol}  invol_ctx {ru_invol}");
        println!("rss_mib                  {:.1}", rss_mib());
    }
    let _ = &tick_segs;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn record_plan_is_deterministic_and_scaled() {
        assert_eq!(record_plan(42, 7, 3, 850), record_plan(42, 7, 3, 850));
        let mean = |scale: u32| (0..5000).map(|v| record_plan(42, v, 0, scale).0 as f64).sum::<f64>() / 5000.0;
        assert!((mean(850) - 262.0).abs() < 15.0, "steady mean {}", mean(850));
        assert!(mean(1200) > mean(850) * 1.3, "peak must exceed steady {}", mean(1200));
    }

    /// The bench send entry point must deliver exactly the production
    /// `Packer` buffer over a real loopback socket through the shared
    /// staging. On Linux that is `sendmmsg` + UDP_SEGMENT GSO (one syscall
    /// per batch, one datagram per GSO segment); on other targets it is the
    /// shared `send_to` fallback (one datagram per `STATE_SEG` chunk).
    /// Either way the reassembled payload must equal the Packer output.
    #[test]
    fn send_packed_batch_delivers_packer_buffer_byte_identical() {
        use std::time::Duration;
        let recv = UdpSocket::bind("127.0.0.1:0").unwrap();
        recv.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        let dest = recv.local_addr().unwrap();
        let sender = UdpSocket::bind("127.0.0.1:0").unwrap();
        sender.set_nonblocking(true).unwrap();
        let recs = vec![[9u8; tide::proto::STATE_RECORD]; 300];
        let mut pk = Packer::new(Vec::new(), (7, 1, 42, 2));
        assert!(pk.rel(2, &[1, 0, 0xA0]));
        pk.push_state_slice(42, &recs);
        pk.push_tick_end(42, 3, 1.5, -2.5, 1, 0);
        let (buf, segs) = pk.finish();
        assert!(segs > 1, "300 records must span multiple STATE_SEG segments, segs={segs}");
        assert!((segs - 1) * STATE_SEG < buf.len() && buf.len() <= segs * STATE_SEG, "only the final segment may be short");
        let expect = buf.clone();
        let batch = vec![(dest, buf, segs)];
        let (dropped, bytes, calls) = send_packed_batch(&sender, &batch, false);
        assert_eq!((dropped, bytes), (0, expect.len()), "calls={calls}");
        assert!(calls >= 1);
        // Linux GSO stages the whole batch into one sendmmsg call; the
        // non-Linux fallback issues one send_to per STATE_SEG chunk.
        #[cfg(target_os = "linux")]
        assert_eq!(calls, 1, "one sendmmsg call for one staged GSO message");
        let mut got = Vec::new();
        let mut dgram = vec![0u8; STATE_SEG];
        for i in 0..segs {
            let want = if i + 1 == segs { expect.len() - (segs - 1) * STATE_SEG } else { STATE_SEG };
            let (n, _) = recv.recv_from(&mut dgram).expect("every sent segment arrives");
            assert_eq!(n, want, "segment {i}/{segs} size (only the final one may be short)");
            got.extend_from_slice(&dgram[..n]);
        }
        assert_eq!(got, expect, "loopback segments byte-identical to Packer output");
    }

    #[test]
    fn pack_viewer_matches_packers_segment_shape() {
        let pool: Vec<[u8; STATE_RECORD]> = vec![[3u8; STATE_RECORD]; REC_POOL];
        let mut slot: Slot = ("127.0.0.1:9".parse().unwrap(), Vec::new(), 0);
        let mut seq = 1u32;
        pack_viewer(&mut slot, &mut seq, 5, 9, &pool, 10, 300, true);
        assert!(slot.2 > 0 && (slot.2 - 1) * STATE_SEG < slot.1.len() && slot.1.len() <= slot.2 * STATE_SEG);
        assert!(slot.2 > 1 && slot.2 <= 46, "segs={}", slot.2);
        assert_eq!(seq, 2, "one reliable frame consumed one seq");
        // Repacking into the recycled slot must not append to stale bytes.
        let first = slot.1.clone();
        seq = 1;
        pack_viewer(&mut slot, &mut seq, 5, 9, &pool, 10, 300, true);
        assert_eq!(slot.1, first, "reused slot repack must be byte-identical");
    }
}
