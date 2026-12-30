use crate::sending::fanout::SendTotals;
use std::fs::File;
use std::io::{BufWriter, Result, Write};
use std::time::{Duration, Instant};

#[derive(Clone, Copy)]
pub enum Step {
    Late,
    Inputs,
    Walk,
    Fight,
    Upkeep,
    Feed,
    Sort,
    Messages,
    Food,
    Sending,
}

const STEP_NAMES: [&str; 10] = [
    "late", "inputs", "walk", "fight", "upkeep", "feed", "sort", "messages", "food", "sending",
];

pub struct StepTimer {
    last_finish: Instant,
    durations: [Duration; STEP_NAMES.len()],
    log: Option<BufWriter<File>>,
}

impl StepTimer {
    pub fn new(log_path: Option<String>) -> StepTimer {
        StepTimer {
            last_finish: Instant::now(),
            durations: Default::default(),
            log: log_path.map(|path| create_log(&path).unwrap_or_else(|e| panic!("cannot write {path}: {e}"))),
        }
    }

    pub fn begin(&mut self, late: Duration) {
        self.durations = Default::default();
        self.durations[Step::Late as usize] = late;
        self.last_finish = Instant::now();
    }

    pub fn finish(&mut self, step: Step) {
        let now = Instant::now();
        self.durations[step as usize] += now - self.last_finish;
        self.last_finish = now;
    }

    pub fn rules(&self) -> Duration {
        self.durations[Step::Inputs as usize..Step::Sending as usize]
            .iter()
            .sum()
    }

    pub fn sending(&self) -> Duration {
        self.durations[Step::Sending as usize]
    }

    pub fn write_row(&mut self, tick: u32, players: usize, totals: &SendTotals, flush: bool) {
        if let Some(log) = &mut self.log {
            write_row(log, tick, players, &self.durations, totals).expect("cannot write the profile");
            if flush {
                log.flush().expect("cannot write the profile");
            }
        }
    }
}

fn create_log(path: &str) -> Result<BufWriter<File>> {
    let mut log = BufWriter::new(File::create(path)?);
    let steps = STEP_NAMES.join(",");
    writeln!(
        log,
        "tick,players,{steps},building_cpu,kernel_cpu,datagrams,bytes,failed"
    )?;
    Ok(log)
}

fn write_row(
    log: &mut impl Write,
    tick: u32,
    players: usize,
    durations: &[Duration],
    totals: &SendTotals,
) -> Result<()> {
    write!(log, "{tick},{players}")?;
    for duration in durations {
        write!(log, ",{}", duration.as_micros())?;
    }
    writeln!(
        log,
        ",{},{},{},{},{}",
        totals.building_nanos / 1000,
        totals.kernel_nanos / 1000,
        totals.datagrams,
        totals.bytes,
        totals.failed
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tick_adds_up_and_late_time_is_not_counted_as_work() {
        let mut timer = StepTimer::new(None);
        timer.begin(Duration::from_secs(9));
        std::thread::sleep(Duration::from_millis(4));
        timer.finish(Step::Walk);
        std::thread::sleep(Duration::from_millis(6));
        timer.finish(Step::Sending);
        assert!(timer.rules() >= Duration::from_millis(4) && timer.rules() < Duration::from_secs(9));
        assert!(timer.sending() >= Duration::from_millis(6) && timer.sending() < Duration::from_secs(9));
    }
}
