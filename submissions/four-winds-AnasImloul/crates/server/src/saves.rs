use crate::{game::Profile, post::Vault, table::table};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{self, ErrorKind, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::os::unix::io::AsRawFd;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub static STOP: AtomicBool = AtomicBool::new(false);

extern "C" fn stop(_: libc::c_int) {
    STOP.store(true, Relaxed);
}

pub fn install_stop() {
    unsafe {
        libc::signal(libc::SIGTERM, stop as *const () as libc::sighandler_t);
        libc::signal(libc::SIGINT, stop as *const () as libc::sighandler_t);
    }
}

pub fn directory(dev: bool) -> Option<PathBuf> {
    std::env::var_os("FOURWINDS_SAVE_DIR")
        .map(|root| PathBuf::from(root).join(if dev { "dev" } else { "live" }))
        .or_else(|| dev.then(|| PathBuf::from(".fourwinds-dev")))
}

pub fn identity() -> (u64, u64) {
    loop {
        let mut ids = [0u64; 2];
        if unsafe { libc::getentropy(ids.as_mut_ptr().cast(), 16) } != 0 {
            panic!("system randomness unavailable: {}", io::Error::last_os_error());
        }
        if !ids.contains(&0) && ids[0] != ids[1] {
            return (ids[0], ids[1]);
        }
    }
}

const PARTS: usize = 16;

#[derive(Clone, Serialize, Deserialize)]
struct Record {
    updated: u64,
    profile: Profile,
}

#[derive(Serialize, Deserialize)]
struct Snapshot {
    version: u8,
    profiles: Vec<Record>,
}

fn read(path: &Path) -> io::Result<Snapshot> {
    let data: Snapshot = serde_json::from_slice(&fs::read(path)?)?;
    let t = table();
    if data.version != 1 {
        return Err(io::Error::new(ErrorKind::Unsupported, "unknown profile snapshot version"));
    }
    if data.profiles.iter().any(|record| {
        let p = &record.profile;
        p.token == 0
            || p.owner == 0
            || p.clan >= 4
            || p.outfit as usize >= t.outfits.len()
            || (p.pet != crate::game::NO_PET && p.pet as usize >= t.pets.len())
            || p.quests
                .iter()
                .any(|q| q.kind as usize >= t.quests.kinds.len() || q.state > crate::game::QS_HANDED)
    }) {
        return Err(io::Error::new(ErrorKind::InvalidData, "invalid profile snapshot"));
    }
    Ok(data)
}

#[derive(Default)]
struct Pending {
    changes: HashMap<u64, Option<Profile>>,
    urgent: bool,
    closing: bool,
}

pub struct Saves {
    pending: Arc<Mutex<Pending>>,
    writer: Mutex<Option<JoinHandle<io::Result<()>>>>,
    wake: thread::Thread,
}

impl Saves {
    pub fn start(dir: PathBuf, vault: &Vault) -> io::Result<Self> {
        fs::DirBuilder::new().recursive(true).mode(0o700).create(&dir)?;
        let lock = File::open(&dir)?;
        if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
            return Err(io::Error::last_os_error());
        }
        let mut parts: [HashMap<u64, Record>; PARTS] = Default::default();
        for (i, part) in parts.iter_mut().enumerate() {
            for record in load(&dir.join(format!("profiles-{i:02}")))?.profiles {
                let key = record.profile.token;
                if key as usize % PARTS != i || part.insert(key, record).is_some() {
                    return Err(io::Error::new(ErrorKind::InvalidData, "misplaced or duplicate profile"));
                }
            }
        }
        let mut ordered: Vec<_> = parts.iter().flat_map(|part| part.values()).collect();
        ordered.sort_unstable_by_key(|r| r.updated);
        eprintln!("loaded {} profiles from {}", ordered.len(), dir.display());
        vault.restore(ordered.into_iter().map(|r| r.profile.clone()));
        let pending = Arc::new(Mutex::new(Pending::default()));
        let queue = pending.clone();
        let writer = thread::Builder::new().name("profile-saves".into()).spawn(move || {
            let mut deadline = Instant::now() + Duration::from_secs(30);
            let mut dirty = [false; PARTS];
            loop {
                thread::park_timeout(deadline.saturating_duration_since(Instant::now()));
                // Only the swap takes the queue lock. All filesystem work is private to this thread.
                #[cfg(feature = "tick-trace")]
                let begin = Instant::now();
                let batch = std::mem::take(&mut *queue.lock().unwrap());
                let updated = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64;
                for (token, change) in batch.changes {
                    let i = token as usize % PARTS;
                    dirty[i] = true;
                    if let Some(profile) = change {
                        parts[i].insert(token, Record { updated, profile });
                    } else {
                        parts[i].remove(&token);
                    }
                }
                let mut failed = None;
                let mut written = 0;
                for (i, pending) in dirty.iter_mut().enumerate() {
                    if !*pending {
                        continue;
                    }
                    match checkpoint(&dir.join(format!("profiles-{i:02}")), &lock, &parts[i]) {
                        Ok(()) => {
                            *pending = false;
                            written += 1;
                        }
                        Err(e) => {
                            eprintln!("saving profile partition {i} failed: {e}");
                            failed = Some(e);
                        }
                    }
                }
                #[cfg(feature = "tick-trace")]
                if written > 0 || failed.is_some() {
                    eprintln!("trace-save {} {} {}", crate::trace::us(begin), crate::trace::us(Instant::now()), written);
                }
                if written > 0 {
                    eprintln!("checkpointed {written} profile partitions");
                }
                if batch.closing {
                    return failed.map_or(Ok(()), Err);
                }
                deadline = Instant::now() + Duration::from_secs(if failed.is_some() { 2 } else { 30 });
                thread::sleep(Duration::from_millis(500));
            }
        })?;
        install_stop();
        Ok(Self {
            pending,
            wake: writer.thread().clone(),
            writer: Mutex::new(Some(writer)),
        })
    }

    pub fn update(&self, token: u64, change: Option<Profile>, urgent: bool) {
        let mut pending = self.pending.lock().unwrap();
        pending.changes.insert(token, change);
        if urgent && !pending.urgent {
            pending.urgent = true;
            self.wake.unpark();
        }
    }

    pub fn finish(&self) -> io::Result<()> {
        self.pending.lock().unwrap().closing = true;
        self.wake.unpark();
        self.writer.lock().unwrap().take().unwrap().join().expect("profile writer panicked")
    }
}

fn load(base: &Path) -> io::Result<Snapshot> {
    let current = base.with_extension("json");
    let backup = base.with_extension("bak");
    match read(&current) {
        Ok(data) => Ok(data),
        Err(e) if e.kind() == ErrorKind::NotFound && !backup.try_exists()? => Ok(Snapshot {
            version: 1,
            profiles: vec![],
        }),
        Err(e) if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::InvalidData | ErrorKind::UnexpectedEof) => {
            let recovered = read(&backup)?;
            eprintln!("recovering {current:?} from backup: {e}");
            if current.try_exists()? {
                fs::rename(&current, base.with_extension("bad"))?;
            }
            fs::copy(&backup, &current)?;
            Ok(recovered)
        }
        Err(e) => Err(e),
    }
}

fn checkpoint(base: &Path, lock: &File, profiles: &HashMap<u64, Record>) -> io::Result<()> {
    let current = base.with_extension("json");
    let temp = base.with_extension("tmp");
    let data = Snapshot {
        version: 1,
        profiles: profiles.values().cloned().collect(),
    };
    let mut f = OpenOptions::new().create(true).write(true).truncate(true).mode(0o600).open(&temp)?;
    f.write_all(&serde_json::to_vec(&data)?)?;
    f.sync_all()?;
    if current.try_exists()? {
        let backup = base.with_extension("bak");
        let staging = base.with_extension("previous");
        if staging.try_exists()? {
            fs::remove_file(&staging)?;
        }
        fs::hard_link(&current, &staging)?;
        fs::rename(staging, backup)?;
    }
    fs::rename(temp, current)?;
    lock.sync_all()
}
