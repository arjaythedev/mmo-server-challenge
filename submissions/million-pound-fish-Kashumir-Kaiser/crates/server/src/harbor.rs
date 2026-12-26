//! One contiguous starter island. Matches tools/map.py and web/world-layout.js.
#[derive(serde::Deserialize)]
#[serde(rename_all="camelCase")]
struct Town { roads:Vec<[i32;2]>,captain:[i32;2],spawns:Vec<[i32;2]>,settlements:Vec<Settlement>,docks:Vec<Dock>,extra_markets:Vec<[i32;2]>,shore_fishing:Vec<[i32;4]>, coast_access:Vec<[i32;5]> }
#[derive(serde::Deserialize)]
struct Settlement { head:[i32;2],market:[i32;2],captain:[i32;2] }
#[derive(serde::Deserialize)]
struct Dock { row:i32,start:i32,end:i32,fish:bool }
fn near(x:f32,y:f32,p:[i32;2],r:f32)->bool{let(u,v)=center(p[0],p[1]);(x-u).hypot(y-v)<=r}
fn town()->&'static Town {
    static DATA:std::sync::OnceLock<Town>=std::sync::OnceLock::new();
    DATA.get_or_init(||serde_json::from_str(include_str!("../../../web/starter-town.json")).expect("starter town"))
}
pub fn roads()->&'static [[i32;2]]{&town().roads}
pub fn spawn_count()->usize{town().spawns.len()}
pub fn head(x:f32,y:f32)->bool{crate::interaction_map::may(x,y,0,crate::interaction_map::HEAD)&&town().settlements.iter().any(|s|near(x,y,s.head,44.))}
pub fn market(x:f32,y:f32)->bool{starter_market(x,y).is_some()}
// Stable settlement IDs follow the shared starter-town catalog order.
// The supplementary main-harbor stall belongs to Ternhaven.
pub fn starter_market(x:f32,y:f32)->Option<u8>{
    if !crate::interaction_map::may(x,y,0,crate::interaction_map::SHOP){return None;}
    town().settlements.iter().position(|s|near(x,y,s.market,39.)).map(|i|i as u8)
        .or_else(||town().extra_markets.iter().any(|&p|near(x,y,p,39.)).then_some(0))
}
pub fn fishing_pier(x:f32,y:f32)->bool{town().docks.iter().any(|d|d.fish&&((d.start as f32)*25.0..((d.end+1) as f32)*25.0).contains(&x)&&((d.row as f32)*25.0..((d.row+1) as f32)*25.0).contains(&y))}
// Shared row-major list of legal beach cells; no terrain scan during casts.
pub fn shore_fishing(x:f32,y:f32)->bool{
    if !x.is_finite()||!y.is_finite()||!(0.0..10000.0).contains(&x)||!(0.0..10000.0).contains(&y){return false;}
    let k=(y/25.).floor() as i32*400+(x/25.).floor() as i32;
    town().shore_fishing.binary_search_by_key(&k,|p|p[1]*400+p[0]).is_ok()
}
// Generated from the same base terrain as the free surface masks. One
// shared row-major catalog for both walking layers; no per-cast terrain scan.
pub fn coastal_access(x:f32,y:f32,layer:u8)->bool{
    if !matches!(layer,0|3)||!x.is_finite()||!y.is_finite()||
        !(0.0..=10000.0).contains(&x)||!(0.0..=10000.0).contains(&y){return false;}
    let k=tide::map::TerrainMap::cell_of(x,y) as i32;
    town().coast_access.binary_search_by_key(&k,|p|p[1]*400+p[0]).ok()
        .is_some_and(|i|town().coast_access[i][4]==i32::from(layer))
}
pub fn fishing_spot(x:f32,y:f32)->bool{
    crate::interaction_map::may(x,y,0,crate::interaction_map::FISH)&&
        (coastal_access(x,y,0)||fishing_pier(x,y)||shore_fishing(x,y))
}
pub fn central_fishing_spot(x:f32,y:f32)->bool{
    crate::interaction_map::may(x,y,3,crate::interaction_map::FISH)&&
        (coastal_access(x,y,3)||central_pier(x,y))
}
pub const FERRY_FARE: u64 = 25;
// The ferry connects physical harbors, never the endgame trench.
pub fn arrival(id:u8)->Option<(f32,f32,u8)> {
    if id==0 {let [a,b]=town().captain;let(x,y)=center(a,b);return Some((x,y,0));}
    islands().iter().find(|i|i.id==id).map(|i| {let (x,y)=center(i.cx+i.edge+3,i.cy);(x,y,3)})
}
pub fn port_at(x:f32,y:f32,layer:u8)->Option<u8> {
    if !crate::interaction_map::may(x,y,layer,crate::interaction_map::PORT){return None;}
    if layer==0 {return if town().settlements.iter().any(|s|near(x,y,s.captain,26.)){Some(0)}else{None};}
    if layer!=3 {return None;}
    islands().iter().find(|i| {let (cx,cy)=center(i.cx+i.edge+3,i.cy);(x-cx).hypot(y-cy)<=26.}).map(|i|i.id)
}
pub fn fare(destination:u8)->u64 {if destination==0 {0} else {FERRY_FARE}}
#[derive(serde::Deserialize)]
pub struct Island { pub id:u8, pub cx:i32, pub cy:i32, pub edge:i32 }
pub fn islands()->&'static [Island] {
    static ISLANDS: std::sync::OnceLock<Vec<Island>> = std::sync::OnceLock::new();
    ISLANDS.get_or_init(|| serde_json::from_str(include_str!("../../../web/central-islands.json")).expect("central island definitions"))
}
fn center(cx:i32,cy:i32)->(f32,f32) { ((cx as f32+0.5)*25.,(cy as f32+0.5)*25.) }
pub fn central_shop(x:f32,y:f32)->bool {
    if !crate::interaction_map::may(x,y,3,crate::interaction_map::SHOP){return false;}
    islands().iter().any(|i| {let (cx,cy)=center(i.cx+6,i.cy-2);(x-cx).hypot(y-cy)<=39.})
}
pub fn central_pier(x:f32,y:f32)->bool {
    if !crate::interaction_map::may(x,y,3,crate::interaction_map::FISH){return false;}
    let (cx,cy)=((x/25.).floor() as i32,(y/25.).floor() as i32);
    islands().iter().any(|i|cy==i.cy&&(i.cx+i.edge+1..=i.cx+i.edge+5).contains(&cx))
}
#[cfg(test)]
const ABYSS_CENTER: (f32,f32) = (1050.,1050.);
pub fn spawn(index:usize)->(f32,f32) {let [x,y]=town().spawns[index % spawn_count()];center(x,y)}
#[cfg(test)]
mod tests {
    use super::*;
    use tide::map::TerrainMap;
    fn mode(x:f32,y:f32)->u8{
        match include_bytes!(concat!(env!("OUT_DIR"),"/surface.bin"))[TerrainMap::cell_of(x,y)]{
            b'L'|b'D'=>0,b'C'|b'd'=>3,_=>1
        }
    }
    #[test]
    fn every_walkable_water_neighbor_allows_casting_and_skiff_access() {
        let map = TerrainMap::parse(include_str!("../../../terrain.txt")).unwrap();
        for cell in 0..map.cells.len() {
            let (u,v)=map.centre(cell); let layer=mode(u,v); if layer==1{continue;}
            let (col, row) = (cell % map.grid, cell / map.grid);
            // Dual-layer beaches and docks must not extend access farther inland.
            let coast = (row.saturating_sub(1)..=(row+1).min(map.grid-1)).any(|r| {
                (col.saturating_sub(1)..=(col+1).min(map.grid-1)).any(|c| {
                    let n = r * map.grid + c;
                    {let (a,b)=map.centre(n);mode(a,b)==1}
                })
            });
            let (x, y) = map.centre(cell);
            assert_eq!(map.allowed(cell, 0), true, "skiff at ({col},{row})");
            assert_eq!(coastal_access(x, y, layer), coast, "coast at ({col},{row})");
            if coast {
                let cast = mode(x,y)==1 || if layer == 0 { fishing_spot(x, y) } else { central_fishing_spot(x, y) };
                assert!(cast, "cast at ({col},{row})");
            }
        }
    }
    #[test]
    fn every_dock_and_slip_supports_fishing_and_boarding() {
        let map = TerrainMap::parse(include_str!("../../../terrain.txt")).unwrap();
        let check = |col, row, layer| {
            let (x, y) = center(col, row);
            assert!(map.allowed_at(x,y,0) && (mode(x,y)==layer || mode(x,y)==1), "boarding at ({col},{row})");
            let cast = mode(x,y)==1 || if layer == 0 { fishing_spot(x, y) } else { central_fishing_spot(x, y) };
            assert!(cast, "cast at ({col},{row})");
        };
        for dock in &town().docks {
            for col in dock.start..=dock.end {
                check(col, dock.row, 0);
            }
            check(dock.end, dock.row + 1, 0);
        }
        for island in islands() {
            let end = island.cx + island.edge + 5;
            for col in end-4..=end {
                check(col, island.cy, 3);
            }
            check(end, island.cy + 1, 3);
        }
    }
    #[test]
    fn starter_map_follows_core_contract() {
        let map=TerrainMap::parse(include_str!("../../../terrain.txt")).unwrap();
        map.validate().expect("starter island satisfies official validator");
        assert!(map.is_free(0)); assert!(map.is_free(1)); assert!(!map.is_free(2)); assert!(!map.is_free(3));
        assert_eq!((map.free,map.hot),(3,2));
        assert_eq!(spawn_count(),12);
        for index in 0..spawn_count(){let(x,y)=spawn(index);assert!(map.allowed_at(x,y,0));assert!(!map.allowed_at(x,y,1));assert!(town().settlements.iter().any(|s|near(x,y,s.head,180.)));}
        assert!(head(9437.5,7712.5));assert!(!head(8812.5,7712.5));
        assert!(market(9712.5,7637.5));assert!(!market(9712.5,8262.5));
        assert!(fishing_pier(9712.5,7637.5));assert!(!fishing_pier(9712.5,8262.5));
        for y in [7637.5,8262.5]{assert!(map.allowed_at(9812.5,y,0));assert!(map.allowed_at(9812.5,y+25.,0));}
        for (id,s) in town().settlements.iter().enumerate(){let(x,y)=center(s.head[0],s.head[1]);assert!(head(x,y));let(x,y)=center(s.market[0],s.market[1]);assert_eq!(starter_market(x,y),Some(id as u8));let(x,y)=center(s.captain[0],s.captain[1]);assert_eq!(port_at(x,y,0),Some(0));}
        for &[x,y] in &town().extra_markets{let(x,y)=center(x,y);assert_eq!(starter_market(x,y),Some(0));}
        for d in &town().docks{let(x,y)=center(d.end,d.row);assert!(map.allowed_at(x,y,0));assert!(map.allowed_at(x,y+25.,0));assert_eq!(fishing_pier(x,y),d.fish);}
        assert!(town().shore_fishing.len()>=300);
        for &[a,b,u,v] in &town().shore_fishing{
            let(x,y)=center(a,b);assert!(shore_fishing(x,y));assert!(fishing_spot(x,y));assert!(map.allowed_at(x,y,0));assert_eq!(mode(x,y),0);
            for n in 1..=2{let(wx,wy)=center(a+n*u,b+n*v);assert_eq!(mode(wx,wy),1);assert!(map.allowed_at(wx,wy,0));}
        }
        for &[a,b,u,v,layer] in &town().coast_access{
            let(x,y)=center(a,b);let layer=layer as u8;
            assert!(coastal_access(x,y,layer));
            assert!(map.allowed_at(x,y,0)&&mode(x,y)==layer);
            let(wx,wy)=center(a+u,b+v);assert_eq!(mode(wx,wy),1);
            assert!(map.allowed_at(wx,wy,0)&&!map.allowed_at(wx,wy,3));
            assert!(if layer==0{fishing_spot(x,y)}else{central_fishing_spot(x,y)});
        }
        assert!(!shore_fishing(9437.5,7712.5));assert!(!shore_fishing(f32::NAN,0.));
        let (x,y,l)=arrival(0).unwrap();
        assert_eq!(port_at(x,y,l),Some(0));assert!(map.allowed_at(x,y,l));assert!(arrival(255).is_none());
        assert!(map.allowed_at(ABYSS_CENTER.0,ABYSS_CENTER.1,0));
        assert!(map.allowed_at(ABYSS_CENTER.0,ABYSS_CENTER.1,2));
        assert_eq!(mode(ABYSS_CENTER.0,ABYSS_CENTER.1),1);
        assert!(!map.allowed_at(5000.,5000.,2));
        assert!(map.allowed_at(6762.5,7937.5,0));assert!(map.allowed_at(6762.5,7937.5,2));
        assert!(!map.is_free(2));
        assert_eq!(islands().len(),4);
        for i in islands() {
            let (x,y,l)=arrival(i.id).unwrap();assert_eq!(l,3);assert_eq!(port_at(x,y,l),Some(i.id));
            assert_eq!(mode(x,y),3); assert!(map.allowed_at(x,y,0));
            assert!(central_pier(x,y));
            let (sx,sy)=center(i.cx+i.edge+5,i.cy+1);
            assert_eq!(mode(sx,sy),1);
            assert!(map.allowed_at(sx,sy,0)); assert!(!central_pier(sx,sy));
            let (mx,my)=center(i.cx+6,i.cy-2);
            assert!(map.allowed_at(mx,my,0)); assert!(central_shop(mx,my));
        }
    }
}
