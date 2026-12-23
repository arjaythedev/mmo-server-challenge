using System.Buffers.Binary;
using System.Net;
using System.Net.Sockets;
using System.Threading.Channels;
using FantasyPilotMike.Hosting;
using FantasyPilotMike.Net;

namespace FantasyPilotMike.Transport;

/// <summary>
/// Cookie check and lane writes for one port. The receive thread is the only caller.
/// Steady-state DATA parses the socket buffer in place: no payload copy, no endpoint
/// string, and no delegate per reliable body.
/// </summary>
internal sealed class IngressRouter
{
    private readonly int _portIndex;
    private readonly CookieJar _cookies;
    private readonly ChannelWriter<MoveInput> _moves;
    private readonly ChannelWriter<ReliableInput> _reliable;
    private readonly LaneStats _stats;
    private readonly Dictionary<EndpointId, LocalSession> _sessions = new();

    public IngressRouter(
        int portIndex,
        CookieJar cookies,
        ChannelWriter<MoveInput> moves,
        ChannelWriter<ReliableInput> reliable,
        LaneStats stats)
    {
        _portIndex = portIndex;
        _cookies = cookies;
        _moves = moves;
        _reliable = reliable;
        _stats = stats;
    }

    private volatile bool _paused;
    private int _pausedEpoch;

    public bool Paused
    {
        get
        {
            if (!_paused)
                return false;
            if (Volatile.Read(ref _pausedEpoch) != IngressResume.Epoch)
            {
                _paused = false;
                return false;
            }

            return true;
        }
    }

    public void Resume() => _paused = false;

    /// <summary>Returns false when the reliable lane is full and the socket should stop reading.</summary>
    public bool Handle(ReadOnlySpan<byte> bytes, in EndpointId id, IPEndPoint? endpoint, Socket socket)
    {
        GameMetrics.NoteIngressDatagram();
        if (bytes.Length == 0)
            return !Paused;

        switch (bytes[0])
        {
            case Opcodes.UdpHello when bytes.Length >= Opcodes.HelloMinBytes && endpoint is not null:
                HandleHello(endpoint, bytes, socket);
                break;
            case Opcodes.UdpConnect when bytes.Length >= Opcodes.ConnectBytes && endpoint is not null:
                HandleConnect(id, endpoint, bytes, socket);
                break;
            case Opcodes.UdpData:
                HandleData(id, bytes);
                break;
            case Opcodes.UdpBye when bytes.Length >= Opcodes.ByeBytes:
                HandleBye(id, bytes);
                break;
        }

        return !Paused;
    }

    private void HandleHello(IPEndPoint endpoint, ReadOnlySpan<byte> bytes, Socket socket)
    {
        var nonce = BinaryPrimitives.ReadUInt64LittleEndian(bytes.Slice(1));
        var cookie = _cookies.Cookie(endpoint, nonce, _cookies.Epoch(DateTimeOffset.UtcNow.ToUnixTimeSeconds()));
        Reply(socket, endpoint, Wire.Challenge(nonce, cookie));
    }

    private void HandleConnect(in EndpointId id, IPEndPoint endpoint, ReadOnlySpan<byte> bytes, Socket socket)
    {
        var nonce = BinaryPrimitives.ReadUInt64LittleEndian(bytes.Slice(1));
        var cookie = BinaryPrimitives.ReadUInt64LittleEndian(bytes.Slice(9));
        var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        if (!_cookies.Validate(endpoint, nonce, cookie, now))
            return;

        if (_sessions.TryGetValue(id, out var existing) && existing.Nonce == nonce)
        {
            Reply(socket, endpoint, Wire.Accept(nonce, existing.SessionId));
            return;
        }

        if (existing is not null)
        {
            EnqueueOrPause(new ReliableInput(existing.SessionId, ReliableKind.Bye, 0, 0, 0, null, null));
            _sessions.Remove(id);
        }

        var sessionId = _cookies.AllocateSessionId(endpoint, nonce);
        _sessions[id] = new LocalSession(sessionId, nonce);
        if (!EnqueueOrPause(new ReliableInput(sessionId, ReliableKind.Connect, 0, 0, 0, endpoint, null)))
            return;
        Reply(socket, endpoint, Wire.Accept(nonce, sessionId));
    }

    private void HandleBye(in EndpointId id, ReadOnlySpan<byte> bytes)
    {
        var sessionId = BinaryPrimitives.ReadUInt32LittleEndian(bytes.Slice(1));
        if (!_sessions.TryGetValue(id, out var local) || local.SessionId != sessionId)
            return;
        _sessions.Remove(id);
        EnqueueOrPause(new ReliableInput(sessionId, ReliableKind.Bye, 0, 0, 0, null, null));
    }

    private void HandleData(in EndpointId id, ReadOnlySpan<byte> bytes)
    {
        if (!Wire.TryParseDataHeader(
                bytes,
                out var session,
                out var ack,
                out _,
                out _,
                out _,
                out _,
                out var nrel,
                out var offset))
            return;

        if (!_sessions.TryGetValue(id, out var local) || local.SessionId != session)
            return;

        if (!EnqueueOrPause(new ReliableInput(session, ReliableKind.Ack, 0, ack, 0, null, null)))
            return;

        for (var i = 0; i < nrel; i++)
        {
            if (offset + 6 > bytes.Length)
            {
                SignalMalformed(session);
                return;
            }

            var seq = BinaryPrimitives.ReadUInt32LittleEndian(bytes.Slice(offset));
            var len = BinaryPrimitives.ReadUInt16LittleEndian(bytes.Slice(offset + 4));
            offset += 6;
            if (offset + len > bytes.Length)
            {
                SignalMalformed(session);
                return;
            }

            var body = bytes.Slice(offset, len);
            offset += len;
            if (!DeliverReliable(session, seq, body))
                return;
        }

        _ = _portIndex;
    }

    private bool DeliverReliable(uint sessionId, uint seq, ReadOnlySpan<byte> body)
    {
        var ok = true;
        var malformed = false;
        var reader = new Wire.FrameReader(body);
        while (reader.MoveNext())
        {
            // ADR-013: CAST and demo TELEPORT are the extensions ingress accepts. Other 0xA0–0xFF stay ignored.
            if (reader.Opcode >= Opcodes.ExtFirst
                && reader.Opcode != Opcodes.Cast
                && reader.Opcode != Opcodes.Teleport)
                continue;

            switch (reader.Opcode)
            {
                case Opcodes.Teleport:
                    if (reader.Payload.Length != 0)
                    {
                        malformed = true;
                        ok = false;
                        break;
                    }

                    ok = EnqueueOrPause(new ReliableInput(
                        sessionId, ReliableKind.Teleport, seq, 0, 0, null, null));
                    break;

                case Opcodes.Cast:
                    if (reader.Payload.Length != 2)
                    {
                        malformed = true;
                        ok = false;
                        break;
                    }

                    var castAim = BinaryPrimitives.ReadInt16LittleEndian(reader.Payload);
                    ok = EnqueueOrPause(new ReliableInput(
                        sessionId, ReliableKind.Cast, seq, 0, 0, null, null, Aim: castAim));
                    break;

                case Opcodes.Hello:
                    if (!Wire.TryReadStr(reader.Payload, out var name, out var consumed) || consumed != reader.Payload.Length)
                    {
                        malformed = true;
                        ok = false;
                        break;
                    }

                    ok = EnqueueOrPause(new ReliableInput(
                        sessionId, ReliableKind.GameHello, seq, 0, 0, null, name));
                    break;

                case Opcodes.Move:
                    if (reader.Payload.Length != 12)
                    {
                        malformed = true;
                        ok = false;
                        break;
                    }

                    var moveSeq = BinaryPrimitives.ReadUInt32LittleEndian(reader.Payload);
                    var dx = BinaryPrimitives.ReadSingleLittleEndian(reader.Payload.Slice(4));
                    var dy = BinaryPrimitives.ReadSingleLittleEndian(reader.Payload.Slice(8));
                    if (!float.IsFinite(dx) || !float.IsFinite(dy))
                    {
                        malformed = true;
                        ok = false;
                        break;
                    }

                    if (!_moves.TryWrite(new MoveInput(sessionId, moveSeq, dx, dy)))
                    {
                        _stats.NoteDroppedMove();
                        GameMetrics.NoteMoveDropped();
                    }

                    ok = EnqueueOrPause(new ReliableInput(
                        sessionId, ReliableKind.RecvAdvance, seq, 0, 0, null, null));
                    break;

                case Opcodes.Use:
                    if (reader.Payload.Length != 4)
                    {
                        malformed = true;
                        ok = false;
                        break;
                    }

                    var usePayloadSeq = BinaryPrimitives.ReadUInt32LittleEndian(reader.Payload);
                    ok = EnqueueOrPause(new ReliableInput(
                        sessionId, ReliableKind.Use, seq, 0, 0, null, null, usePayloadSeq));
                    break;

                case Opcodes.Layer:
                    if (reader.Payload.Length != 5)
                    {
                        malformed = true;
                        ok = false;
                        break;
                    }

                    ok = EnqueueOrPause(new ReliableInput(
                        sessionId, ReliableKind.Layer, seq, 0, reader.Payload[4], null, null));
                    if (ok)
                        GameMetrics.NoteLayerEnqueued();
                    break;

                default:
                    malformed = true;
                    ok = false;
                    break;
            }

            if (!ok)
                break;
        }

        if (!reader.StoppedClean || malformed)
        {
            SignalMalformed(sessionId);
            return false;
        }

        // One sequence number is the whole body, including an empty one.
        // A malformed body is not committed; the session is already closing.
        return EnqueueOrPause(new ReliableInput(
            sessionId, ReliableKind.ChunkCommit, seq, 0, 0, null, null));
    }

    private void SignalMalformed(uint sessionId)
    {
        EndpointId? found = null;
        foreach (var pair in _sessions)
        {
            if (pair.Value.SessionId != sessionId)
                continue;
            found = pair.Key;
            break;
        }

        if (found is { } key)
            _sessions.Remove(key);
        EnqueueOrPause(new ReliableInput(sessionId, ReliableKind.Malformed, 0, 0, 0, null, null));
    }

    private bool EnqueueOrPause(ReliableInput input)
    {
        if (_reliable.TryWrite(input))
            return true;
        Volatile.Write(ref _pausedEpoch, IngressResume.Epoch);
        _paused = true;
        _stats.NoteReliablePause();
        GameMetrics.NoteReliablePause();
        return false;
    }

    private static void Reply(Socket socket, EndPoint endpoint, byte[] datagram)
    {
        try
        {
            socket.SendTo(datagram, endpoint);
        }
        catch (SocketException)
        {
            GameMetrics.NoteUdpSendFailed();
        }
        catch (ObjectDisposedException)
        {
            GameMetrics.NoteUdpSendFailed();
        }
    }

    private sealed record LocalSession(uint SessionId, ulong Nonce);
}
