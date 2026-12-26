//! Stateless cookie handshake: CHALLENGE and ACCEPT datagram builders and
//! the per-process cookie keyed on (addr, nonce, epoch).

use std::hash::{BuildHasher, Hash, Hasher};
use std::net::SocketAddr;
use tide::udp::{K_ACCEPT, K_CHALLENGE};

pub struct Cookies(std::collections::hash_map::RandomState);

impl Cookies {
    pub fn new() -> Self {
        Cookies(Default::default())
    }

    pub fn make(&self, addr: SocketAddr, nonce: u64, epoch: u64) -> u64 {
        let mut h = self.0.build_hasher();
        (addr, nonce, epoch).hash(&mut h);
        h.finish()
    }

    /// Valid if made in the current epoch or the one before.
    pub fn check(&self, addr: SocketAddr, nonce: u64, cookie: u64, now_epoch: u64) -> bool {
        cookie == self.make(addr, nonce, now_epoch) || cookie == self.make(addr, nonce, now_epoch.wrapping_sub(1))
    }
}

pub fn challenge(nonce: u64, cookie: u64) -> [u8; 17] {
    let mut d = [0u8; 17];
    d[0] = K_CHALLENGE;
    d[1..9].copy_from_slice(&nonce.to_le_bytes());
    d[9..17].copy_from_slice(&cookie.to_le_bytes());
    d
}

pub fn accept_dgram(nonce: u64, session: u32) -> [u8; 13] {
    let mut d = [0u8; 13];
    d[0] = K_ACCEPT;
    d[1..9].copy_from_slice(&nonce.to_le_bytes());
    d[9..13].copy_from_slice(&session.to_le_bytes());
    d
}

/// Drive a `ClientConn` through HELLO, CHALLENGE, CONNECT, ACCEPT until open.
#[cfg(test)]
pub(crate) fn open_test_conn(nonce: u64, session: u32) -> tide::udp::ClientConn {
    use tide::udp::{ClientConn, HELLO_MIN, K_CONNECT, K_HELLO};
    let mut c = ClientConn::new(nonce);
    let mut sent = Vec::new();
    c.poll(std::time::Instant::now(), |d| sent.push(d.to_vec()));
    assert_eq!(sent.len(), 1);
    assert!(sent[0].len() >= HELLO_MIN && sent[0][0] == K_HELLO);
    let cookie = 0xC00C1E;
    let ch = challenge(nonce, cookie);
    assert!(ch.len() < sent[0].len()); // no amplification
    c.on_datagram(&ch, &mut Vec::new());
    sent.clear();
    c.poll(std::time::Instant::now(), |d| sent.push(d.to_vec()));
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0][0], K_CONNECT);
    assert_eq!(u64::from_le_bytes(sent[0][9..17].try_into().unwrap()), cookie);
    c.on_datagram(&accept_dgram(nonce, session), &mut Vec::new());
    assert!(c.is_open());
    c
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cookie_valid_now_and_previous_epoch_only() {
        let c = Cookies::new();
        let a: SocketAddr = "1.2.3.4:5000".parse().unwrap();
        let k = c.make(a, 9, 100);
        assert!(c.check(a, 9, k, 100));
        assert!(c.check(a, 9, k, 101));
        assert!(!c.check(a, 9, k, 102));
        assert!(!c.check("1.2.3.4:5001".parse().unwrap(), 9, k, 100));
        assert!(!c.check(a, 8, k, 100));
    }

    #[test]
    fn handshake_opens_clientconn() {
        assert!(open_test_conn(9, 77).is_open());
    }
}
