//! ley-duelist: smart local opponents for playtesting Ley Wars.
//!
//! Each duelist is an ordinary client: it connects over UDP like a browser
//! (via the bridge) would and sends the same core and spell messages a human
//! sends. The server can't tell it apart from a person and treats it exactly
//! the same. It is a dev tool only: the benchmark never runs it.
//!
//!   ley-duelist [--host 127.0.0.1] [--port 7100] [--count 150] [--skill 0.35]
//!
//! --skill 0..1: 0.2 is a pushover, 0.35 (default) a fair fight, 0.7+ a menace.
//!
//! What they do: head for the Ley Nexus, pick a fight with the nearest wizard
//! on their plane (or whoever just bolted them), keep range and strafe, lead
//! their bolts, throw a ward and a decoy when hurt, blink away to another plane
//! when low and blink back once healed, surge now and then, and take level-up
//! upgrades.

use std::collections::HashMap;
use std::net::UdpSocket;
use std::time::{Duration, Instant};
use tide::proto::*;
use tide::rng::SplitMix64;
use tide::udp::ClientConn;

const PLANE_LEVEL: [u8; 4] = [1, 2, 4, 6];
const BOLT_SPEED: f32 = 14.0; // units per tick, before Swift Bolt
const NAMES: [&str; 24] = [
    "Morgana", "Vex", "Aldric", "Seraphine", "Thorne", "Isolde", "Grimwald", "Nyx", "Corvin", "Elara", "Malachar", "Wren",
    "Zephyra", "Balthus", "Ysolde", "Kael", "Ombra", "Fenwick", "Lyra", "Draven", "Sable", "Orrin", "Mirelle", "Quill",
];

fn arg(name: &str) -> Option<String> {
    let a: Vec<String> = std::env::args().collect();
    a.iter().position(|x| x == name).and_then(|i| a.get(i + 1).cloned())
}

#[derive(Clone, Copy)]
struct Other {
    x: f32,
    y: f32,
    vx: f32,
    vy: f32,
    flags: u8,
    tick: u32,
}

#[derive(Clone, Copy)]
struct BoltSeen {
    owner: u32,
    x: f32,
    y: f32,
}

struct Duelist {
    /// what decide() did last tick, for the status line: see STATUS
    status: usize,
    bolts_sent: u32,
    sock: UdpSocket,
    conn: ClientConn,
    rbuf: Vec<u8>,
    wbuf: Vec<u8>,
    rng: SplitMix64,
    name: String,
    skill: f32,
    // what we know
    id: u32,
    tick: u32,
    x: f32,
    y: f32,
    layer: u8,
    hp: u16,
    max_hp: u16,
    mana: u32,
    level: u8,
    picks: u8,
    rdy: [u32; 4],
    wisp_until: u32,
    offer_n: u8,
    picked_at: u32,
    nexus: (f32, f32),
    others: HashMap<u32, Other>,
    bolts: Vec<BoltSeen>,
    /// wizards we've seen cast (humans and other duelists): tick last seen casting
    casters: HashMap<u32, u32>,
    // what we're doing
    aggro: Option<(u32, u32)>, // (id, until tick)
    strafe: f32,
    strafe_until: u32,
    plane_since: u32,
    next_surge: u32,
    /// earliest tick for the next bolt (lower skill = slower trigger finger)
    next_bolt: u32,
    /// earliest tick to consider a ward, decoy or escape again
    next_defend: u32,
    wander: (f32, f32),
    sent_dir: (i32, i32),
    move_seq: u32,
    use_seq: u32,
    layer_seq: u32,
    last_decide: u32,
}

impl Duelist {
    fn new(host: &str, port: u16, name: String, seed: u64, skill: f32) -> std::io::Result<Self> {
        let sock = UdpSocket::bind("0.0.0.0:0")?;
        sock.connect((host, port))?;
        sock.set_nonblocking(true)?;
        let mut rng = SplitMix64(seed);
        let nonce = rng.next_u64();
        let mut d = Duelist {
            sock,
            conn: ClientConn::new(nonce),
            rbuf: Vec::new(),
            wbuf: Vec::new(),
            rng,
            name,
            skill,
            id: 0,
            tick: 0,
            x: 0.0,
            y: 0.0,
            layer: 0,
            hp: 100,
            max_hp: 100,
            mana: 0,
            level: 1,
            picks: 0,
            rdy: [0; 4],
            wisp_until: 0,
            offer_n: 0,
            picked_at: 0,
            nexus: (5000.0, 5000.0),
            others: HashMap::new(),
            bolts: Vec::new(),
            casters: HashMap::new(),
            status: 0,
            bolts_sent: 0,
            aggro: None,
            strafe: 1.0,
            strafe_until: 0,
            plane_since: 0,
            next_surge: 0,
            next_bolt: 0,
            next_defend: 0,
            wander: (0.0, 0.0),
            sent_dir: (9, 9),
            move_seq: 0,
            use_seq: 0,
            layer_seq: 0,
            last_decide: 0,
        };
        let hello = CMsg::Hello { name: d.name.clone() };
        put_client(&mut d.wbuf, &hello);
        Ok(d)
    }

    fn send(&mut self, m: CMsg) {
        put_client(&mut self.wbuf, &m);
    }

    /// Receive, parse, think, send. Returns false once the server dropped us.
    fn pump(&mut self, scratch: &mut [u8]) -> bool {
        loop {
            match self.sock.recv(scratch) {
                Ok(n) => {
                    if !self.conn.on_datagram(&scratch[..n], &mut self.rbuf) {
                        return false;
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => break,
                Err(_) => break,
            }
        }
        let buf = std::mem::take(&mut self.rbuf);
        let used = for_each_frame(&buf, |op, p| {
            self.on_frame(op, p);
            true
        })
        .unwrap_or(buf.len());
        self.rbuf = buf[used..].to_vec();
        if !self.wbuf.is_empty() {
            let w = std::mem::take(&mut self.wbuf);
            self.conn.queue(&w);
        }
        let sock = &self.sock;
        self.conn.poll(Instant::now(), |d| {
            let _ = sock.send(d);
        });
        !self.conn.is_closed()
    }

    fn on_frame(&mut self, op: u8, p: &[u8]) {
        let mut r = Rd::new(p);
        match op {
            S_WELCOME => {
                self.id = r.u32().unwrap_or(0);
                self.tick = r.u32().unwrap_or(0);
                self.x = r.f32().unwrap_or(0.0);
                self.y = r.f32().unwrap_or(0.0);
                self.next_surge = self.tick + 40 + self.rng.below(100);
                let element = 1 + self.rng.below(4) as u8; // Fire, Frost, Storm or Arcane
                self.send(CMsg::Element { element });
            }
            S_STATE => {
                let (Some(tick), Some(n)) = (r.u32(), r.u16()) else { return };
                for _ in 0..n {
                    let (Some(id), Some(x), Some(y), Some(flags)) = (r.u32(), r.f32(), r.f32(), r.u8()) else { return };
                    let o = self.others.entry(id).or_insert(Other { x, y, vx: 0.0, vy: 0.0, flags, tick });
                    let dt = tick.saturating_sub(o.tick).max(1) as f32;
                    if tick > o.tick {
                        o.vx = (x - o.x) / dt;
                        o.vy = (y - o.y) / dt;
                    }
                    o.x = x;
                    o.y = y;
                    o.flags = flags;
                    o.tick = tick;
                }
            }
            S_LEAVE => {
                let (Some(_), Some(n)) = (r.u32(), r.u16()) else { return };
                for _ in 0..n {
                    if let Some(id) = r.u32() {
                        self.others.remove(&id);
                    }
                }
            }
            S_HOTSPOT => {
                let (Some(_), Some(x), Some(y)) = (r.u32(), r.f32(), r.f32()) else { return };
                self.nexus = (x, y);
            }
            S_TICK_END => {
                let (Some(tick), Some(_), Some(x), Some(y), Some(_), Some(layer)) = (r.u32(), r.u32(), r.f32(), r.f32(), r.u8(), r.u8()) else { return };
                self.tick = tick;
                self.x = x;
                self.y = y;
                if layer != self.layer {
                    self.plane_since = tick;
                }
                self.layer = layer;
                if tick != self.last_decide {
                    self.last_decide = tick;
                    self.decide();
                }
            }
            S_SELF => {
                let hp = r.u16().unwrap_or(0);
                if hp < self.hp {
                    self.who_hit_me();
                }
                self.hp = hp;
                self.max_hp = r.u16().unwrap_or(100).max(1);
                self.mana = r.u32().unwrap_or(0);
                let _xp = r.u32();
                self.level = r.u8().unwrap_or(1);
                self.picks = r.u8().unwrap_or(0);
                for i in 0..4 {
                    self.rdy[i] = r.u32().unwrap_or(0);
                }
                let _attune = r.u8();
                self.wisp_until = r.u32().unwrap_or(0);
            }
            S_OFFER => {
                self.picks = r.u8().unwrap_or(0);
                self.offer_n = r.u8().unwrap_or(0);
            }
            S_SPELLS => {
                let (Some(_), Some(n)) = (r.u32(), r.u16()) else { return };
                self.bolts.clear();
                for _ in 0..n {
                    let (Some(kind), Some(_), Some(owner), Some(x), Some(y), Some(_)) = (r.u8(), r.u8(), r.u32(), r.f32(), r.f32(), r.f32()) else { return };
                    if owner != self.id {
                        self.casters.insert(owner, self.tick);
                        if kind == 1 {
                            self.bolts.push(BoltSeen { owner, x, y });
                        }
                    }
                }
            }
            _ => {}
        }
    }

    /// We just lost health: blame the owner of the closest enemy bolt.
    fn who_hit_me(&mut self) {
        let (x, y) = (self.x, self.y);
        if let Some(b) = self.bolts.iter().min_by(|a, b| d2(a.x, a.y, x, y).total_cmp(&d2(b.x, b.y, x, y))) {
            if d2(b.x, b.y, x, y) < 60.0 * 60.0 {
                self.aggro = Some((b.owner, self.tick + 200));
            }
        }
    }

    fn set_dir(&mut self, dx: f32, dy: f32) {
        // 32 headings, so we don't flood MOVEs with tiny changes
        let q = if dx == 0.0 && dy == 0.0 { (0, 0) } else {
            let a = dy.atan2(dx);
            let k = (a / (std::f32::consts::TAU / 32.0)).round() as i32;
            (k.rem_euclid(32) + 1, 1)
        };
        if q == self.sent_dir {
            return;
        }
        self.sent_dir = q;
        self.move_seq += 1;
        let (sx, sy) = if q == (0, 0) { (0.0, 0.0) } else {
            let a = (q.0 - 1) as f32 * std::f32::consts::TAU / 32.0;
            (a.cos(), a.sin())
        };
        self.send(CMsg::Move { seq: self.move_seq, dx: sx, dy: sy });
    }

    fn blink(&mut self, plane: u8) {
        self.send(CMsg::Blink { plane });
        self.layer_seq += 1;
        self.send(CMsg::Layer { seq: self.layer_seq, layer: plane });
    }

    fn decide(&mut self) {
        let t = self.tick;
        self.status = 0;
        if self.id == 0 {
            return;
        }
        // level-up picks: take one a moment after it's offered
        if self.picks > 0 && self.offer_n > 0 && t >= self.picked_at + 20 {
            self.picked_at = t;
            let i = self.rng.below(self.offer_n as u32) as u8;
            self.send(CMsg::Pick { index: i });
        }
        self.status = 1;
        if self.wisp_until != 0 {
            self.status = 2;
            self.set_dir(0.0, 0.0);
            return;
        }
        if t >= self.next_surge {
            self.next_surge = t + 60 + self.rng.below(120);
            self.use_seq += 1;
            self.send(CMsg::Use { seq: self.use_seq });
        }
        let hp = self.hp as f32 / self.max_hp as f32;

        // off Mortal: come back once healed (or before the drain empties us)
        if self.layer != 0 && t > self.plane_since + 100 && (hp > 0.75 || self.mana < 12) && t >= self.rdy[3] && self.mana >= 5 {
            self.blink(0);
        }

        // pick a target: whoever is hunting us, else the nearest wizard on our plane
        let (x, y, layer) = (self.x, self.y, self.layer);
        let alive = |o: &Other| o.flags & 4 == 0 && o.flags & 3 == layer;
        let mut target = None;
        if let Some((id, until)) = self.aggro {
            if t < until {
                if let Some(o) = self.others.get(&id).filter(|o| alive(o) && t.saturating_sub(o.tick) < 10) {
                    target = Some((id, *o));
                }
            } else {
                self.aggro = None;
            }
        }
        if target.is_none() {
            // real duels first: anyone we've seen casting in the last 30 s is a
            // worthier foe than a wizard who never fights back
            let casters = &self.casters;
            let score = |id: &u32, o: &Other| {
                let caster = casters.get(id).is_some_and(|&at| t.saturating_sub(at) < 600);
                d2(o.x, o.y, x, y) - if caster { 1e6 } else { 0.0 }
            };
            target = self
                .others
                .iter()
                .filter(|(_, o)| alive(o) && t.saturating_sub(o.tick) < 10 && d2(o.x, o.y, x, y) < 140.0 * 140.0)
                .min_by(|a, b| score(a.0, a.1).total_cmp(&score(b.0, b.1)))
                .map(|(id, o)| (*id, *o));
        }

        let Some((_, o)) = target else {
            self.status = if self.layer != 0 { 3 } else { 4 };
            // nobody to fight: go drink at the Nexus, drifting around inside it
            let (nx, ny) = self.nexus;
            if t % 60 == 0 || self.wander == (0.0, 0.0) {
                let a = self.rng.f64() as f32 * std::f32::consts::TAU;
                let r = self.rng.f64() as f32 * 150.0;
                self.wander = (a.cos() * r, a.sin() * r);
            }
            let (gx, gy) = (nx + self.wander.0 - x, ny + self.wander.1 - y);
            if gx * gx + gy * gy > 20.0 * 20.0 {
                self.set_dir(gx, gy);
            } else {
                self.set_dir(0.0, 0.0);
            }
            return;
        };

        let (dx, dy) = (o.x - x, o.y - y);
        let d = (dx * dx + dy * dy).sqrt().max(1.0);
        let (ux, uy) = (dx / d, dy / d);

        // Skill (0..1) sets how well a duelist plays: aim, fire rate, footwork,
        // and how often it remembers to defend itself. Low skill is beatable.
        let sk = self.skill;
        let roll = |rng: &mut SplitMix64| rng.f64() as f32;

        // defensive spells: considered every ~2 s, and only sometimes used
        if t >= self.next_defend {
            self.next_defend = t + 40 + self.rng.below(20);
            if hp < 0.2 && t >= self.rdy[3] && self.mana >= 5 && roll(&mut self.rng) < sk * 0.8 {
                let open: Vec<u8> = (1..4u8).filter(|&p| p != self.layer && self.level >= PLANE_LEVEL[p as usize]).collect();
                if !open.is_empty() {
                    let p = open[self.rng.below(open.len() as u32) as usize];
                    return self.blink(p);
                }
            }
            if hp < 0.45 && t >= self.rdy[1] && self.mana >= 8 && d < 150.0 && roll(&mut self.rng) < sk * 0.6 {
                self.send(CMsg::Ward { x: x + ux * 35.0, y: y + uy * 35.0 });
            } else if hp < 0.35 && t >= self.rdy[2] && self.mana >= 6 && roll(&mut self.rng) < sk * 0.6 {
                let s = if self.rng.below(2) == 0 { 1.0 } else { -1.0 };
                self.send(CMsg::Decoy { x: x - uy * 100.0 * s, y: y + ux * 100.0 * s });
            }
        }

        // footwork: hold a fighting distance; better duelists strafe harder
        // (weaker duelists often plant their feet to cast, and strafe lazily when they do move)
        if t >= self.strafe_until {
            self.strafe = if roll(&mut self.rng) < 0.6 - 0.5 * sk { 0.0 } else if self.rng.below(2) == 0 { 1.0 } else { -1.0 };
            self.strafe_until = t + 15 + self.rng.below((30.0 + 40.0 * (1.0 - sk)) as u32);
        }
        let want = if hp < 0.4 && sk > 0.5 { 130.0 } else { 85.0 };
        let radial = if d > want + 15.0 { 1.0 } else if d < want - 15.0 { -1.0 } else { 0.0 };
        let side = self.strafe * (0.1 + 0.8 * sk * sk);
        let (mx, my) = (ux * radial - uy * side, uy * radial + ux * side);
        self.set_dir(mx, my);

        // bolts: slower and sloppier at low skill, and only good ones lead the target
        self.status = if self.mana < 2 { 5 } else if d >= 190.0 { 6 } else { 7 };
        if t >= self.next_bolt && t >= self.rdy[0] && self.mana >= 2 && d < 190.0 {
            self.bolts_sent += 1;
            self.next_bolt = t + (30.0 - 20.0 * sk) as u32 + self.rng.below(10);
            let lead = if roll(&mut self.rng) < sk { d / BOLT_SPEED } else { 0.0 };
            let err = (0.06 + 0.9 * (1.0 - sk)) * (roll(&mut self.rng) - 0.5);
            let (ax, ay) = (o.x + o.vx * lead - x, o.y + o.vy * lead - y);
            let a = ay.atan2(ax) + err;
            self.send(CMsg::Bolt { x: x + a.cos() * 100.0, y: y + a.sin() * 100.0 });
        }
    }
}

fn d2(ax: f32, ay: f32, bx: f32, by: f32) -> f32 {
    (ax - bx).powi(2) + (ay - by).powi(2)
}

fn main() {
    let host = arg("--host").unwrap_or_else(|| "127.0.0.1".into());
    let port: u16 = arg("--port").and_then(|s| s.parse().ok()).unwrap_or(7100);
    let count: usize = arg("--count").and_then(|s| s.parse().ok()).unwrap_or(150);
    let skill: f32 = arg("--skill").and_then(|s| s.parse().ok()).unwrap_or(0.35f32).clamp(0.0, 1.0);
    let seed = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(7);
    let mut rng = SplitMix64(seed);
    let spawn = |i: usize, rng: &mut SplitMix64| {
        let name = format!("{}{}", NAMES[(i + rng.below(NAMES.len() as u32) as usize) % NAMES.len()], rng.below(90) + 10);
        Duelist::new(&host, port + (i % 16) as u16, name, rng.next_u64(), skill)
    };
    let mut duelists: Vec<Duelist> = (0..count).filter_map(|i| spawn(i, &mut rng).ok()).collect();
    eprintln!("ley-duelist: {} duelists -> {host}:{port}.. (skill {skill})", duelists.len());
    let mut scratch = vec![0u8; 2048];
    const STATUS: [&str; 8] = ["joining", "?", "wisp", "off-plane idle", "no target", "no mana", "target far", "fighting"];
    let mut last = std::time::Instant::now();
    loop {
        if last.elapsed() >= Duration::from_secs(10) {
            last = std::time::Instant::now();
            let mut n = [0usize; 8];
            for d in &duelists {
                n[d.status.min(7)] += 1;
            }
            let bolts: u32 = duelists.iter_mut().map(|d| std::mem::take(&mut d.bolts_sent)).sum();
            let parts: Vec<String> = (0..8).filter(|&i| n[i] > 0).map(|i| format!("{} {}", STATUS[i], n[i])).collect();
            eprintln!("status: {} | bolts/10s {bolts}", parts.join(", "));
        }
        for i in 0..duelists.len() {
            if !duelists[i].pump(&mut scratch) {
                // dropped: come back as a fresh wizard
                if let Ok(d) = spawn(i, &mut rng) {
                    duelists[i] = d;
                }
            }
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}
