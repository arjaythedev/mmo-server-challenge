//! Compile-time conservative static capability map and distance certificates.
//! Catalogs are the same files used by harbor.rs. No Lean or Python runtime.
use serde_json::Value;
use std::{collections::VecDeque, env, fs, path::PathBuf};
const SIDE:usize=400;
const CELLS:usize=SIDE*SIDE;
const LAYERS:usize=4;
const BITS:[u16;4]=[1,2,4,8];

fn integer(v:&Value)->i32 { i32::try_from(v.as_i64().expect("integer catalog coordinate")).expect("i32 coordinate") }
fn pair(v:&Value)->(i32,i32){(integer(&v[0]),integer(&v[1]))}
fn list(v:&Value)->&[Value]{v.as_array().expect("catalog array")}
fn mark(m:&mut [u16],layer:usize,bit:u16,x0:i32,y0:i32,x1:i32,y1:i32){
    for y in y0.max(0)..=y1.min(SIDE as i32-1){
        for x in x0.max(0)..=x1.min(SIDE as i32-1){
            m[layer*CELLS+y as usize*SIDE+x as usize]|=bit;
        }
    }
}
// Closed bounding square of the circle, expanded by one world unit and
// an adjacent cell on both sides. This also absorbs f32 division and hypot
// rounding at the legacy boundary; exact predicates still decide positives.
fn circle(m:&mut [u16],layer:usize,bit:u16,at:(i32,i32),r:i32){
    let (x,y)=(50*at.0+25,50*at.1+25);
    let r=2*(r+1);
    mark(m,layer,bit,(x-r).div_euclid(50)-1,(y-r).div_euclid(50)-1,
        (x+r).div_euclid(50)+1,(y+r).div_euclid(50)+1);
}
fn cell_rect(m:&mut [u16],layer:usize,bit:u16,x0:i32,y0:i32,x1:i32,y1:i32){
    // Legacy rounded f32 division and half-open raw-coordinate tests need
    // not assign a boundary value to the same cell. Include both neighbors.
    mark(m,layer,bit,x0-1,y0-1,x1+1,y1+1);
}
// Distance in eight-neighbor cells to the nearest possible source.
// Capping (including an empty layer) only lowers the certified bound.
fn distances(mask:&[u16],bit:u16)->Vec<u8>{
    let mut out=vec![255u8;mask.len()];
    let mut q=VecDeque::new();
    for (i,&m) in mask.iter().enumerate(){
        if m&bit!=0{out[i]=0;q.push_back(i);}
    }
    while let Some(i)=q.pop_front(){
        let d=out[i].saturating_add(1);
        if d==255{continue;}
        let layer=i/CELLS;let local=i%CELLS;let x=local%SIDE;let y=local/SIDE;
        for ny in y.saturating_sub(1)..=(y+1).min(SIDE-1){
            for nx in x.saturating_sub(1)..=(x+1).min(SIDE-1){
                let n=layer*CELLS+ny*SIDE+nx;
                if out[n]>d{out[n]=d;q.push_back(n);}
            }
        }
    }
    // Local certificate: every source is zero and adjacent labels differ
    // by at most one. Along any path to a source this bounds the distance.
    for (i,&d) in out.iter().enumerate(){
        assert_eq!(d==0,mask[i]&bit!=0);
        let local=i%CELLS;let x=local%SIDE;let y=local/SIDE;
        for ny in y..=(y+1).min(SIDE-1){
            for nx in x.saturating_sub(1)..=(x+1).min(SIDE-1){
                let n=i/CELLS*CELLS+ny*SIDE+nx;
                assert!(d.abs_diff(out[n])<=1);
            }
        }
    }
    out
}
fn main(){
    for path in ["../../web/starter-town.json","../../web/central-islands.json","../../data/core.json"]{
        println!("cargo:rerun-if-changed={path}");
    }
    let read=|p:&str|->Value{serde_json::from_str(&fs::read_to_string(p).expect("catalog")).expect("valid catalog JSON")};
    println!("cargo:rerun-if-changed=../../web/surface.json");
    println!("cargo:rerun-if-changed=../../terrain.txt");
    let rows=read("../../web/surface.json");
    let map=fs::read_to_string("../../terrain.txt").unwrap();
    let mut lines=map.lines();
    assert_eq!(lines.next(),Some("free 3"));
    assert_eq!(lines.next(),Some("hotspot 2"));
    let mut surface=Vec::with_capacity(CELLS);
    for (y,row) in list(&rows).iter().enumerate(){
        let r=row.as_str().unwrap().as_bytes();
        let physical=lines.next().unwrap().as_bytes();
        assert_eq!((r.len(),physical.len()),(SIDE,SIDE));
        for (x,&b) in r.iter().enumerate(){
            assert!(b"LCDdSsRFWVP".contains(&b));
            assert_eq!(b==b'P',(189..193).contains(&y)&&[63,183,303].iter().any(|&c|x>=c&&x<c+4));
            assert_eq!(physical[x],match b{b'P'=>b'3',b'V'=>b'5',_=>b'1'});
        }
        surface.extend_from_slice(r);
    }
    assert!(lines.next().is_none());
    assert_eq!(surface.len(),CELLS);
    assert_eq!(surface.iter().filter(|&&b|b==b'V').count(),3638);
    fs::write(PathBuf::from(env::var("OUT_DIR").unwrap()).join("surface.bin"),surface).unwrap();
    let core=read("../../data/core.json");
    for (k,n) in [("size",10000),("speed",100),("tick_hz",20)]{assert_eq!(integer(&core["world"][k]),n);}
    for (k,n) in [("cell",25),("grid",400),("layers",4)]{assert_eq!(integer(&core["terrain"][k]),n);}
    let town=read("../../web/starter-town.json");let islands=read("../../web/central-islands.json");
    let mut m=vec![0u16;LAYERS*CELLS];
    let [fish,shop,head,port]=BITS;
    // Water and depth eligibility is dynamic; never exclude a cast there.
    m[CELLS..3*CELLS].fill(fish);
    for s in list(&town["settlements"]){
        circle(&mut m,0,head,pair(&s["head"]),44);
        circle(&mut m,0,shop,pair(&s["market"]),39);
        circle(&mut m,0,port,pair(&s["captain"]),26);
    }
    for s in list(&town["extraMarkets"]){circle(&mut m,0,shop,pair(s),39);}
    for s in list(&town["docks"]){
        if s["fish"].as_bool().expect("dock fish"){
            let y=integer(&s["row"]);
            cell_rect(&mut m,0,fish,integer(&s["start"]),y,integer(&s["end"]),y);
        }
    }
    for s in list(&town["shoreFishing"]){
        let (x,y)=pair(s);cell_rect(&mut m,0,fish,x,y,x,y);
    }
    for s in list(&town["coastAccess"]){
        let (x,y)=pair(s);
        let layer=integer(&s[4]) as usize;
        assert!(matches!(layer,0|3));
        cell_rect(&mut m,layer,fish,x,y,x,y);
    }
    for s in list(&islands){
        let (x,y,e)=(integer(&s["cx"]),integer(&s["cy"]),integer(&s["edge"]));
        circle(&mut m,3,shop,(x+6,y-2),39);
        circle(&mut m,3,port,(x+e+3,y),26);
        cell_rect(&mut m,3,fish,x+e+1,y,x+e+5,y);
    }
    let mut bytes=Vec::with_capacity(m.len()*2);
    for &v in &m{bytes.extend_from_slice(&v.to_le_bytes());}
    let out=PathBuf::from(env::var_os("OUT_DIR").expect("OUT_DIR"));
    fs::write(out.join("interaction_masks.bin"),bytes).expect("write masks");
    let mut fields=Vec::with_capacity(BITS.len()*m.len());
    for bit in BITS{fields.extend(distances(&m,bit));}
    fs::write(out.join("interaction_distances.bin"),fields).expect("write distances");
}
