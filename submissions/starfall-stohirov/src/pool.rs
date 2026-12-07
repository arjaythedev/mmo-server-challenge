//! A tiny fork-join pool for the per-tick fan-out: `run(f)` calls `f(i)` on
//! every worker i (the caller is worker 0) and returns when all are done.
//! Workers spin briefly for the next job, then park until the next tick.

use std::cell::UnsafeCell;
use std::sync::atomic::{AtomicUsize, Ordering::*};
use std::sync::{Arc, Mutex};
use std::thread::Thread;

type Job = *const (dyn Fn(usize) + Sync);

struct Shared {
    epoch: AtomicUsize,
    left: AtomicUsize,
    job: UnsafeCell<Option<Job>>,
    main: Mutex<Option<Thread>>,
}

// The job pointer is written by the caller before `epoch` is bumped (Release)
// and read by workers after they see the new epoch (Acquire); the caller
// waits until every worker is done before the closure can go away.
unsafe impl Sync for Shared {}
unsafe impl Send for Shared {}

pub struct Pool {
    n: usize,
    sh: Arc<Shared>,
    threads: Vec<Thread>,
}

impl Pool {
    pub fn new(n: usize, pin: bool) -> Pool {
        let n = n.max(1);
        let sh = Arc::new(Shared { epoch: AtomicUsize::new(0), left: AtomicUsize::new(0), job: UnsafeCell::new(None), main: Mutex::new(None) });
        let mut threads = Vec::new();
        for i in 1..n {
            let sh = sh.clone();
            let h = std::thread::Builder::new()
                .name(format!("fan-{i}"))
                .spawn(move || {
                    if pin {
                        pin_to(i);
                    }
                    let mut seen = 0usize;
                    loop {
                        let mut spins = 0u32;
                        let e = loop {
                            let e = sh.epoch.load(Acquire);
                            if e != seen {
                                break e;
                            }
                            spins += 1;
                            if spins < 20_000 {
                                std::hint::spin_loop();
                            } else {
                                std::thread::park();
                            }
                        };
                        seen = e;
                        let job = unsafe { (*sh.job.get()).unwrap() };
                        unsafe { (*job)(i) };
                        if sh.left.fetch_sub(1, AcqRel) == 1 {
                            if let Some(t) = sh.main.lock().unwrap().as_ref() {
                                t.unpark();
                            }
                        }
                    }
                })
                .expect("spawn worker");
            threads.push(h.thread().clone());
        }
        if pin {
            pin_to(0);
        }
        Pool { n, sh, threads }
    }

    pub fn size(&self) -> usize {
        self.n
    }

    pub fn run(&self, f: &(dyn Fn(usize) + Sync)) {
        if self.n == 1 {
            return f(0);
        }
        *self.sh.main.lock().unwrap() = Some(std::thread::current());
        // erase the lifetime: we don't return until every worker is done with it
        let job: Job = unsafe { std::mem::transmute::<&(dyn Fn(usize) + Sync), &'static (dyn Fn(usize) + Sync)>(f) };
        unsafe { *self.sh.job.get() = Some(job) };
        self.sh.left.store(self.n - 1, Release);
        self.sh.epoch.fetch_add(1, Release);
        for t in &self.threads {
            t.unpark();
        }
        f(0);
        let mut spins = 0u32;
        while self.sh.left.load(Acquire) != 0 {
            spins += 1;
            if spins < 50_000 {
                std::hint::spin_loop();
            } else {
                std::thread::park_timeout(std::time::Duration::from_micros(200));
            }
        }
    }
}

#[cfg(target_os = "linux")]
pub fn pin_to(cpu: usize) {
    unsafe {
        let n = libc::sysconf(libc::_SC_NPROCESSORS_ONLN).max(1) as usize;
        let mut set: libc::cpu_set_t = std::mem::zeroed();
        libc::CPU_SET(cpu % n, &mut set);
        libc::sched_setaffinity(0, std::mem::size_of::<libc::cpu_set_t>(), &set);
    }
}

#[cfg(not(target_os = "linux"))]
pub fn pin_to(_cpu: usize) {}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn runs_every_worker_each_time() {
        let p = Pool::new(4, false);
        for round in 0..200 {
            let hits = AtomicUsize::new(0);
            p.run(&|i| {
                assert!(i < 4);
                hits.fetch_add(1 << (i * 8), Relaxed);
            });
            assert_eq!(hits.load(Relaxed), 0x01010101, "round {round}");
        }
    }
}
