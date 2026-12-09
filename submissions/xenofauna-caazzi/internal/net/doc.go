// Package net is the Xenofauna UDP transport: the stateless cookie
// handshake, per-address sessions, and the reliable/unreliable lane on top of
// the frozen codec in internal/proto.
//
// A Server binds Config.Ports sockets starting at Config.Port. Each socket has
// exactly one reader goroutine and one writer goroutine; a single scheduler
// goroutine drives retransmits, acks and timeouts. The engine never shares a
// goroutine with the transport: its Handler callbacks run on the socket reader
// goroutines and its Send* methods may be called from any goroutine.
//
// # Engine contract
//
// The engine drives the 20 Hz tick and stamps every DATA datagram. For each
// tick T it calls, in this order:
//
//	s.BeginTick(T)
//	for every session: s.SendReliable(id, reliableFrames[T])
//	for every session: s.SendUnreliable(id, stateFrames[T])
//	for every session: s.SendUnreliable(id, tickEndFrame[T])
//	s.EndTick()
//
// EndTick packs each session's queued reliable messages and unreliable frames
// into one or more DATA segments whose header names T, with seg 0..nseg-1, so
// the client can reassemble the snapshot. Reliable frames are packed before
// unreliable frames, matching the contract (reliable, STATE, TICK_END).
//
// SendReliable may be called outside a tick (for example WELCOME while handling
// HELLO). Such messages are sent promptly as standalone DATA datagrams that
// name the last completed tick and carry no unreliable frames, exactly as the
// contract requires for traffic outside a snapshot. SendUnreliable outside
// BeginTick/EndTick is ignored: unreliable frames may only travel inside a
// snapshot.
//
// Retransmits, standalone acks and standalone reliable frames never carry
// unreliable frames and always name the last completed tick.
//
// The transport builds WELCOME from Handler.Join's return values. All other
// server frames (STATE, LEAVE, INFO, RESULT, HOTSPOT, TICK_END) are built by
// the engine and handed in as already encoded frames.
package net
