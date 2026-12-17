//go:build linux && amd64

package net

import (
	"net"
	"testing"

	"xenofauna/internal/obs"
)

// BenchmarkReadBatch64 measures the production raw receive path on a real
// loopback UDP socket: send 64 DATA datagrams, then drain and process them in
// full batches. Payloads use an unknown session so the cost is receive syscall,
// source parsing, batch dispatch and session lookup rather than game logic.
func BenchmarkReadBatch64(b *testing.B) {
	s, err := New(Config{Host: "127.0.0.1", Port: 0, Ports: 1, Obs: obs.New(false)})
	if err != nil {
		b.Fatal(err)
	}
	defer s.closeSockets()
	sock := s.sockets[0]
	if sock.rawConn == nil {
		b.Skip("raw receive path not active")
	}
	client, err := net.DialUDP("udp4", nil, sock.conn.LocalAddr().(*net.UDPAddr))
	if err != nil {
		b.Fatal(err)
	}
	defer client.Close()

	const batchSize = 64
	dgram := encodeClientData(0x00FFFFFF, 0, 0, 1, nil, nil, 0)

	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		b.StopTimer()
		for j := 0; j < batchSize; j++ {
			if _, err := client.Write(dgram); err != nil {
				b.Fatal(err)
			}
		}
		b.StartTimer()
		got := 0
		for got < batchSize {
			n, err := s.readRawBatch(sock)
			if err != nil {
				b.Fatal(err)
			}
			if n == 0 {
				continue
			}
			s.processReadBatch(sock, sock.rawRead.msgs, n)
			got += n
		}
	}
}
