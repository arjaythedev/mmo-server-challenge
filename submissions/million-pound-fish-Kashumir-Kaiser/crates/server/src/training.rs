//! Development-only normal-exit hook for compiler/post-link profile collection.
//! A signal handler performs only a lock-free atomic store; the simulation
//! observes it at a tick boundary. No change to default signal behavior.
use std::sync::atomic::{AtomicBool,Ordering};

static STOP: AtomicBool = AtomicBool::new(false);

#[cfg(target_os = "linux")]
extern "C" fn request_stop(_: libc::c_int) {
    STOP.store(true,Ordering::Relaxed);
}

pub fn init() {
    if std::env::var("TIDE_PGO_TRAIN").as_deref() != Ok("1") { return; }
    #[cfg(not(target_os = "linux"))]
    panic!("PGO training requires Linux");
    #[cfg(target_os = "linux")]
    unsafe {
        // Install before any workers start. The handler never allocates,
        // logs, locks, invokes Rust unwinding or calls other functions.
        let mut action: libc::sigaction = std::mem::zeroed();
        action.sa_sigaction = request_stop as *const () as usize;
        action.sa_flags = libc::SA_RESTART;
        libc::sigemptyset(&mut action.sa_mask);
        assert_eq!(libc::sigaction(libc::SIGTERM,&action,std::ptr::null_mut()),0,
            "cannot install profiling shutdown handler: {}",std::io::Error::last_os_error());
        eprintln!("Profiling training: normal exit on SIGTERM at tick boundary");
    }
}

#[inline]
pub fn requested() -> bool {
    STOP.load(Ordering::Relaxed)
}
