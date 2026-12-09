//! Low-latency spin-then-park fork-join thread pool with Linux CPU pinning.
//!
//! `run(f)` executes `f(worker_idx)` across `0..n` (caller is worker 0) and
//! returns once every worker finishes. Workers spin briefly before parking to
//! avoid OS wake-up jitter on 20 Hz ticks.

use std::cell::UnsafeCell;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::*};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle, Thread};

type JobFn = *const (dyn Fn(usize) + Sync);

struct Shared {
    epoch: AtomicUsize,
    left: AtomicUsize,
    shutdown: AtomicBool,
    job: UnsafeCell<Option<JobFn>>,
    main: Mutex<Option<Thread>>,
}

// `job` is published before incrementing `epoch` (Release) and read by workers
// after observing the new `epoch` (Acquire); `run` blocks until `left == 0`,
// guaranteeing the closure outlives every worker invocation.
unsafe impl Sync for Shared {}
unsafe impl Send for Shared {}

pub struct Pool {
    n: usize,
    sh: Arc<Shared>,
    threads: Vec<Thread>,
    handles: Vec<JoinHandle<()>>,
}

impl Pool {
    pub fn new(n: usize, pin: bool) -> Self {
        let n = n.max(1);
        let sh = Arc::new(Shared {
            epoch: AtomicUsize::new(0),
            left: AtomicUsize::new(0),
            shutdown: AtomicBool::new(false),
            job: UnsafeCell::new(None),
            main: Mutex::new(None),
        });
        let mut threads = Vec::with_capacity(n - 1);
        let mut handles = Vec::with_capacity(n - 1);
        for i in 1..n {
            let sh = sh.clone();
            let h = thread::Builder::new()
                .name(format!("fan-{i}"))
                .spawn(move || {
                    if pin {
                        pin_to_cpu(i);
                    }
                    let mut seen = 0usize;
                    loop {
                        let mut spins = 0u32;
                        let e = loop {
                            let e = sh.epoch.load(Acquire);
                            if e != seen {
                                break e;
                            }
                            if sh.shutdown.load(Acquire) {
                                return;
                            }
                            spins += 1;
                            if spins < 1_000 {
                                std::hint::spin_loop();
                            } else {
                                thread::park();
                            }
                        };
                        seen = e;
                        if sh.shutdown.load(Acquire) {
                            return;
                        }
                        let job = unsafe { (*sh.job.get()).unwrap() };
                        unsafe { (*job)(i) };
                        if sh.left.fetch_sub(1, AcqRel) == 1 {
                            if let Some(t) = sh.main.lock().unwrap().as_ref() {
                                t.unpark();
                            }
                        }
                    }
                })
                .expect("spawn fan-out worker");
            threads.push(h.thread().clone());
            handles.push(h);
        }
        if pin {
            pin_to_cpu(0);
        }
        Pool { n, sh, threads, handles }
    }

    #[inline]
    pub fn size(&self) -> usize {
        self.n
    }

    pub fn run(&self, f: &(dyn Fn(usize) + Sync)) {
        if self.n == 1 {
            f(0);
            return;
        }
        *self.sh.main.lock().unwrap() = Some(thread::current());
        let job: JobFn = unsafe { std::mem::transmute::<&(dyn Fn(usize) + Sync), &'static (dyn Fn(usize) + Sync)>(f) };
        unsafe { *self.sh.job.get() = Some(job) };
        self.sh.left.store(self.n - 1, Release);
        self.sh.epoch.fetch_add(1, AcqRel);
        for t in &self.threads {
            t.unpark();
        }
        f(0);
        let mut spins = 0u32;
        while self.sh.left.load(Acquire) != 0 {
            spins += 1;
            if spins < 1_000 {
                std::hint::spin_loop();
            } else {
                thread::park();
            }
        }
        unsafe { *self.sh.job.get() = None };
    }
}

impl Drop for Pool {
    fn drop(&mut self) {
        self.sh.shutdown.store(true, Release);
        self.sh.epoch.fetch_add(1, AcqRel);
        for t in &self.threads {
            t.unpark();
        }
        for h in self.handles.drain(..) {
            let _ = h.join();
        }
    }
}

#[cfg(target_os = "linux")]
pub fn pin_to_cpu(cpu: usize) {
    unsafe {
        let mut set: libc::cpu_set_t = std::mem::zeroed();
        libc::CPU_ZERO(&mut set);
        libc::CPU_SET(cpu % 1024, &mut set);
        libc::sched_setaffinity(0, std::mem::size_of::<libc::cpu_set_t>(), &set);
    }
}

#[cfg(not(target_os = "linux"))]
pub fn pin_to_cpu(_cpu: usize) {}
