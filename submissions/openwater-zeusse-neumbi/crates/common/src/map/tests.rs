use super::*;

#[test]
fn open_map_parses_and_validates() {
    let m = TerrainMap::open();
    let back = TerrainMap::parse(&m.to_text()).unwrap();
    assert_eq!(back, m);
    let s = m.validate().unwrap();
    assert_eq!((s.layers, s.blocked, s.states), (1, 0, 160_000));
    // \r\n and a missing trailing newline are fine
    let crlf = m.to_text().replace('\n', "\r\n");
    assert_eq!(TerrainMap::parse(crlf.trim_end()).unwrap(), m);
}

#[test]
fn bad_files_are_refused() {
    let m = TerrainMap::open();
    let t = m.to_text();
    assert!(TerrainMap::parse(&t[..t.len() - 402]).is_err()); // a line short
    assert!(TerrainMap::parse(&t.replacen('1', "g", 1)).is_err());
    assert!(TerrainMap::parse(&t.replacen("1\n", "11\n", 1)).is_err());
}

#[test]
fn validity_rules() {
    // a wall of '0' across the world splits it in two
    let mut cells = vec![1u8; 160_000];
    for c in 0..400 {
        cells[200 * 400 + c] = 0;
    }
    let errs = TerrainMap::from_cells(cells.clone()).validate().unwrap_err();
    assert!(errs.iter().any(|e| e.contains("not connected")), "{errs:?}");
    // a gap in the wall reconnects it
    cells[200 * 400 + 7] = 1;
    assert!(TerrainMap::from_cells(cells.clone()).validate().is_ok());
    // a layer-1 lake you can never get into (no cell allows 0 and 1) is cut off
    let mut lake = cells.clone();
    for r in 10..20 {
        for c in 10..20 {
            lake[r * 400 + c] = 2;
        }
    }
    let errs = TerrainMap::from_cells(lake.clone()).validate().unwrap_err();
    assert!(errs.iter().any(|e| e.contains("not connected")), "{errs:?}");
    // a dock ('3') on its shore connects it
    lake[15 * 400 + 9] = 3;
    let s = TerrainMap::from_cells(lake).validate().unwrap();
    assert_eq!(s.layers, 2);
    // a fully blocked 10x10 window
    let mut w = vec![1u8; 160_000];
    for r in 20..30 {
        for c in 30..40 {
            w[r * 400 + c] = 0;
        }
    }
    let errs = TerrainMap::from_cells(w).validate().unwrap_err();
    assert!(errs.iter().any(|e| e.contains("windows")), "{errs:?}");
    // too much blocked
    let mut b = vec![1u8; 160_000];
    for (i, v) in b.iter_mut().enumerate() {
        if i % 4 == 0 && (i / 400) % 2 == 0 {
            *v = 0;
        }
    }
    for r in (0..400).step_by(2) {
        for c in 0..400 {
            if c % 4 != 0 {
                b[r * 400 + c] = 0;
            }
        }
    }
    let errs = TerrainMap::from_cells(b).validate().unwrap_err();
    assert!(errs.iter().any(|e| e.contains("blocked")), "{errs:?}");
}

#[test]
fn field_and_line_of_sight() {
    let m = TerrainMap::open();
    let f = Field::build(&m, [(TerrainMap::cell_of(5012.5, 5012.5), 0)]);
    assert_eq!(f.get(TerrainMap::cell_of(5012.5, 5012.5), 0), 0);
    assert_eq!(f.get(TerrainMap::cell_of(5112.5, 4912.5), 0), 8);
    assert_eq!(f.get(0, 1), FAR);
    assert!(m.line_clear(10.0, 10.0, 9990.0, 9000.0, 0));
    let mut w = m.clone();
    w.set(10, 10, 0);
    assert!(!w.line_clear(200.0, 200.0, 300.0, 300.0, 0)); // through cell (10,10)
    assert!(w.line_clear(200.0, 280.0, 300.0, 280.0, 0)); // row 11 is open
    // exactly through a corner next to a blocked cell is not clear
    assert!(!w.line_clear(245.0, 255.0, 255.0, 245.0, 0));
}
