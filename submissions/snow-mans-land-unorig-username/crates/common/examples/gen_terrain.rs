//! Writes Tidepool's core terrain map (data/tidepool_terrain.txt) from the
//! shared geometry in crates/common/src/terrain.rs, after checking it passes
//! the map rules:
//!
//!   cargo run -p tide --example gen_terrain > data/tidepool_terrain.txt

fn main() {
    let m = tide::terrain::tidepool_map();
    match m.validate() {
        Ok(s) => eprintln!(
            "tidepool terrain: {} layers, {} cells, {:.2}% blocked, {} states, connected",
            s.layers,
            s.cells,
            100.0 * s.blocked_share(),
            s.states
        ),
        Err(e) => {
            eprintln!("invalid map: {}", e.join("; "));
            std::process::exit(1);
        }
    }
    print!("{}", m.to_text());
}
