mod report;

use report::Report;
use std::hash::{BuildHasher, RandomState};
use std::str::FromStr;
use std::time::{Duration, Instant};
use ventborn_server::net::Net;
use ventborn_server::profile::{Step, StepTimer};
use ventborn_server::sending::{cores, fanout::Fanout};
use ventborn_server::world::World;

const TICK: Duration = Duration::from_millis(50);
const PORT_COUNT: u16 = 16;

fn main() {
    let port = number_setting("PORT", 7000u16);
    let workers = number_setting("WORKERS", available_cores());
    let hotspot_seed = number_setting("HOTSPOT_SEED", 1u64);
    rayon::ThreadPoolBuilder::new()
        .num_threads(workers)
        .thread_name(|i| format!("worker-{i}"))
        .start_handler(cores::pin_thread_to_core)
        .build_global()
        .expect("cannot start the worker threads");
    let game_seed = RandomState::new().hash_one(0);
    let mut world = World::new(hotspot_seed, game_seed);
    let net = Net::open(port, PORT_COUNT).expect("cannot open the UDP ports");
    println!(
        "Ventborn on UDP {port}-{} | {workers} worker threads | hotspot seed {hotspot_seed}",
        port + PORT_COUNT - 1
    );
    run(&mut world, &net);
}

fn available_cores() -> usize {
    std::thread::available_parallelism().map_or(4, |count| count.get())
}

fn number_setting<T: FromStr>(name: &str, default: T) -> T {
    match std::env::var(name) {
        Ok(value) => value
            .parse()
            .unwrap_or_else(|_| panic!("{name} is not a valid number: {value}")),
        Err(_) => default,
    }
}

fn run(world: &mut World, net: &Net) {
    let start = Instant::now();
    let mut timer = StepTimer::new(std::env::var("PROFILE").ok());
    let mut fanout = Fanout::new(net);
    let mut report = Report::default();
    loop {
        let due = start + TICK * (world.tick + 1);
        std::thread::sleep(due.saturating_duration_since(Instant::now()));
        timer.begin(due.elapsed());
        world.step(net, &mut timer);
        let totals = fanout.send_all(world.tick, &mut world.players, &world.crowd, net);
        timer.finish(Step::Sending);
        report.add_tick(&timer, totals);
        let is_report_due = world.tick.is_multiple_of(report::REPORT_EVERY);
        timer.write_row(world.tick, world.population(), &totals, is_report_due);
        if is_report_due {
            report.print_and_reset(world.tick, world.population(), net);
        }
    }
}
