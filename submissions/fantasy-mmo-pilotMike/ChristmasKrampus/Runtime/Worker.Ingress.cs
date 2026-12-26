using System.Buffers.Binary;
using ChristmasKrampus.Contracts;
using ChristmasKrampus.Net;
using ChristmasKrampus.Sessions;
using ChristmasKrampus.Simulation;
using ChristmasKrampus.Transport;

namespace ChristmasKrampus.Runtime;

/// <summary>
/// Ingress (P1): <c>recvmmsg</c> on own sockets until empty, the stateless cookie handshake, DATA parsing
/// and the reliable receive cursor. Ported from the old <c>IngressRouter</c> + <c>ReliablePipe</c>, minus
/// the lanes: inputs are parked on the session and applied later in P1 in the contract order.
/// </summary>
public sealed partial class Worker
{
    private long _unixNow;

    private void PollIngress(uint tick)
    {
        var io = _world.Io;
        if (io is null)
            return;
        foreach (var port in Ports)
        {
            while (true)
            {
                var count = io.Receive(port, _recv);
                for (var i = 0; i < count; i++)
                {
                    var len = _recv.Lengths[i];
                    if (len > 0)
                        HandleDatagram(port, _recv.Buffer(i, len), _recv.Ids[i], tick);
                }

                if (count < RecvVectors.Batch)
                    break;
            }
        }
    }

    /// <summary>Route one received datagram. Internal for tests.</summary>
    internal void HandleDatagram(int port, ReadOnlySpan<byte> d, in EndpointId from, uint tick)
    {
        Stats.RxDatagrams++;
        Stats.RxBytes += d.Length;
        if (d.Length == 0)
            return;
        switch (d[0])
        {
            case Opcodes.UdpHello when d.Length >= Opcodes.HelloMinBytes:
                HandleHello(port, d, from);
                break;
            case Opcodes.UdpConnect when d.Length >= Opcodes.ConnectBytes:
                HandleConnect(port, d, from, tick);
                break;
            case Opcodes.UdpData:
                HandleData(port, d, from, tick);
                break;
            case Opcodes.UdpBye when d.Length >= Opcodes.ByeBytes:
                HandleBye(port, d, from, tick);
                break;
        }
    }

    private void HandleHello(int port, ReadOnlySpan<byte> d, in EndpointId from)
    {
        var nonce = BinaryPrimitives.ReadUInt64LittleEndian(d.Slice(1));
        var cookie = _world.Cookies.Cookie(from, nonce, _world.Cookies.Epoch(_unixNow));
        Span<byte> reply = stackalloc byte[Opcodes.ChallengeBytes];
        reply[0] = Opcodes.UdpChallenge;
        BinaryPrimitives.WriteUInt64LittleEndian(reply.Slice(1), nonce);
        BinaryPrimitives.WriteUInt64LittleEndian(reply.Slice(9), cookie);
        _world.Io!.SendRaw(port, from, reply);
    }

    private void SendAccept(int port, in EndpointId to, ulong nonce, uint sessionId)
    {
        Span<byte> reply = stackalloc byte[Opcodes.AcceptBytes];
        reply[0] = Opcodes.UdpAccept;
        BinaryPrimitives.WriteUInt64LittleEndian(reply.Slice(1), nonce);
        BinaryPrimitives.WriteUInt32LittleEndian(reply.Slice(9), sessionId);
        _world.Io?.SendRaw(port, to, reply);
    }

    private void HandleConnect(int port, ReadOnlySpan<byte> d, in EndpointId from, uint tick)
    {
        var nonce = BinaryPrimitives.ReadUInt64LittleEndian(d.Slice(1));
        var cookie = BinaryPrimitives.ReadUInt64LittleEndian(d.Slice(9));
        if (!_world.Cookies.Validate(from, nonce, cookie, _unixNow))
            return;

        var map = _byEndpoint[port]!;
        if (map.TryGetValue(from, out var existingSlot))
        {
            var existing = _world.Sessions[existingSlot]!;
            if (existing.Nonce == nonce)
            {
                // A retried CONNECT (the ACCEPT was lost): same session, same answer.
                SendAccept(port, from, nonce, existing.SessionId);
                return;
            }

            // A new connection from the same address replaces the old session.
            CloseSession(existing);
        }

        if (!_freeSlots.TryPop(out var slot))
        {
            Stats.SlotCapRefused++;
            return;
        }

        var s = _world.Sessions[slot]!;
        s.Reset(Pool);
        s.PortIndex = port;
        s.SessionId = _world.Cookies.AllocateSessionId(from, nonce);
        s.Nonce = nonce;
        s.Endpoint = from;
        s.ConnectedTick = tick;
        s.LastActivityTick = tick;
        _players.State[slot] = SlotState.Connected;
        _players.Id[slot] = 0;
        if (slot >= SlotHighWater)
            SlotHighWater = slot + 1;
        map[from] = slot;
        AddToPort(s);
        Stats.Connects++;
        SendAccept(port, from, nonce, s.SessionId);
    }

    private void HandleBye(int port, ReadOnlySpan<byte> d, in EndpointId from, uint tick)
    {
        var sessionId = BinaryPrimitives.ReadUInt32LittleEndian(d.Slice(1));
        if (!_byEndpoint[port]!.TryGetValue(from, out var slot))
            return;
        var s = _world.Sessions[slot]!;
        if (s.SessionId != sessionId)
            return;
        s.LastActivityTick = tick;
        CloseSession(s);
    }

    private void HandleData(int port, ReadOnlySpan<byte> d, in EndpointId from, uint tick)
    {
        if (!Wire.TryParseDataHeader(d, out var sessionId, out var ack, out _, out _, out _, out _, out var nrel, out var offset))
            return;
        if (!_byEndpoint[port]!.TryGetValue(from, out var slot))
            return;
        var s = _world.Sessions[slot]!;
        if (s.SessionId != sessionId || _players.State[slot] == SlotState.Closing)
            return;

        s.LastActivityTick = tick;
        // The ack is applied even when the rest of the datagram is discarded (Plan.md §2).
        if (ack > s.PeerAck)
        {
            s.PeerAck = ack;
            s.Out.TrimBelow(ack, Pool);
        }

        for (var i = 0; i < nrel; i++)
        {
            if (offset + 6 > d.Length)
            {
                DropMalformed(s);
                return;
            }

            var seq = BinaryPrimitives.ReadUInt32LittleEndian(d.Slice(offset));
            var len = BinaryPrimitives.ReadUInt16LittleEndian(d.Slice(offset + 4));
            offset += 6;
            if (offset + len > d.Length)
            {
                DropMalformed(s);
                return;
            }

            if (!ReceiveBody(s, seq, d.Slice(offset, len)))
                return;
            offset += len;
        }

        // Unreliable client frames (the tail) carry nothing the core needs; they are ignored like the old server.
    }

    private void DropMalformed(Session s)
    {
        Stats.Malformed++;
        CloseSession(s);
    }

    /// <summary>
    /// One reliable body (Plan.md §8): validated whole, MOVE parked at once (greatest MOVE seq wins, even from a
    /// duplicate or early body), then sequenced: a duplicate is ignored, an early body waits in the ooo buffer,
    /// the next body applies its frames once and advances the cursor, then drains any buffered successors.
    /// Returns false when the session was dropped for a malformed core frame.
    /// </summary>
    internal bool ReceiveBody(Session s, uint seq, ReadOnlySpan<byte> body)
    {
        if (!ValidateAndParkMoves(s, body))
        {
            DropMalformed(s);
            return false;
        }

        if (seq < s.RecvNext)
            return true;
        if (seq > s.RecvNext)
        {
            s.Ooo.Store(seq, body, Pool);
            return true;
        }

        ApplyBody(s, body);
        s.RecvNext++;
        while (s.Ooo.TryTake(s.RecvNext, out var buf, out var len))
        {
            ApplyBody(s, buf.AsSpan(0, len));
            Pool.Return(buf);
            s.RecvNext++;
        }

        return true;
    }

    /// <summary>
    /// Malformed core content (IngressRouter rules): unknown opcode below 0xA0, wrong payload size, a HELLO
    /// whose str does not fill the payload, a non-finite MOVE, a zero length, or trailing non-zero bytes.
    /// CAST (2-byte aim) and demo TELEPORT (empty payload) are the extensions ingress accepts. Other 0xA0–0xFF frames are skipped.
    /// </summary>
    private bool ValidateAndParkMoves(Session s, ReadOnlySpan<byte> body)
    {
        var reader = new Wire.FrameReader(body);
        while (reader.MoveNext())
        {
            var op = reader.Opcode;
            if (op >= Opcodes.ExtFirst)
            {
                if (op == Opcodes.Teleport && reader.Payload.Length != 0)
                    return false;
                if (op == Opcodes.Cast && reader.Payload.Length != 2)
                    return false;
                continue;
            }

            var payload = reader.Payload;
            switch (op)
            {
                case Opcodes.Hello:
                    if (payload.Length < 1 || payload.Length != 1 + payload[0])
                        return false;
                    break;
                case Opcodes.Move:
                {
                    if (payload.Length != 12)
                        return false;
                    var moveSeq = BinaryPrimitives.ReadUInt32LittleEndian(payload);
                    var dx = BinaryPrimitives.ReadSingleLittleEndian(payload.Slice(4));
                    var dy = BinaryPrimitives.ReadSingleLittleEndian(payload.Slice(8));
                    if (!float.IsFinite(dx) || !float.IsFinite(dy))
                        return false;
                    if (!s.HasMove || moveSeq > s.MoveSeq)
                    {
                        s.HasMove = true;
                        s.MoveSeq = moveSeq;
                        s.MoveDx = dx;
                        s.MoveDy = dy;
                    }

                    break;
                }
                case Opcodes.Use:
                    if (payload.Length != 4)
                        return false;
                    break;
                case Opcodes.Layer:
                    if (payload.Length != 5)
                        return false;
                    break;
                default:
                    return false;
            }
        }

        return reader.StoppedClean;
    }

    /// <summary>Apply the frames of an in-order body once: park HELLO, USE, LAYER, CAST and TELEPORT (MOVE was parked on receipt).</summary>
    private static void ApplyBody(Session s, ReadOnlySpan<byte> body)
    {
        var reader = new Wire.FrameReader(body);
        while (reader.MoveNext())
        {
            var payload = reader.Payload;
            switch (reader.Opcode)
            {
                case Opcodes.Hello:
                {
                    var n = payload[0];
                    payload.Slice(1, n).CopyTo(s.HelloName);
                    s.HelloNameLength = n;
                    s.HelloParked = true;
                    break;
                }
                case Opcodes.Use:
                    s.ParkedUses.Add(BinaryPrimitives.ReadUInt32LittleEndian(payload));
                    break;
                case Opcodes.Layer:
                    s.ParkedLayers.Add(payload[4]);
                    break;
                case Opcodes.Cast:
                    s.ParkedCasts.Add(BinaryPrimitives.ReadInt16LittleEndian(payload));
                    break;
                case Opcodes.Teleport:
                    s.ParkedTeleport = true;
                    break;
            }
        }
    }

    private void AddToPort(Session s)
    {
        var port = s.PortIndex;
        ref var list = ref _portSlots[port];
        var count = _portSlotCount[port];
        if (count == list!.Length)
            Array.Resize(ref list, count * 2);
        list[count] = s.Slot;
        s.PortListIndex = count;
        _portSlotCount[port] = count + 1;
    }

    private void RemoveFromPort(Session s)
    {
        var port = s.PortIndex;
        var list = _portSlots[port]!;
        var last = --_portSlotCount[port];
        var at = s.PortListIndex;
        if (at != last)
        {
            var moved = list[last];
            list[at] = moved;
            _world.Sessions[moved]!.PortListIndex = at;
        }

        s.PortListIndex = -1;
    }

    /// <summary>
    /// Mark a session closing (BYE, timeout, malformed, replaced, backlog). Its endpoint is unmapped now so a
    /// reconnect gets a fresh session. A welcomed player leaves the grid this tick and keeps its slot until
    /// every viewer has had a stripe walk (all four residues), which emits LEAVE to whoever still lists it.
    /// Must run in P1 (before P2); P3 uses <see cref="Session.PendingClose"/>.
    /// </summary>
    private void CloseSession(Session s)
    {
        var slot = s.Slot;
        var state = _players.State[slot];
        if (state is SlotState.Free or SlotState.Closing)
            return;
        var map = _byEndpoint[s.PortIndex]!;
        if (map.TryGetValue(s.Endpoint, out var mapped) && mapped == slot)
            map.Remove(s.Endpoint);
        s.CloseResidues = state == SlotState.Welcomed ? (byte)0xF : (byte)0;
        _players.State[slot] = SlotState.Closing;
        _closing.Add(slot);
        Stats.Closes++;
    }

    /// <summary>Start of P1: free closers whose LEAVE fan-out is complete, and apply closes requested in P3.</summary>
    private void FreeFinishedClosers()
    {
        var write = 0;
        for (var i = 0; i < _closing.Count; i++)
        {
            var slot = _closing.Items[i];
            var s = _world.Sessions[slot]!;
            if (s.CloseResidues != 0)
            {
                _closing.Items[write++] = slot;
                continue;
            }

            RemoveFromPort(s);
            OnSlotFreed(s);
            s.Reset(Pool);
            _players.State[slot] = SlotState.Free;
            _players.Id[slot] = 0;
            _freeSlots.Push(slot);
        }

        _closing.Count = write;
    }
}
