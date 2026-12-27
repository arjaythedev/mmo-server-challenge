package net

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/binary"
	"net"
	"time"

	"xenofauna/internal/proto"
)

// cookieEpoch is the lifetime of a cookie in seconds. A cookie is valid in the
// epoch it was minted and in the immediately previous one.
const cookieEpoch = 10 * time.Second

// cookieKeySize is the per-process HMAC key size.
const cookieKeySize = 32

// cookieEpochFor returns the epoch index for t.
func cookieEpochFor(t time.Time) uint64 {
	return uint64(t.UnixNano() / int64(cookieEpoch))
}

// cookieFor mints the stateless cookie for addr, nonce and the epoch of now.
func (s *Server) cookieFor(addr *net.UDPAddr, nonce uint64, now time.Time) uint64 {
	return s.cookieAt(addr, nonce, cookieEpochFor(now))
}

// cookieAt mints the cookie for an explicit epoch.
func (s *Server) cookieAt(addr *net.UDPAddr, nonce uint64, epoch uint64) uint64 {
	mac := hmac.New(sha256.New, s.key[:])
	var ip [16]byte
	copy(ip[:], addr.IP.To16())
	mac.Write(ip[:])
	var port [2]byte
	binary.LittleEndian.PutUint16(port[:], uint16(addr.Port))
	mac.Write(port[:])
	var body [16]byte
	binary.LittleEndian.PutUint64(body[0:], nonce)
	binary.LittleEndian.PutUint64(body[8:], epoch)
	mac.Write(body[:])
	sum := mac.Sum(nil)
	return binary.LittleEndian.Uint64(sum[:8])
}

// verifyCookie accepts a cookie from the current or previous epoch. The
// comparison is constant time. A restart generates a new key, so old cookies
// stop validating.
func (s *Server) verifyCookie(addr *net.UDPAddr, nonce, cookie uint64, now time.Time) bool {
	epoch := cookieEpochFor(now)
	if equalCookie(cookie, s.cookieAt(addr, nonce, epoch)) {
		return true
	}
	if epoch == 0 {
		return false
	}
	return equalCookie(cookie, s.cookieAt(addr, nonce, epoch-1))
}

func equalCookie(a, b uint64) bool {
	var ab, bb [8]byte
	binary.LittleEndian.PutUint64(ab[:], a)
	binary.LittleEndian.PutUint64(bb[:], b)
	return hmac.Equal(ab[:], bb[:])
}

// challengeFor builds the 17-byte CHALLENGE reply. It is always smaller than
// the 32-byte HELLO, so a spoofed source cannot amplify traffic.
func (s *Server) challengeFor(addr *net.UDPAddr, nonce uint64, now time.Time) []byte {
	return proto.AppendChallenge(nil, nonce, s.cookieFor(addr, nonce, now))
}
