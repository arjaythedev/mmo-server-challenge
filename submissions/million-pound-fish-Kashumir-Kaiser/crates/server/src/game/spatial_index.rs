//! Single-writer spatial change journal, consumed by both snapshot
//! structure and worker ownership. No identity aliases, stale row offsets,
//! or position estimates. The world must call every lifecycle/motion hook.
use super::Player;
use crate::movement::AxisTable;

const CELL_MASK:u32=(1<<18)-1;
const ABSENT:u32=CELL_MASK; // real base cell is < 160000
const HORIZON_SHIFT:u32=18;
const HORIZON_MASK:u32=255<<HORIZON_SHIFT;
const DIRTY:u32=1<<31;

#[derive(Clone,Copy,Debug,PartialEq,Eq)]
pub(super) enum Mode{Event,Horizon}
pub(crate) struct SpatialIndex{
    mode:Mode,
    // 18-bit row-major base cell, 8-bit remaining movement steps,
    // one dirty bit. No growth with player identity lifetime.
    words:Vec<u32>,
    changed:Vec<usize>,
    epoch:u64,
    previous_epoch:u64,
    #[cfg(test)]
    skipped:usize,
}
impl SpatialIndex{
    pub(super) fn configured(supported:bool)->Option<Self>{
        let mode=match std::env::var("TIDE_SPATIAL_EVENTS").as_deref().unwrap_or("off"){
            "off"=>return None,
            "event"=>Mode::Event,
            "horizon"=>Mode::Horizon,
            v=>panic!("unknown TIDE_SPATIAL_EVENTS={v}; use off, event or horizon"),
        };
        if !supported{
            eprintln!("spatial events unavailable for SIMD/parallel simulation or devtools; using reference indexing");
            return None;
        }
        Some(Self::new(mode))
    }
    pub(super) fn new(mode:Mode)->Self{
        Self{mode,words:Vec::new(),changed:Vec::new(),epoch:0,previous_epoch:0,
            #[cfg(test)]
            skipped:0}
    }
    pub(super) fn name(&self)->&'static str{
        match self.mode{Mode::Event=>"event",Mode::Horizon=>"horizon"}
    }
    pub(crate) fn epoch(&self)->u64{self.epoch}
    pub(crate) fn previous_epoch(&self)->u64{self.previous_epoch}
    pub(crate) fn changed(&self)->&[usize]{&self.changed}
    #[inline]
    pub(crate) fn is_dirty(&self,slot:usize)->bool{self.words[slot]&DIRTY!=0}
    #[inline]
    pub(crate) fn base_cell(&self,slot:usize)->Option<u32>{
        let key=*self.words.get(slot)?&CELL_MASK;
        (key!=ABSENT).then_some(key)
    }
    #[cfg(test)]
    pub(super) fn skipped(&self)->usize{self.skipped}

    #[inline]
    fn mark(&mut self,slot:usize){
        if self.words[slot]&DIRTY==0{
            self.words[slot]|=DIRTY;
            self.changed.push(slot);
            self.epoch=self.epoch.checked_add(1).expect("spatial epoch exhausted");
        }
    }
    pub(super) fn join(&mut self,slot:usize,p:&Player){
        if self.words.len()<=slot{self.words.resize(slot+1,ABSENT);}
        debug_assert_eq!(self.base_cell(slot),None);
        self.words[slot]=(self.words[slot]&DIRTY)|crate::view::base_cell(p.x,p.y);
        self.mark(slot); // also mark same-cell identity replacement
    }
    pub(super) fn close(&mut self,slot:usize){
        debug_assert!(self.base_cell(slot).is_some());
        self.words[slot]=(self.words[slot]&DIRTY)|ABSENT;
        self.mark(slot);
    }
    #[inline]
    pub(super) fn direction_changed(&mut self,slot:usize){
        // Changes of direction do not change cell membership, but a
        // directional movement envelope must not survive a turn.
        if self.mode==Mode::Horizon{self.words[slot]&=!HORIZON_MASK;}
    }
    // Call only after an actual ordinary authoritative movement step.
    // Direction is the current command, never inferred from positions.
    #[inline]
    pub(super) fn after_step(&mut self,slot:usize,p:&Player,table:&AxisTable)->Option<usize>{
        let word=self.words[slot];
        if self.mode==Mode::Horizon&&word&HORIZON_MASK!=0{
            self.words[slot]=word-(1<<HORIZON_SHIFT);
            debug_assert_eq!(word&CELL_MASK,crate::view::base_cell(p.x,p.y));
            #[cfg(test)]
            {self.skipped+=1;}
            return None;
        }
        let key=table.spatial_cell(word&CELL_MASK,p.x,p.y);
        let changed=key!=word&CELL_MASK;
        let steps=if self.mode==Mode::Horizon{
            table.spatial_horizon(key,p.x,p.y,p.dir)
        }else{0};
        self.words[slot]=(word&DIRTY)|key|(steps<<HORIZON_SHIFT);
        // Forward the exact new cell to the live density index. Even a
        // row already dirty from a join can cross another boundary.
        if changed{self.mark(slot);Some(key as usize)}else{None}
    }

    // Both consumers must finish before clearing the journal. The
    // previous epoch is a handshake: if a consumer missed a publication
    // it cannot assume the current delta covers all its missing changes.
    pub(super) fn finish_tick(&mut self){
        for &slot in &self.changed{self.words[slot]&=!DIRTY;}
        self.changed.clear();self.previous_epoch=self.epoch;
    }
}
