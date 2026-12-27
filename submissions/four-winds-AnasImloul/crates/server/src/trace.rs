use std::io::{BufWriter, Write};
use std::sync::LazyLock;
use std::time::Instant;

static ORIGIN: LazyLock<Instant> = LazyLock::new(Instant::now);

pub fn init() {
    LazyLock::force(&ORIGIN);
    eprintln!("tick-trace enabled");
}

pub fn us(t: Instant) -> u64 {
    t.duration_since(*ORIGIN).as_micros() as u64
}

pub(super) fn cpu() -> u64 {
    let mut ts = libc::timespec { tv_sec: 0, tv_nsec: 0 };
    let rc = unsafe { libc::clock_gettime(libc::CLOCK_THREAD_CPUTIME_ID, &mut ts) };
    assert_eq!(rc, 0);
    ts.tv_sec as u64 * 1_000_000 + ts.tv_nsec as u64 / 1000
}

#[derive(Default)]
pub struct Tick {
    pub receive: u64,
    pub simulation: u64,
    pub borrowed: u64,
    pub spin: u64,
    pub view: u64,
    pub send: u64,
    pub cpu_a: u64,
    pub cpu_c: u64,
    pub enter_b: u64,
    pub leave_b: u64,
}

impl Tick {
    pub fn begin(&mut self) {
        *self = Self { cpu_a: cpu(), ..Self::default() };
    }

    pub fn end_a(&mut self) {
        self.cpu_a = cpu().saturating_sub(self.cpu_a);
    }

    pub fn begin_c(&mut self) {
        self.cpu_c = cpu();
    }

    pub fn row(&self, tick: u32, due: Instant, a: Instant, end_a: Instant, c: Instant, done: Instant) -> [u64; 17] {
        let start = us(a);
        let end = us(end_a);
        [
            tick as u64, us(due), start - us(due), end - start, self.receive, self.simulation,
            self.cpu_a, self.enter_b - end, self.leave_b - self.enter_b, us(c) - self.leave_b,
            us(done) - us(c), self.view, self.send, self.borrowed, self.spin,
            cpu().saturating_sub(self.cpu_c), us(done) - us(due),
        ]
    }
}

pub fn write(worker: usize, rows: &[[u64; 17]]) {
    let Some(dir) = std::env::var_os("FOURWINDS_TRACE_DIR") else { return };
    #[cfg(all(feature = "scheduler-trace", target_os = "macos"))]
    crate::scheduler::write(worker, std::path::Path::new(&dir));
    let path = std::path::Path::new(&dir).join(format!("worker-{worker}.csv"));
    let mut out = BufWriter::new(std::fs::File::create(path).unwrap());
    writeln!(out, "tick,due,wake,a,receive,simulation,cpu_a,wait_a,leader,wait_b,c,view,send,borrowed,spin,cpu_c,done").unwrap();
    for row in rows {
        for (i, value) in row.iter().enumerate() {
            if i > 0 { write!(out, ",").unwrap(); }
            write!(out, "{value}").unwrap();
        }
        writeln!(out).unwrap();
    }
    out.flush().unwrap();
}
