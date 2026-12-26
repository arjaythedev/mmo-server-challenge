//! Solid cells of the client's city (`data/city.txt`, exported by `web/test/city.mjs`): where nobody spawns and
//! no opportunity is placed. Movement never uses this; the server's map stays open.

use std::sync::OnceLock;

pub const N: usize = 400;
pub const CELL: f32 = 25.0;

pub struct City {
    solid: Vec<u8>,
}

impl City {
    pub fn empty() -> Self {
        City { solid: vec![0; N * N] }
    }

    pub fn parse(text: &str) -> Result<City, String> {
        let rows: Vec<&str> = text.lines().collect();
        if rows.len() != N || rows.iter().any(|r| r.len() != N || r.bytes().any(|b| b != b'0' && b != b'1')) {
            return Err(format!("need {N} rows of {N} '0'/'1' characters"));
        }
        Ok(City { solid: rows.iter().flat_map(|r| r.bytes().map(|b| b - b'0')).collect() })
    }

    pub fn solid_at(&self, x: f32, y: f32) -> bool {
        let c = |v: f32| ((v / CELL).floor().max(0.0) as usize).min(N - 1);
        self.solid[c(y) * N + c(x)] != 0
    }

    pub fn solid_share(&self) -> f64 {
        self.solid.iter().filter(|&&s| s != 0).count() as f64 / (N * N) as f64
    }
}

static CITY: OnceLock<City> = OnceLock::new();

/// Loads `path`; a missing file means no solid cells.
pub fn init(path: &str) -> Result<&'static City, String> {
    let c = match std::fs::read_to_string(path) {
        Ok(t) => City::parse(&t).map_err(|e| format!("{path}: {e}"))?,
        Err(_) => City::empty(),
    };
    Ok(CITY.get_or_init(|| c))
}

pub fn city() -> &'static City {
    CITY.get_or_init(City::empty)
}
