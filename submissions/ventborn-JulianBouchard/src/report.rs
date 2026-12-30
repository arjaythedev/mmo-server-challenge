use std::sync::atomic::Ordering::Relaxed;
use std::time::Duration;
use ventborn_server::net::Net;
use ventborn_server::profile::StepTimer;
use ventborn_server::sending::fanout::SendTotals;

pub const REPORT_EVERY: u32 = 100;
const TICKS_PER_SECOND: f64 = 20.0;

#[derive(Default)]
pub struct Report {
    rules: Duration,
    sending: Duration,
    slowest_tick: Duration,
    totals: SendTotals,
    received_before: u64,
}

impl Report {
    pub fn add_tick(&mut self, timer: &StepTimer, totals: SendTotals) {
        self.rules += timer.rules();
        self.sending += timer.sending();
        self.slowest_tick = self.slowest_tick.max(timer.rules() + timer.sending());
        self.totals += totals;
    }

    pub fn print_and_reset(&mut self, tick: u32, players: usize, net: &Net) {
        let received = net.datagrams_received.load(Relaxed);
        if players > 0 {
            self.print(tick, players, received - self.received_before);
        }
        *self = Report {
            received_before: received,
            ..Report::default()
        };
    }

    fn print(&self, tick: u32, players: usize, datagrams_received: u64) {
        let seconds = REPORT_EVERY as f64 / TICKS_PER_SECOND;
        let per_player_second = |total: u64| total as f64 / players as f64 / seconds;
        let kilobytes = |bytes: u64| per_player_second(bytes) / 1000.0;
        let average_ms = |total: Duration| milliseconds(total) / REPORT_EVERY as f64;
        println!(
            "tick {tick} | {players} players | rules {:.2} ms | sending {:.2} ms | slowest tick {:.1} ms \
             | per player per second: {:.1} KB and {:.0} datagrams sent, {:.1} datagrams received, \
             {:.1} KB new and {:.1} KB repeated reliable data | {} failed sends",
            average_ms(self.rules),
            average_ms(self.sending),
            milliseconds(self.slowest_tick),
            kilobytes(self.totals.bytes),
            per_player_second(self.totals.datagrams),
            per_player_second(datagrams_received),
            kilobytes(self.totals.new_reliable_bytes),
            kilobytes(self.totals.repeated_reliable_bytes),
            self.totals.failed,
        );
    }
}

fn milliseconds(duration: Duration) -> f64 {
    duration.as_secs_f64() * 1000.0
}
