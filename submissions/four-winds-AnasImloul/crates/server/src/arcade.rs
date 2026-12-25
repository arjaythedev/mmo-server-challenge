mod boards;
mod drums;
mod goals;
mod replay;

pub use goals::Goals;

use crate::game::*;
use crate::world::Name;
use boards::{Boards, Entry};
use std::collections::HashMap;
use std::sync::{
    atomic::{AtomicBool, AtomicUsize, Ordering},
    mpsc::{sync_channel, SyncSender},
    Arc, Mutex, OnceLock,
};
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use tide::proto::{Put, Rd};

pub struct Request {
    pub owner: u64,
    pub worker: usize,
    pub slot: u32,
    pub id: u32,
    pub token: u64,
    pub clan: u8,
    pub name: Name,
    pub at: Instant,
    pub body: Vec<u8>,
}

pub struct Reply {
    pub progress: Option<(u32, u8, u32)>,
    pub slot: u32,
    pub id: u32,
    pub token: u64,
    pub body: Vec<u8>,
}

#[derive(Default)]
struct Inbox {
    ready: AtomicBool,
    outstanding: AtomicUsize,
    replies: Mutex<Vec<Reply>>,
}

pub struct Arcade {
    tx: SyncSender<Option<Request>>,
    thread: Mutex<Option<std::thread::JoinHandle<()>>>,
    inboxes: Arc<Vec<Inbox>>,
}

pub static SERVICE: OnceLock<Arcade> = OnceLock::new();

impl Arcade {
    pub fn new(workers: usize, dev: bool) -> Self {
        let (tx, rx) = sync_channel::<Option<Request>>(256);
        let inboxes = Arc::new((0..workers).map(|_| Inbox::default()).collect::<Vec<_>>());
        let targets = inboxes.clone();
        let thread = std::thread::spawn(move || {
            let override_path = std::env::var_os("FOURWINDS_ARCADE_FILE").map(std::path::PathBuf::from);
            let dir = crate::saves::directory(dev);
            let enabled = override_path.is_some() || dir.is_some();
            let legacy = std::path::PathBuf::from(if dev { ".drums-dev.json" } else { ".drums.json" });
            let path = override_path.unwrap_or_else(|| dir.unwrap_or_default().join("drums.json"));
            let paths = [
                path.clone(),
                path.with_extension("shuriken.json"),
                path.with_extension("bamboo.json"),
                path.with_extension("koi.json"),
                path.with_extension("leap.json"),
            ];
            let mut standings = paths.each_ref().map(|p| {
                if !enabled {
                    return Boards::default();
                }
                if !p.exists() && dev && std::env::var_os("FOURWINDS_SAVE_DIR").is_none()
                    && std::env::var_os("FOURWINDS_ARCADE_FILE").is_none() {
                    let old = if p == &path { legacy.clone() } else { legacy.with_extension(p.extension().unwrap()) };
                    return Boards::load(&old);
                }
                Boards::load(p)
            });
            let mut state = State {
                next: SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().subsec_nanos(),
                ..State::default()
            };
            while let Ok(Some(req)) = rx.recv() {
                let mut body = Vec::new();
                let mut r = Rd::new(&req.body);
                let tag = r.u8().unwrap();
                let op = tag % 4;
                let index = (tag / 4) as usize;
                let boards = &mut standings[index];
                let path = &paths[index];
                body.u8(tag).u32(r.u32().unwrap());
                let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
                let day = now.as_secs() / 86400;
                boards.rotate(day);
                let mut progress = None;
                let mut dirty = false;
                match state.handle(&req, op, r, boards, &mut dirty) {
                    Ok(value) => {
                        body.u8(0).u32(value);
                        if op != 0 {
                            progress = Some((day as u32, index as u8, value));
                            boards.write(&mut body, req.owner);
                        }
                    }
                    Err(reason) => {
                        body.u8(reason);
                    }
                }
                let inbox = &targets[req.worker];
                {
                    let mut replies = inbox.replies.lock().unwrap();
                    replies.push(Reply { progress, slot: req.slot, id: req.id, token: req.token, body });
                    inbox.ready.store(true, Ordering::Release);
                }
                if enabled && dirty {
                    if let Err(e) = boards.save(path) {
                        eprintln!("saving arcade boards: {e}");
                    }
                }
            }
        });
        Self { tx, inboxes, thread: Mutex::new(Some(thread)) }
    }

    pub fn finish(&self) {
        let _ = self.tx.send(None);
        self.thread.lock().unwrap().take().unwrap().join().expect("arcade thread panicked");
    }

    pub fn enqueue(&self, req: Request) -> bool {
        // Reserve reply space before validation so a verified award can never be dropped.
        let count = &self.inboxes[req.worker].outstanding;
        if count.fetch_update(Ordering::Relaxed, Ordering::Relaxed, |n| (n < 256).then_some(n + 1)).is_err() {
            return false;
        }
        if self.tx.try_send(Some(req)).is_err() {
            count.fetch_sub(1, Ordering::Relaxed);
            return false;
        }
        true
    }

    pub fn drain(&self, worker: usize) -> Vec<Reply> {
        let inbox = &self.inboxes[worker];
        if !inbox.ready.load(Ordering::Acquire) {
            return Vec::new();
        }
        let Ok(mut replies) = inbox.replies.try_lock() else { return Vec::new() };
        inbox.ready.store(false, Ordering::Release);
        inbox.outstanding.fetch_sub(replies.len(), Ordering::Relaxed);
        std::mem::take(&mut *replies)
    }
}

struct Run {
    game: u8,
    id: u32,
    player: u32,
    owner: u64,
    start: Instant,
}

#[derive(Default)]
struct State {
    runs: HashMap<u32, Run>,
    requests: HashMap<(u32, u8), Instant>,
    next: u32,
}

impl State {
    fn handle(&mut self, req: &Request, op: u8, mut r: Rd, boards: &mut Boards, dirty: &mut bool) -> Result<u32, u8> {
        if self.requests.get(&(req.slot, op)).is_some_and(|last| req.at.duration_since(*last).as_millis() < 400) {
            return Err(R_TOO_FAST);
        }
        self.requests.insert((req.slot, op), req.at);
        match op {
            0 if r.done() => {
                self.next = self.next.wrapping_add(0x9e3779b9);
                if self.next == 0 {
                    self.next = 0x9e3779b9;
                }
                let id = self.next;
                self.runs.insert(
                    req.slot,
                    Run { game: req.body[0] / 4, id, player: req.id, owner: req.token, start: req.at },
                );
                Ok(id)
            }
            1 => {
                let id = r.u32().ok_or(R_BAD_INPUT)?;
                let run = self.runs.get(&req.slot).ok_or(R_NOT_NOW)?;
                if run.game != req.body[0] / 4 || run.id != id || run.player != req.id || run.owner != req.token {
                    return Err(R_NOT_NOW);
                }
                let elapsed = req.at.duration_since(run.start).as_millis();
                self.runs.remove(&req.slot);
                if !(31750..=45000).contains(&elapsed) {
                    return Err(R_NOT_NOW);
                }
                let score = replay::score(req.body[0] / 4, id, r.rest())?;
                let name = String::from_utf8_lossy(crate::board::name_str(&req.name)).into_owned();
                *dirty = boards.record(Entry { owner: req.owner, name, clan: req.clan, score });
                Ok(score)
            }
            2 if r.done() => Ok(0),
            _ => Err(R_BAD_INPUT),
        }
    }
}
