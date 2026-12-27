// Fixed routes on a local development server with open terrain.
use std::io::ErrorKind;
use std::net::UdpSocket;
use std::thread;
use std::time::{Duration, Instant};
use tide::proto::{begin, end, for_each_frame, put_client, CMsg, Put, Rd, S_REJECT, S_STATE, S_TICK_END, S_WELCOME};
use tide::udp::{parse_data, ClientConn, DGRAM_MAX, K_DATA};

const PLAYERS: u32 = 1000;
const START: u32 = 160;
const END: u32 = START + 800;
const ROUTE: u32 = START - 40;
const DEV: u8 = 0xb1;

fn position(id: u32, tick: u32) -> (f32, f32, f32) {
    assert!((1..=PLAYERS).contains(&id));
    let lane = (id - 1) / 40;
    let offset = (id - 1) % 20;
    let dx = if (id - 1) % 40 < 20 { 1.0 } else { -1.0 };
    let x = 5000.0 + dx * (tick as f32 - (START + END) as f32 / 2.0) * 5.0 + (offset % 10) as f32 * 23.0;
    let y = 500.0 + (lane * 340 + (offset * 7 % 4) * 32) as f32;
    (x, y, dx)
}

#[derive(Default)]
struct Stats {
    bytes: u64,
    datagrams: u64,
    records: u64,
    ticks: u64,
    wrong: u64,
    corrections: u64,
    reliable: u64,
}

struct Mover {
    socket: UdpSocket,
    conn: ClientConn,
    id: u32,
    tick: u32,
}

impl Mover {
    fn new(index: u32) -> Self {
        let socket = UdpSocket::bind("127.0.0.1:0").unwrap();
        socket.connect(("127.0.0.1", 7500 + (index % 16) as u16)).unwrap();
        socket.set_nonblocking(true).unwrap();
        let mut conn = ClientConn::new(index as u64 + 1);
        let mut frames = Vec::new();
        put_client(
            &mut frames,
            &CMsg::Hello {
                name: format!("Run{index:04}"),
            },
        );
        let at = begin(&mut frames, DEV);
        frames.u8(1).u8(1);
        end(&mut frames, at);
        conn.queue(&frames);
        Self {
            socket,
            conn,
            id: 0,
            tick: 0,
        }
    }

    fn frame(&mut self, op: u8, data: &[u8], stats: &mut Stats) {
        let mut r = Rd::new(data);
        match op {
            S_WELCOME => self.id = r.u32().unwrap(),
            S_REJECT => panic!("frame rejected: {data:?}"),
            S_STATE => {
                let t = r.u32().unwrap();
                if (START..END).contains(&t) {
                    let count = r.u16().unwrap();
                    stats.records += count as u64;
                    for _ in 0..count {
                        let id = r.u32().unwrap();
                        let x = r.f32().unwrap();
                        let y = r.f32().unwrap();
                        r.u8().unwrap();
                        if id == 0 || id > PLAYERS {
                            stats.wrong += 1;
                            continue;
                        }
                        let (expected_x, expected_y, _) = position(id, t);
                        if (x, y) != (expected_x, expected_y) {
                            stats.wrong += 1;
                        }
                    }
                }
            }
            S_TICK_END => {
                let tick = r.u32().unwrap();
                assert!(self.tick == 0 || tick > self.tick);
                self.tick = tick;
                if tick < ROUTE || tick >= END {
                    return;
                }
                let _seq = r.u32().unwrap();
                let actual = (r.f32().unwrap(), r.f32().unwrap());
                let (x, y, dx) = position(self.id, tick);
                let mut out = Vec::new();
                if tick < START && actual != (x, y) {
                    let at = begin(&mut out, DEV);
                    out.u8(4).f32(x).f32(y).u8(0);
                    end(&mut out, at);
                    stats.corrections += 1;
                }
                if tick >= START {
                    stats.ticks += 1;
                    stats.wrong += (actual != (x, y)) as u64;
                }
                put_client(&mut out, &CMsg::Move { seq: tick, dx, dy: 0.0 });
                self.conn.queue(&out);
            }
            _ => {}
        }
    }

    fn service(&mut self, stream: &mut Vec<u8>, stats: &mut Stats) {
        let mut buf = [0; DGRAM_MAX];
        loop {
            let n = match self.socket.recv(&mut buf) {
                Ok(n) => n,
                Err(e) if e.kind() == ErrorKind::WouldBlock => break,
                Err(e) => panic!("{e}"),
            };
            let d = &buf[..n];
            if d[0] == K_DATA {
                let packet = parse_data(d).unwrap();
                if (START..END).contains(&packet.tick) {
                    stats.bytes += n as u64;
                    stats.datagrams += 1;
                    for (_, body) in packet.rel {
                        stats.reliable += body.len() as u64;
                    }
                }
            }
            stream.clear();
            assert!(self.conn.on_datagram(d, stream));
            let used = for_each_frame(stream, |op, payload| {
                self.frame(op, payload, stats);
                true
            })
            .unwrap();
            assert_eq!(used, stream.len());
        }
        self.conn.poll(Instant::now(), |d| {
            self.socket.send(d).unwrap();
        });
    }
}

fn shard(index: u32) -> Stats {
    let mut group: Vec<_> = (index..PLAYERS).step_by(8).map(Mover::new).collect();
    let mut stream = Vec::new();
    let mut stats = Stats::default();
    let deadline = Instant::now() + Duration::from_secs(60);
    while group.iter().any(|b| b.tick < END) {
        for b in &mut group {
            b.service(&mut stream, &mut stats);
        }
        assert!(Instant::now() < deadline, "traffic deadline");
        thread::sleep(Duration::from_millis(2));
    }
    stats
}

fn main() {
    let threads: Vec<_> = (0..8).map(|i| thread::spawn(move || shard(i))).collect();
    let mut all = Stats::default();
    for h in threads {
        let s = h.join().unwrap();
        all.bytes += s.bytes;
        all.datagrams += s.datagrams;
        all.records += s.records;
        all.reliable += s.reliable;
        all.ticks += s.ticks;
        all.wrong += s.wrong;
        all.corrections += s.corrections;
    }
    println!(
        "{}",
        serde_json::json!({
            "ticks": all.ticks, "expected": PLAYERS * (END - START), "wrong": all.wrong,
            "bytes": all.bytes, "datagrams": all.datagrams, "state_records": all.records,
            "reliable_payload": all.reliable, "setup_corrections": all.corrections,
            "bps": all.bytes as f64 * 20.0 / all.ticks.max(1) as f64,
        })
    );
}
