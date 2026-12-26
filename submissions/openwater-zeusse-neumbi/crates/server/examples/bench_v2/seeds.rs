//! Seed sets for `bench_v2` (B7, #86): `--seeds` expands official-v3/regression/
//! random/numeric tokens into a recorded `seed_manifest`; multi-seed runs one
//! isolated child process per seed and wrap the envelopes.
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use tide::rng::SplitMix64;
use crate::cli::Config;
/// Recorded official v3 hotspot seed (exp 0025/plan 02 §2.1).
pub const OFFICIAL_V3: u64 = 684_978_865;
pub const REGRESSION: [u64; 4] = [42, 567_781_045, 1_337, 987_654_321];
pub struct Resolved { pub seeds: Vec<u64>, pub source: String, pub random_root: Option<u64>, pub tags: Vec<Vec<&'static str>> }
fn os_root() -> u64 {
    let mut b = [0u8; 8];
    if let Ok(mut f) = fs::File::open("/dev/urandom") { if f.read_exact(&mut b).is_ok() { return u64::from_le_bytes(b); } }
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(0);
    nanos ^ ((std::process::id() as u64) << 32) ^ 0x9E37_79B9_7F4A_7C15
}
/// Add a seed once, recording how it entered the spec. A seed can have several
/// origins (`42+regression`), and an origin is never inferred from the value.
fn push(s: u64, tag: &'static str, seeds: &mut Vec<u64>, tags: &mut Vec<Vec<&'static str>>) {
    let i = seeds.iter().position(|&x| x == s).unwrap_or_else(|| { seeds.push(s); tags.push(Vec::new()); seeds.len() - 1 });
    if !tags[i].contains(&tag) { tags[i].push(tag); }
}
pub fn resolve(spec: &str, count: usize, root: Option<u64>) -> Result<Resolved, String> {
    let (mut seeds, mut tags, mut source, mut random_root, mut rng) = (Vec::new(), Vec::new(), Vec::new(), None, None);
    for tok in spec.split(['+', ',']).map(str::trim).filter(|t| !t.is_empty()) {
        match tok {
            "official-v3" | "official" => { push(OFFICIAL_V3, "official-v3", &mut seeds, &mut tags); source.push("official-v3".to_string()); }
            "regression" => { for s in REGRESSION { push(s, "regression", &mut seeds, &mut tags); } source.push("regression".to_string()); }
            "random" => {
                // One stream for the whole spec: a repeated `random` token must
                // continue it, not restart SplitMix64 (which would spin forever
                // once every draw is a duplicate).
                let r = *random_root.get_or_insert_with(|| root.unwrap_or_else(os_root));
                let rng = rng.get_or_insert(SplitMix64(r));
                let mut drawn = 0;
                while drawn < count {
                    let s = rng.next_u64();
                    if !seeds.contains(&s) { seeds.push(s); tags.push(vec!["random"]); drawn += 1; }
                }
                source.push("random".to_string());
            }
            other => match other.parse::<u64>() {
                Ok(s) => { push(s, "local", &mut seeds, &mut tags); source.push(s.to_string()); }
                Err(_) => return Err(format!("bad --seeds token {other:?} (official-v3|regression|random|u64)")),
            },
        }
    }
    if seeds.is_empty() { return Err("--seeds resolved to no seeds".into()); }
    Ok(Resolved { seeds, source: source.join("+"), random_root, tags })
}
fn tags(cfg: &Config, i: usize) -> Vec<&'static str> {
    let mut t = cfg.seed_tags[i].clone(); if cfg.screening && cfg.seeds[i] == 42 { t.push("screening"); } t
}
pub fn manifest_json(cfg: &Config) -> String {
    let entries = (0..cfg.seeds.len()).map(|i| {
        let t = tags(cfg, i).iter().map(|x| format!("\"{x}\"")).collect::<Vec<_>>().join(",");
        format!("{{\"seed\":{},\"tags\":[{t}]}}", cfg.seeds[i])
    }).collect::<Vec<_>>().join(",");
    let regression = REGRESSION.iter().map(|s| s.to_string()).collect::<Vec<_>>().join(",");
    let root = cfg.random_root.map(|r| r.to_string()).unwrap_or_else(|| "null".into());
    format!("{{\"source\":\"{}\",\"screening\":{},\"count\":{},\"official_v3\":{},\"regression\":[{}],\"random_root\":{},\"entries\":[{}]}}",
        cfg.seed_source, cfg.screening, cfg.seeds.len(), OFFICIAL_V3, regression, root, entries)
}
fn child_args(raw: &[String], seed: u64, out: &Path) -> Vec<String> {
    // Strip seed-set/output/compare flags so the child is a plain single run; force its own JSON file.
    let skip = ["--seeds", "--seed-set", "--seed-count", "--random-root", "--seed", "--out", "--compare"];
    let (mut v, mut i) = (Vec::new(), 1);
    while i < raw.len() {
        if raw[i] == "--json" { i += 1; }
        else if skip.contains(&raw[i].as_str()) { i += 2; }
        else { v.push(raw[i].clone()); i += 1; }
    }
    v.extend(["--seed".into(), seed.to_string(), "--json".into(), "--out".into(), out.display().to_string()]);
    v
}

/// Child envelopes are embedded verbatim; validity/totals are read, not assumed.
fn aggregate(cfg: &Config, runs: &[serde_json::Value]) -> String {
    let pace_valid = runs.iter().all(|r| r["paced"] != true || r["pace_valid"] == true);
    let valid = runs.iter().all(|r| r["valid"] == true && r["full_valid"] != false) && pace_valid;
    let sum = |k: &str| runs.iter().map(|r| r[k].as_u64().unwrap_or(0)).sum::<u64>();
    let seeds = cfg.seeds.iter().map(|s| s.to_string()).collect::<Vec<_>>().join(",");
    let joined = runs.iter().map(|r| r.to_string()).collect::<Vec<_>>().join(",");
    let fps = runs.iter().map(|r| r["workload_fingerprint"].as_str()).collect::<Vec<_>>();
    let fp = match fps.split_first() {
        Some((Some(first), rest)) if rest.iter().all(|f| *f == Some(first)) => format!("\"{first}\""),
        _ => "null".into(),
    };
    format!("{{\"schema\":3,\"bench\":\"bench_v2\",\"mode\":\"{}\",\"profile\":\"{}\",\"status\":\"{}\",\"valid\":{},\"pace_valid\":{},\"screening\":{},\"workload_version\":\"{}\",\"workload_preset\":\"{}\",\"workload_fingerprint\":{},\"seed\":{},\"seeds\":[{}],\"seed_manifest\":{},\"periods\":{},\"run_count\":{},\"drops\":{},\"send_errors\":{},\"runs\":[{}]}}",
        cfg.args.mode, cfg.profile, if valid { "ok" } else { "invalid" }, valid, pace_valid, cfg.screening, cfg.workload_version(), cfg.workload_preset(), fp, cfg.seeds[0], seeds, manifest_json(cfg), cfg.periods, runs.len(), sum("drops"), sum("send_errors"), joined)
}

fn die(msg: String) -> ! { eprintln!("bench_v2: {msg}"); std::process::exit(1) }
fn fail(dir: &Path, msg: String) -> ! { let _ = fs::remove_dir_all(dir); die(msg) }
/// Private (0700) random temp dir, created atomically (no predictable path).
fn temp_dir() -> std::io::Result<PathBuf> {
    let dir = std::env::temp_dir().join(format!("bench_v2_seeds_{}_{:016x}", std::process::id(), os_root()));
    let mut b = fs::DirBuilder::new();
    #[cfg(unix)] { use std::os::unix::fs::DirBuilderExt; b.mode(0o700); }
    b.create(&dir)?;
    Ok(dir)
}

/// One child process per seed (fresh world/RNG/allocator), then the wrapper.
pub fn run_multi(cfg: &Config) {
    let dir = temp_dir().unwrap_or_else(|e| die(format!("temp dir: {e}")));
    let exe = std::env::current_exe().unwrap_or_else(|e| fail(&dir, format!("current_exe: {e}")));
    // Children resolve a bare numeric seed, so their provenance/screening would
    // contradict the wrapper; rewrite those fields from the parent config.
    let manifest: serde_json::Value = serde_json::from_str(&manifest_json(cfg)).unwrap_or_default();
    let mut runs = Vec::new();
    for (i, &seed) in cfg.seeds.iter().enumerate() {
        let out = dir.join(format!("run-{i}.json"));
        match Command::new(&exe).args(child_args(&cfg.raw, seed, &out)).stdout(Stdio::null()).stderr(Stdio::inherit()).status() {
            // Exit 2 is a completed-but-invalid run (metrics::emit); aggregate reports it.
            Ok(s) if s.success() || s.code() == Some(2) => {}
            _ => fail(&dir, format!("seed {seed} child run failed (no envelope)")),
        }
        let text = fs::read_to_string(&out).unwrap_or_else(|e| fail(&dir, format!("read {}: {e}", out.display())));
        let mut run: serde_json::Value = serde_json::from_str(&text).unwrap_or_else(|e| fail(&dir, format!("parse {}: {e}", out.display())));
        run["screening"] = cfg.screening.into();
        run["calibration"] = (if cfg.screening { "screening" } else { "none" }).into();
        run["seed_manifest"] = manifest.clone();
        runs.push(run);
    }
    let wrapper = aggregate(cfg, &runs);
    if let Some(p) = &cfg.out { if let Err(e) = fs::write(p, &wrapper) { fail(&dir, format!("write {p}: {e}")); } }
    if !cfg.args.json {
        println!("bench_v2 multi-seed profile={} mode={} seeds={:?} periods={} runs={}", cfg.profile, cfg.args.mode, cfg.seeds, cfg.periods, runs.len());
        for (i, &s) in cfg.seeds.iter().enumerate() { println!("  run {i} seed={s} valid={}", runs[i]["valid"] == true && runs[i]["full_valid"] != false && (runs[i]["paced"] != true || runs[i]["pace_valid"] == true)); }
        println!("json={}", cfg.out.as_deref().unwrap_or("stdout"));
    }
    if cfg.args.json || cfg.out.is_none() { println!("{wrapper}"); } // never claim an unwritten destination
    let _ = fs::remove_dir_all(&dir); if !runs.iter().all(|r| r["valid"] == true) { std::process::exit(2); } // invalid evidence is not a success
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn seed_tokens_resolve_deterministically_and_dedupe() {
        let r = resolve("official-v3+regression", 3, None).unwrap();
        assert_eq!(r.seeds, vec![OFFICIAL_V3, 42, 567_781_045, 1_337, 987_654_321]);
        assert_eq!((r.source.as_str(), r.random_root), ("official-v3+regression", None));
        assert_eq!(r.tags[0], vec!["official-v3"]);
        assert_eq!(resolve("42+official-v3", 3, None).unwrap().tags, vec![vec!["local"], vec!["official-v3"]], "tags follow provenance, not value");
        let a = resolve("random+random", 2, Some(7)).unwrap();
        assert_eq!((a.seeds.len(), a.random_root), (4, Some(7)), "repeated random continues one stream");
        assert_eq!(a.seeds, resolve("random", 4, Some(7)).unwrap().seeds);
        assert_ne!(a.seeds, resolve("random", 4, Some(8)).unwrap().seeds);
        assert_eq!(resolve("42+official-v3+42", 3, None).unwrap().seeds, vec![42, OFFICIAL_V3], "duplicates collapse");
        assert!(resolve("official-v3+nope", 3, None).is_err() && resolve("", 3, None).is_err());
    }
    #[test]
    fn child_args_strip_parent_only_flags() {
        let raw = ["bench_v2", "--seeds", "42,43", "--compare", "legacy.json", "--json", "--out", "parent.json", "--seed", "7", "--profile", "smoke", "--players", "9"].map(String::from);
        let got = child_args(&raw, 5, Path::new("child.json"));
        assert_eq!(got, ["--profile", "smoke", "--players", "9", "--seed", "5", "--json", "--out", "child.json"].map(String::from));
    }
    #[test]
    fn wrapper_aggregates_real_envelopes_and_creates_private_temp_dirs() {
        let cfg = crate::cli::parse_from(&["bench_v2", "--seeds", "42,43"].map(String::from));
        let child = |valid: bool| serde_json::json!({ "schema": 3, "status": if valid { "ok" } else { "invalid" }, "valid": valid, "drops": 2, "send_errors": 1,
            "invalid_reason": if valid { serde_json::Value::Null } else { serde_json::json!("pack_truncated:3") } });
        let w: serde_json::Value = serde_json::from_str(&aggregate(&cfg, &[child(true), child(false)])).unwrap();
        assert_eq!((w["valid"].as_bool(), w["status"].as_str(), w["drops"].as_u64(), w["send_errors"].as_u64(), w["run_count"].as_u64()), (Some(false), Some("invalid"), Some(4), Some(2), Some(2)));
        assert_eq!(w["runs"][1]["invalid_reason"], "pack_truncated:3", "child envelopes are embedded verbatim");
        let (a, b) = (temp_dir().unwrap(), temp_dir().unwrap()); assert_ne!(a, b);
        #[cfg(unix)] { use std::os::unix::fs::PermissionsExt; assert_eq!(fs::metadata(&a).unwrap().permissions().mode() & 0o777, 0o700); }
        for d in [a, b] { fs::remove_dir_all(d).unwrap(); }
    }

    #[test]
    fn aggregate_carries_workload_metadata() {
        let cfg = crate::cli::parse_from(&["bench_v2", "--profile", "smoke", "--ticks", "2"].map(String::from));
        let run = serde_json::json!({"valid": true, "workload_fingerprint": "0000000000000007"});
        let w = aggregate(&cfg, &[run.clone(), run]);
        assert!(w.contains(&format!("\"workload_version\":\"{}\"", cfg.workload_version())));
        assert!(w.contains("\"workload_preset\":\"synthetic-v2-default\""));
        assert!(w.contains("\"workload_fingerprint\":\"0000000000000007\""));
        assert!(aggregate(&cfg, &[serde_json::json!({})]).contains("\"workload_fingerprint\":null"));
    }

    #[test]
    fn wrapper_propagates_paced_child_validity() {
        let w = aggregate(&crate::cli::parse_from(&["bench_v2", "--seeds", "42,43"].map(String::from)), &[serde_json::json!({"valid":true,"paced":true,"pace_valid":false}), serde_json::json!({"valid":true,"paced":true,"pace_valid":true})]);
        assert!(w.contains("\"valid\":false") && w.contains("\"pace_valid\":false"), "{w}");
    }

    #[test]
    fn token_order_is_set_independent_and_duplicates_collapse() {
        let a = resolve("42+official-v3+42", 3, None).unwrap();
        let b = resolve("official-v3,42", 3, None).unwrap();
        let (mut sa, mut sb) = (a.seeds.clone(), b.seeds.clone());
        sa.sort_unstable(); sb.sort_unstable();
        assert_eq!(sa, sb);
        assert_eq!(a.seeds.len(), 2);
        assert!(resolve("official-v3+nope", 3, None).is_err());
        assert!(resolve("", 3, None).is_err());
    }
}
