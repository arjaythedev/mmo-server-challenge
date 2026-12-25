use crate::trace::{cpu, us};
use std::cell::RefCell;
use std::io::{BufWriter, Write};
use std::os::unix::thread::JoinHandleExt;
use std::path::PathBuf;
use std::sync::atomic::Ordering::Relaxed;
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

thread_local! {
    static CALLS: RefCell<Vec<Call>> = const { RefCell::new(Vec::new()) };
}

struct Call {
    kind: &'static str,
    start: u64,
    end: u64,
    cpu: u64,
}

pub struct Probe(Instant, u64);

impl Probe {
    pub fn start() -> Self {
        Self(Instant::now(), cpu())
    }

    pub fn finish(self, kind: &'static str) {
        let end = Instant::now();
        if end.duration_since(self.0) >= Duration::from_millis(1) {
            let call = Call {
                kind,
                start: us(self.0),
                end: us(end),
                cpu: cpu().saturating_sub(self.1),
            };
            CALLS.with_borrow_mut(|calls| {
                if calls.len() < 32_768 {
                    calls.push(call);
                }
            });
        }
    }
}

pub fn write(worker: usize, dir: &std::path::Path) {
    let mut out = BufWriter::new(std::fs::File::create(dir.join(format!("calls-{worker}.csv"))).unwrap());
    writeln!(out, "call,start,end,cpu").unwrap();
    CALLS.with_borrow(|calls| {
        for c in calls {
            writeln!(out, "{},{},{},{}", c.kind, c.start, c.end, c.cpu).unwrap();
        }
    });
    out.flush().unwrap();
}

pub fn monitor(handles: &[JoinHandle<()>]) -> JoinHandle<()> {
    assert!(handles.len() <= 16, "local scheduler traces support up to 16 workers");
    let ports: Vec<_> = handles
        .iter()
        .map(|h| unsafe { libc::pthread_mach_thread_np(h.as_pthread_t() as libc::pthread_t) })
        .collect();
    thread::spawn(move || {
        let Some(dir) = std::env::var_os("FOURWINDS_TRACE_DIR").map(PathBuf::from) else {
            return;
        };
        let mut rows = Vec::with_capacity(65_536);
        while !crate::saves::STOP.load(Relaxed) && rows.len() < rows.capacity() {
            let mut states = [0i32; 16];
            let start = us(Instant::now());
            for (&port, state) in ports.iter().zip(&mut states) {
                let mut info = std::mem::MaybeUninit::<libc::thread_basic_info>::uninit();
                let mut count = libc::THREAD_BASIC_INFO_COUNT;
                let rc = unsafe {
                    libc::thread_info(
                        port,
                        libc::THREAD_BASIC_INFO as libc::thread_flavor_t,
                        info.as_mut_ptr().cast(),
                        &mut count,
                    )
                };
                if rc == libc::KERN_SUCCESS && count == libc::THREAD_BASIC_INFO_COUNT {
                    *state = unsafe { info.assume_init() }.run_state;
                }
            }
            rows.push((start, us(Instant::now()), states));
            thread::sleep(Duration::from_millis(2));
        }
        let mut out = BufWriter::new(std::fs::File::create(dir.join("scheduler.csv")).unwrap());
        write!(out, "start,end").unwrap();
        for worker in 0..ports.len() {
            write!(out, ",w{worker}").unwrap();
        }
        writeln!(out).unwrap();
        for (start, end, states) in rows {
            write!(out, "{start},{end}").unwrap();
            for state in &states[..ports.len()] {
                write!(out, ",{state}").unwrap();
            }
            writeln!(out).unwrap();
        }
        out.flush().unwrap();
    })
}
