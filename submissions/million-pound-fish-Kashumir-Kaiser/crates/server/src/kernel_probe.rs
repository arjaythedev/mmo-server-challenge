//! Opt-in, non-networked research probe using the release binary's actual
//! visibility dispatch. No startup, tick, account or gameplay state is created.
use crate::kernels::{Dispatch, WIDE_LANES};
use std::{hint::black_box, time::Instant};

struct Block {
    xs: [f32; WIDE_LANES],
    ys: [f32; WIDE_LANES],
    n: usize,
    r2: f32,
}

fn blocks(span: f32, width: usize) -> Vec<Block> {
    let mut rng = tide::rng::SplitMix64(0x7b19);
    (0..2048).map(|j| {
        let mut xs = [0.; WIDE_LANES];
        let mut ys = [0.; WIDE_LANES];
        for i in 0..width {
            xs[i] = 5000. + (rng.f64() as f32 - 0.5) * span;
            ys[i] = 5000. + (rng.f64() as f32 - 0.5) * span;
        }
        // Include exact radius cutoffs and adjacent f32 values.
        if j % 7 == 0 {
            let cutoff: f32 = 5000. + [50., 150., 155.][j % 3];
            xs[0] = f32::from_bits(match j % 5 {
                0 => cutoff.to_bits() - 1, 1 => cutoff.to_bits() + 1,
                _ => cutoff.to_bits(),
            });
            ys[0] = 5000.;
        }
        Block { xs, ys, n: if j % 4 == 0 { 1 + j % width } else { width },
                r2: if j % 4 == 0 { 24025. } else { 2500. } }
    }).collect()
}

#[inline]
fn masks(k: Dispatch, block: &Block, width: usize) -> (u64, u64) {
    if width == 16 {
        let (a,b) = k.masks(&block.xs[..block.n], &block.ys[..block.n], 5000., 5000., block.r2);
        (a as u64,b as u64)
    } else {
        k.masks_wide(&block.xs[..block.n], &block.ys[..block.n], 5000., 5000., block.r2)
    }
}

fn checksum(k: Dispatch, input: &[Block], width: usize, passes: usize) -> u64 {
    let mut sum = 0u64;
    for _ in 0..passes {
        for block in black_box(input) {
            let (a,b) = masks(black_box(k),block,width);
            sum = sum.wrapping_add(a).wrapping_add(b.rotate_left(17));
        }
    }
    black_box(sum)
}

pub fn run(width: usize, rounds: usize, passes: usize) {
    assert!([16,32,64].contains(&width), "probe width must be 16, 32 or 64");
    assert!((3..=31).contains(&rounds) && (1..=256).contains(&passes), "invalid probe size");
    let scenes = [("sparse",blocks(1000.,width)),("dense",blocks(110.,width))];
    let kernels: Vec<_> = ["scalar","avx2","avx2-asm","avx512"].into_iter()
        .filter_map(|name| Dispatch::select(name).ok()).collect();
    let scalar = Dispatch::select("scalar").unwrap();
    let auto = Dispatch::select("auto").unwrap();
    let mut expected = [0u64;2];
    for (i,(_,input)) in scenes.iter().enumerate() {
        expected[i] = checksum(scalar,input,width,1).wrapping_mul(passes as u64);
        // Validate every block against independent scalar masks before timing.
        for k in &kernels {
            for block in input {
                assert_eq!(masks(*k,block,width), masks(scalar,block,width),
                           "kernel probe mask mismatch: {}",k.name());
            }
            let _ = checksum(*k,input,width,2);
        }
    }
    let mut rows = Vec::new();
    // Alternate scene order and rotate kernel order to reduce systematic
    // warmup / wide-vector frequency bias. All samples use identical data.
    for round in 0..rounds {
        for j in 0..scenes.len() {
            let i = if round % 2 == 0 { j } else { scenes.len()-1-j };
            let (name,input) = &scenes[i];
            let lanes = input.iter().map(|b| b.n).sum::<usize>() * passes;
            for index in 0..kernels.len() {
                let k = kernels[(index+round)%kernels.len()];
                let start = Instant::now();
                let got = checksum(k,input,width,passes);
                let ns = start.elapsed().as_nanos() as u64;
                assert_eq!(got,expected[i],"kernel probe checksum mismatch");
                rows.push(serde_json::json!({"scene":name,"kernel":k.name(),"round":round,
                    "ns":ns,"lanes":lanes,"ns_per_lane":ns as f64/lanes as f64}));
            }
        }
    }
    println!("{}",serde_json::json!({"width":width,"rounds":rounds,"passes":passes,
        "auto":auto.name(),"supported":kernels.iter().map(|k|k.name()).collect::<Vec<_>>(),
        "rows":rows}));
}
