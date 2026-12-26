//! Build-time cold-account layout. The control is a type alias, so its
//! Gear keeps the original inline field representation and no pointer
//! indirections. The alternative pays one optional pointer per record
//! and allocates the record only on mutation. Never share mutable data.
#[cfg(not(feature="compact-accounts"))]
pub(crate) type Cold<T>=T;

#[cfg(feature="compact-accounts")]
pub(crate) trait ColdDefault:Default+Sync+'static {
    fn shared_default()->&'static Self;
}
#[cfg(feature="compact-accounts")]
macro_rules! cold_default {
    ($($ty:ty),+ $(,)?)=>{$(
        impl ColdDefault for $ty {
            #[inline]
            fn shared_default()->&'static Self{
                static EMPTY:std::sync::OnceLock<$ty>=std::sync::OnceLock::new();
                EMPTY.get_or_init(<$ty>::default)
            }
        }
    )+};
}
#[cfg(feature="compact-accounts")]
cold_default!(
    crate::tavern::Book,
    crate::starter_economy::Book,
    crate::crew_contract::Book,
    crate::guild::Account,
    crate::social_safety::Safety,
    crate::chat::Rate,
    crate::trade::Rate,
    crate::duel::Record,
);

#[cfg(feature="compact-accounts")]
#[repr(transparent)]
pub(crate) struct Cold<T>(Option<Box<T>>);

#[cfg(feature="compact-accounts")]
impl<T> Default for Cold<T>{
    #[inline]
    fn default()->Self{Self(None)}
}
#[cfg(feature="compact-accounts")]
impl<T> From<T> for Cold<T>{
    #[inline]
    fn from(value:T)->Self{Self(Some(Box::new(value)))}
}
#[cfg(feature="compact-accounts")]
impl<T:ColdDefault> std::ops::Deref for Cold<T>{
    type Target=T;
    #[inline]
    fn deref(&self)->&T{
        match self.0.as_deref(){
            Some(value)=>value,
            None=>T::shared_default(),
        }
    }
}
#[cfg(feature="compact-accounts")]
impl<T:ColdDefault> std::ops::DerefMut for Cold<T>{
    #[inline]
    fn deref_mut(&mut self)->&mut T{
        self.0.get_or_insert_with(||Box::new(T::default())).as_mut()
    }
}

// Only use this for operations proven to be no-ops on default state.
// A normal attempted mutation (including a request-rate update) must
// go through DerefMut so its exact effects remain account-local.
#[cfg(feature="compact-accounts")]
#[inline]
pub(crate) fn with_materialized<T>(slot:&mut Cold<T>,f:impl FnOnce(&mut T)){
    if let Some(value)=slot.0.as_deref_mut(){f(value);}
}
#[cfg(not(feature="compact-accounts"))]
#[inline]
pub(crate) fn with_materialized<T>(slot:&mut Cold<T>,f:impl FnOnce(&mut T)){
    f(slot);
}

pub(crate) fn layout()->&'static str{
    if cfg!(feature="compact-accounts"){"compact"}else{"inline"}
}

#[cfg(all(test,feature="compact-accounts"))]
impl<T> Cold<T>{
    pub(crate) fn is_materialized(&self)->bool{self.0.is_some()}
}

#[cfg(all(test,feature="compact-accounts"))]
mod tests{
    use super::*;
    #[test]
    fn immutable_defaults_and_owned_mutations_are_isolated(){
        let mut a=Cold::<crate::social_safety::Safety>::default();
        let b=Cold::<crate::social_safety::Safety>::default();
        assert_eq!(std::mem::size_of_val(&a),std::mem::size_of::<usize>());
        assert!(std::ptr::eq(&*a,&*b));
        assert!(a.invites&&a.local_chat&&b.invites&&b.local_chat);
        assert!(!a.is_materialized()&&!b.is_materialized());
        a.set(0,false,false).unwrap();
        assert!(a.is_materialized());
        assert!(!b.is_materialized());
        assert!(!a.invites&&!a.local_chat);
        assert!(b.invites&&b.local_chat);
        assert_eq!((a.revision,b.revision),(1,0));
        let saved=std::mem::take(&mut a);
        assert!(!a.is_materialized()&&a.invites&&a.local_chat);
        a=saved;
        assert_eq!(a.revision,1);
        assert!(!a.invites&&!a.local_chat);
    }
}
