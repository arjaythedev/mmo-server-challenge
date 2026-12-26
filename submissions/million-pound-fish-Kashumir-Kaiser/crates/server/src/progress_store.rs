//! Lazy, exact indexed progression rows. Both layouts share the
//! untouched default state; sparse rows promote once occupancy grows.
//! No gameplay-visible identity or counters are compressed.
use std::sync::OnceLock;

#[derive(Debug)]
struct SparseRows<T> {
    mask:u64,
    rows:Vec<T>,
}
#[derive(Debug)]
enum Storage<T,const N:usize> {
    Dense(Option<Box<[T;N]>>),
    Sparse(Option<Box<SparseRows<T>>>),
}
#[derive(Debug)]
pub(crate) struct ProgressRows<T,const N:usize> {
    storage:Storage<T,N>,
}
fn configured_sparse()->bool {
    static SPARSE:OnceLock<bool>=OnceLock::new();
    *SPARSE.get_or_init(||match std::env::var("TIDE_PROGRESS_ROWS").as_deref().unwrap_or("dense"){
        "dense"=>false,"sparse"=>true,
        v=>panic!("unknown TIDE_PROGRESS_ROWS={v}; use dense or sparse"),
    })
}
impl<T,const N:usize> Default for ProgressRows<T,N> {
    fn default()->Self{Self::new(configured_sparse())}
}
impl<T,const N:usize> ProgressRows<T,N> {
    pub(crate) fn new(sparse:bool)->Self{
        assert!(N>0&&N<=64);
        Self{storage:if sparse{Storage::Sparse(None)}else{Storage::Dense(None)}}
    }
    #[inline]
    fn rank(mask:u64,bit:u64)->usize {
        (mask&(bit-1)).count_ones() as usize
    }
    #[inline]
    pub(crate) fn get(&self,index:usize)->Option<&T> {
        if index>=N{return None;}
        match &self.storage{
            Storage::Dense(rows)=>rows.as_deref().map(|r|&r[index]),
            Storage::Sparse(rows)=>{
                let rows=rows.as_deref()?;
                let bit=1u64<<index;
                if rows.mask&bit==0{None}
                else{Some(&rows.rows[Self::rank(rows.mask,bit)])}
            }
        }
    }
    // Implicit default rows are absent only in sparse or untouched
    // storage. Consumers of this iterator must treat them as the
    // identity element of their aggregation.
    pub(crate) fn stored(&self)->&[T]{
        match &self.storage {
            Storage::Dense(Some(rows))=>&rows[..],
            Storage::Sparse(Some(rows))=>&rows.rows,
            _=>&[],
        }
    }
    #[cfg(test)]
    pub(crate) fn allocated(&self)->bool {
        match &self.storage{
            Storage::Dense(rows)=>rows.is_some(),
            Storage::Sparse(rows)=>rows.is_some(),
        }
    }
}
impl<T:Copy+Default,const N:usize> ProgressRows<T,N>{
    #[inline]
    pub(crate) fn entry(&mut self,index:usize)->&mut T {
        assert!(index<N);
        let bit=1u64<<index;
        // At half occupancy, the next missing row promotes to the full
        // array; no repeated conversion or sparse insertion at maturity.
        let promote=match &self.storage{
            Storage::Sparse(Some(rows))=>rows.mask&bit==0&&rows.rows.len()>=N/2,
            _=>false,
        };
        if promote {
            let old=std::mem::replace(&mut self.storage,Storage::Dense(None));
            let Storage::Sparse(Some(old))=old else{unreachable!()};
            let mut dense=Box::new([T::default();N]);
            let mut bits=old.mask;
            for &row in &old.rows{
                let i=bits.trailing_zeros() as usize;
                bits&=bits-1;dense[i]=row;
            }
            debug_assert_eq!(bits,0);
            self.storage=Storage::Dense(Some(dense));
        }
        match &mut self.storage {
            Storage::Dense(rows)=>&mut rows.get_or_insert_with(||Box::new([T::default();N]))[index],
            Storage::Sparse(rows)=>{
                let rows=rows.get_or_insert_with(||Box::new(SparseRows{mask:0,rows:Vec::new()}));
                let pos=Self::rank(rows.mask,bit);
                if rows.mask&bit==0 {
                    // Allocate before publishing the new bit. Rank and
                    // row ordering always refer to the same identities.
                    rows.rows.insert(pos,T::default());
                    rows.mask|=bit;
                }
                &mut rows.rows[pos]
            }
        }
    }
}

#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn sparse_rank_and_promotion_preserve_every_index(){
        for n in [48usize,57,64]{
            fn exercise<const N:usize>(){
                let mut a=ProgressRows::<u64,N>::new(true);
                let mut b=ProgressRows::<u64,N>::new(false);
                assert!(!a.allocated()&&!b.allocated());
                assert_eq!(a.get(N),None);
                // Odd multiplier is a permutation modulo 64; filter
                // to the valid indices and include the highest bit.
                let order=(0..64).map(|i|(i*37+63)%64).filter(|&i|i<N);
                for (count,i) in order.enumerate(){
                    *a.entry(i)=i as u64+1;*b.entry(i)=i as u64+1;
                    *a.entry(i)+=100;*b.entry(i)+=100;
                    for k in 0..N{
                        assert_eq!(a.get(k).copied().unwrap_or_default(),
                            b.get(k).copied().unwrap_or_default());
                    }
                    if count+1<=N/2{assert_eq!(a.stored().len(),count+1);}
                    else{assert_eq!(a.stored().len(),N);}
                }
                assert_eq!(a.stored(),b.stored());
            }
            match n{48=>exercise::<48>(),57=>exercise::<57>(),_=>exercise::<64>()}
        }
    }
}
