"""Exercise unreliable delivery order and reliable window growth on a running server."""
import secrets
import socket
import struct
import sys


def frames(data):
    while len(data) >= 2:
        length, = struct.unpack_from("<H", data)
        if not length:
            break
        assert 2 + length <= len(data)
        yield data[2], data[3:2 + length]
        data = data[2 + length:]


def connect(sock):
    nonce = secrets.token_bytes(8)
    sock.send(b"\x01" + nonce + bytes(23))
    while True:
        answer = sock.recv(1400)
        if len(answer) == 17 and answer[:9] == b"\x02" + nonce:
            break
    sock.send(b"\x03" + answer[1:])
    while True:
        answer = sock.recv(1400)
        if len(answer) == 13 and answer[:9] == b"\x04" + nonce:
            return struct.unpack_from("<I", answer, 9)[0]


def send(sock, session, ack, next_seq, seq=None, payload=b""):
    header = struct.pack("<BIIIIBBH", 5, session, ack, 0, next_seq, 0, 1, int(seq is not None))
    chunk = struct.pack("<IH", seq, len(payload)) + payload if seq is not None else b""
    sock.send(header + chunk)


def wait_tick(sock, session, client_ack, seen, rejected):
    while True:
        data = sock.recv(1400)
        if len(data) < 21 or data[0] != 5:
            continue
        owner, ack, tick, next_seq, _, _, chunks = struct.unpack_from("<IIIIBBH", data, 1)
        if owner != session:
            continue
        body = data[21:]
        for _ in range(chunks):
            seq, size = struct.unpack_from("<IH", body)
            assert len(body) >= 6 + size
            if seq not in seen:
                for op, msg in frames(body[6:6 + size]):
                    if op == 0x88 and msg == bytes((4, 16)):
                        rejected.add(seq)
            seen.add(seq)
            body = body[6 + size:]
        for op, msg in frames(body):
            if op == 0x87 and ack >= client_ack:
                closed, move = struct.unpack_from("<II", msg)
                assert tick == closed
                return next_seq, move


def run(host, port):
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        sock.connect((host, port))
        sock.settimeout(4)
        first = connect(sock)
        seen, rejected = set(), set()
        # Deliver MOVE before HELLO, then duplicate it. The server must drain
        # the buffered command exactly once and acknowledge both sequences.
        move = struct.pack("<HBIff", 13, 2, 81234, 0, 0)
        send(sock, first, 1, 3, 2, move)
        send(sock, first, 1, 3, 2, move)
        send(sock, first, 1, 3, 1, b"\x07\x00\x01\x05Guest")
        _, applied = wait_tick(sock, first, 3, seen, rejected)
        assert applied == 81234
        # Each tick commits one numbered reply. Holding its ACK at 1 grows
        # the window through 8, 16 and 32, without reaching the limit of 64.
        for seq in range(3, 43):
            layer = struct.pack("<HBIB", 6, 4, seq, 1)
            send(sock, first, 1, seq + 1, seq, layer)
            outgoing, _ = wait_tick(sock, first, seq + 1, seen, rejected)
        assert outgoing > 33 and seen == set(range(1, outgoing))
        assert len(rejected) == 40
        send(sock, first, outgoing, 43)
        sock.send(struct.pack("<BI", 6, first))
        for _ in range(20):
            data = sock.recv(1400)
            if data == struct.pack("<BI", 6, first):
                break
        else:
            raise RuntimeError("The original session did not close")
        second = connect(sock)
        assert second != first
        send(sock, second, 1, 2, 1, b"\x07\x00\x01\x05Guest")
        _, applied = wait_tick(sock, second, 2, set(), set())
        assert applied == 0
        sock.send(struct.pack("<BI", 6, second))


if __name__ == "__main__":
    run(sys.argv[1] if len(sys.argv) > 1 else "127.0.0.1",
        int(sys.argv[2]) if len(sys.argv) > 2 else 7000)
    print("Reordered MOVE, cumulative ACK, 40 reliable replies and reconnect passed")
