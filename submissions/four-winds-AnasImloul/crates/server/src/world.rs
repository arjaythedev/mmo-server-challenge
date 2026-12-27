use std::cell::UnsafeCell;
use tide::proto::STATE_RECORD;

pub const CELL: f32 = 25.0;
pub const GRID: usize = 400;
pub const NAME_MAX: usize = 16;

pub type Rec = [u8; STATE_RECORD];
pub type Name = [u8; NAME_MAX + 1];

/// A fixed-size array shared by the workers without locks. Access is
/// ordered by the tick barriers: in phase A each worker writes only its own
/// slots, in phase B only the leader writes (the grid), in phase C everyone
/// reads.
pub struct Cells<T>(Box<[UnsafeCell<T>]>);

unsafe impl<T: Send> Sync for Cells<T> {}

impl<T: Copy + Default> Cells<T> {
    pub fn new(n: usize) -> Self {
        Cells((0..n).map(|_| UnsafeCell::new(T::default())).collect())
    }
    #[inline]
    pub unsafe fn get(&self, i: usize) -> T {
        *self.0.get_unchecked(i).get()
    }
    #[inline]
    pub unsafe fn set(&self, i: usize, v: T) {
        *self.0.get_unchecked(i).get() = v
    }
    #[inline]
    pub unsafe fn slice(&self) -> &[T] {
        std::slice::from_raw_parts(self.0.as_ptr() as *const T, self.0.len())
    }
    #[inline]
    #[allow(clippy::mut_from_ref)]
    pub unsafe fn slice_mut(&self) -> &mut [T] {
        std::slice::from_raw_parts_mut(self.0.as_ptr() as *mut T, self.0.len())
    }
    pub fn len(&self) -> usize {
        self.0.len()
    }
}

/// Per-slot player snapshot (written by the slot's owner in phase A) and the
/// cell-sorted grid built from it (written by the leader in phase B).
pub struct World {
    pub alive: Cells<u8>,
    pub id: Cells<u32>,
    pub x: Cells<f32>,
    pub y: Cells<f32>,
    pub rec: Cells<Rec>,
    pub name: Cells<Name>,
    pub info: Cells<crate::pack::Info>,
    pub look: Cells<u32>,
    pub look_until: Cells<u32>,
    pub cell_start: Cells<u32>,
    pub gx: Cells<f32>,
    pub gy: Cells<f32>,
    pub gid: Cells<u32>,
    pub grec: Cells<Rec>,
    pub gslot: Cells<u32>,
    pub glook: Cells<u32>,
    pub gfresh: Cells<u8>,
    /// slot -> grid index of the last grid (check gid before trusting it)
    pub gpos: Cells<u32>,
    /// per slot: the last tick its occupant appeared, changed or moved more than JUMP in one tick (leader, phase B)
    pub jump: Cells<u32>,
    /// jump, in grid order
    pub gjump: Cells<u32>,
    pid: Cells<u32>,
    px: Cells<f32>,
    py: Cells<f32>,
    /// what view::build_geo knows about the last ticks, written by the leader in phase B
    pub hist: Hist,
}

/// Ticks of history kept per slot; a viewer's last full scan is at most FAR_EVERY ticks back.
pub const RING: usize = 8;

/// Slot positions and ids for the last RING ticks (index (tick % RING) * slots + slot, id 0 when dead), the same
/// positions FAR_EVERY ticks back in this tick's grid order, each tick's largest move of anyone who neither jumped nor
/// appeared, and the slots that jumped, appeared, changed hands or died (`ev`: the last tick that happened to a slot).
pub struct Hist {
    pub rx: Cells<f32>,
    pub ry: Cells<f32>,
    pub rid: Cells<u32>,
    pub gx: Cells<f32>,
    pub gy: Cells<f32>,
    pub moved: Cells<f32>,
    pub events: Cells<u32>,
    pub n_events: Cells<u32>,
    pub ev: Cells<u32>,
}

impl Hist {
    fn new(slots: usize) -> Self {
        Hist {
            rx: Cells::new(RING * slots),
            ry: Cells::new(RING * slots),
            rid: Cells::new(RING * slots),
            gx: Cells::new(slots),
            gy: Cells::new(slots),
            moved: Cells::new(RING),
            events: Cells::new(RING * slots),
            n_events: Cells::new(RING),
            ev: Cells::new(slots),
        }
    }
}

/// More than this in one tick counts as a jump. Anything slower can't get from beyond AOI to within NEAR in the
/// FAR_EVERY - 1 ticks between a viewer's full scans: 3 * (12 + 12) + 50 < 150.
pub const JUMP: f32 = 12.0;

const X_BITS: usize = 8;
const X_STEPS: usize = 1 << X_BITS;
/// Within a cell the grid is in x order only to within this; a search by x must allow twice it.
pub const X_STEP: f32 = CELL / X_STEPS as f32;

#[inline]
pub fn cell_idx(v: f32) -> usize {
    ((v.max(0.0) / CELL) as usize).min(GRID - 1)
}

#[inline]
pub fn encode_rec(id: u32, x: f32, y: f32, flags: u8) -> Rec {
    let mut r = [0u8; STATE_RECORD];
    r[0..4].copy_from_slice(&id.to_le_bytes());
    r[4..8].copy_from_slice(&x.to_le_bytes());
    r[8..12].copy_from_slice(&y.to_le_bytes());
    r[12] = flags;
    r
}

impl World {
    pub fn new(slots: usize) -> Self {
        World {
            alive: Cells::new(slots),
            id: Cells::new(slots),
            x: Cells::new(slots),
            y: Cells::new(slots),
            rec: Cells::new(slots),
            name: Cells::new(slots),
            info: Cells::new(slots),
            look: Cells::new(slots),
            look_until: Cells::new(slots),
            cell_start: Cells::new(GRID * GRID + 1),
            gx: Cells::new(slots),
            gy: Cells::new(slots),
            gid: Cells::new(slots),
            grec: Cells::new(slots),
            gslot: Cells::new(slots),
            glook: Cells::new(slots),
            gfresh: Cells::new(slots),
            gpos: Cells::new(slots),
            jump: Cells::new(slots),
            gjump: Cells::new(slots),
            pid: Cells::new(slots),
            px: Cells::new(slots),
            py: Cells::new(slots),
            hist: Hist::new(slots),
        }
    }

    pub fn slots(&self) -> usize {
        self.alive.len()
    }

    /// Counting sort of every live slot into cell order, and within a cell by x in steps of X_STEP (one counting pass
    /// by x first, kept by the stable cell pass), so every grid row is in x order to within X_STEP. Leader only,
    /// phase B. Returns how many live slots there are and how many changed their look lately.
    pub unsafe fn build_grid(&self, scratch: &mut [Vec<(u32, u32)>; 2], step: u32, tick: u32) -> (usize, usize) {
        let [pre, order] = scratch;
        pre.clear();
        let start = self.cell_start.slice_mut();
        start.fill(0);
        let mut by_x = [0u32; X_STEPS + 1];
        let (alive, xs, ys, ids) = (self.alive.slice(), self.x.slice(), self.y.slice(), self.id.slice());
        let (jump, pid, px, py) = (self.jump.slice_mut(), self.pid.slice_mut(), self.px.slice_mut(), self.py.slice_mut());
        let h = &self.hist;
        let slots = alive.len();
        let t = (step as usize % RING) * slots;
        let (rx, ry, rid, events, ev) = (h.rx.slice_mut(), h.ry.slice_mut(), h.rid.slice_mut(), h.events.slice_mut(), h.ev.slice_mut());
        let (mut moved, mut n_ev) = (0f32, 0usize);
        for s in 0..slots {
            if alive[s] != 0 {
                let (x, y) = (xs[s], ys[s]);
                let cx = cell_idx(x);
                let c = cell_idx(y) * GRID + cx;
                let xb = (((x - cx as f32 * CELL) * (X_STEPS as f32 / CELL)).max(0.0) as usize).min(X_STEPS - 1);
                start[c + 1] += 1;
                by_x[xb + 1] += 1;
                pre.push(((c << X_BITS | xb) as u32, s as u32));
                let (dx, dy) = (x - px[s], y - py[s]);
                let d2 = dx * dx + dy * dy;
                if pid[s] != ids[s] || d2 > JUMP * JUMP {
                    jump[s] = step;
                }
                if jump[s] == step {
                    events[t + n_ev] = s as u32;
                    n_ev += 1;
                    ev[s] = step;
                } else {
                    moved = moved.max(d2);
                }
                (rx[t + s], ry[t + s], rid[t + s]) = (x, y, ids[s]);
                (pid[s], px[s], py[s]) = (ids[s], x, y);
            } else {
                if pid[s] != 0 {
                    events[t + n_ev] = s as u32;
                    n_ev += 1;
                    ev[s] = step;
                }
                rid[t + s] = 0;
                pid[s] = 0;
            }
        }
        h.moved.set(step as usize % RING, moved.sqrt());
        h.n_events.set(step as usize % RING, n_ev as u32);
        for i in 1..by_x.len() {
            by_x[i] += by_x[i - 1];
        }
        order.clear();
        order.resize(pre.len(), (0, 0));
        for &(k, s) in pre.iter() {
            let b = &mut by_x[k as usize & (X_STEPS - 1)];
            order[*b as usize] = (k >> X_BITS, s);
            *b += 1;
        }
        for i in 1..start.len() {
            start[i] += start[i - 1];
        }
        let n = order.len();
        let at = pre;
        at.clear();
        at.resize(n, (0, 0));
        for &(c, s) in order.iter() {
            let c = c as usize;
            let p = start[c] as usize;
            start[c] += 1;
            at[p].0 = s;
        }
        for i in (1..start.len()).rev() {
            start[i] = start[i - 1];
        }
        start[0] = 0;
        let (gx, gy, gid, grec, gslot) =
            (self.gx.slice_mut(), self.gy.slice_mut(), self.gid.slice_mut(), self.grec.slice_mut(), self.gslot.slice_mut());
        let recs = self.rec.slice();
        let (looks, until, glook, gfresh, gpos) = (self.look.slice(), self.look_until.slice(), self.glook.slice_mut(), self.gfresh.slice_mut(), self.gpos.slice_mut());
        let gjump = self.gjump.slice_mut();
        let back = (step.wrapping_sub(crate::view::FAR_EVERY) as usize % RING) * slots;
        let (hgx, hgy) = (h.gx.slice_mut(), h.gy.slice_mut());
        for p in 0..n {
            let s = at[p].0 as usize;
            hgx[p] = rx[back + s];
            hgy[p] = ry[back + s];
        }
        let mut fresh = 0;
        for p in 0..n {
            let s = at[p].0 as usize;
            gx[p] = xs[s];
            gy[p] = ys[s];
            gid[p] = ids[s];
            grec[p] = recs[s];
            gslot[p] = s as u32;
            glook[p] = looks[s];
            gfresh[p] = (tick < until[s]) as u8;
            fresh += gfresh[p] as usize;
            gpos[s] = p as u32;
            gjump[p] = jump[s];
        }
        (order.len(), fresh)
    }
}
