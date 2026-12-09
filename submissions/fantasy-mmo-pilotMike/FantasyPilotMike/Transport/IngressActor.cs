using System.Buffers.Binary;
using System.Linq;
using System.Net;
using System.Threading.Channels;
using Akka.Actor;
using Akka.IO;
using Akka.Util;
using FantasyPilotMike.Hosting;
using FantasyPilotMike.Net;

namespace FantasyPilotMike.Transport;

/// <summary>
/// One bound UDP port: stateless cookie, parse into lanes, immediate CHALLENGE/ACCEPT.
/// </summary>
public sealed class IngressActor : UntypedActor
{
    private readonly int _portIndex;
    private readonly int _port;
    private readonly CookieJar _cookies;
    private readonly ChannelWriter<MoveInput> _moves;
    private readonly ChannelWriter<ReliableInput> _reliable;
    private readonly LaneStats _stats;
    private readonly IActorRef _egress;
    private readonly Dictionary<string, LocalSession> _sessions = new();
    private readonly Queue<Udp.Received> _held = new();
    private IActorRef? _udp;
    private bool _paused;

    public IngressActor(
        int portIndex,
        int port,
        CookieJar cookies,
        ChannelWriter<MoveInput> moves,
        ChannelWriter<ReliableInput> reliable,
        LaneStats stats,
        IActorRef egress)
    {
        _portIndex = portIndex;
        _port = port;
        _cookies = cookies;
        _moves = moves;
        _reliable = reliable;
        _stats = stats;
        _egress = egress;
    }

    public static Props Props(
        int portIndex,
        int port,
        CookieJar cookies,
        ChannelWriter<MoveInput> moves,
        ChannelWriter<ReliableInput> reliable,
        LaneStats stats,
        IActorRef egress) =>
        Akka.Actor.Props.Create(() =>
            new IngressActor(portIndex, port, cookies, moves, reliable, stats, egress));

    protected override void PreStart()
    {
        Udp.Instance.Apply(Context.System).Manager.Tell(
            new Udp.Bind(Self, new IPEndPoint(IPAddress.Any, _port)));
    }

    protected override void OnReceive(object message)
    {
        switch (message)
        {
            case Udp.Bound:
                _udp = Sender;
                _egress.Tell(new SocketReady(Sender));
                break;
            case Udp.Received received:
                if (_paused)
                {
                    _held.Enqueue(received);
                    _stats.NoteHeldDepth(_held.Count);
                    GameMetrics.NoteHeldDepth(_held.Count);
                    return;
                }

                HandleDatagram(received);
                break;
            case DrainCredit:
                _paused = false;
                while (!_paused && _held.Count > 0)
                    HandleDatagram(_held.Dequeue());
                break;
            case Udp.CommandFailed:
                break;
        }
    }

    private void HandleDatagram(Udp.Received received)
    {
        var bytes = received.Data.ToArray();
        GameMetrics.NoteIngressDatagram(bytes.Length);
        if (bytes.Length == 0 || received.Sender is not IPEndPoint endpoint)
            return;

        switch (bytes[0])
        {
            case Opcodes.UdpHello when bytes.Length >= Opcodes.HelloMinBytes:
                HandleHello(endpoint, bytes);
                break;
            case Opcodes.UdpConnect when bytes.Length >= Opcodes.ConnectBytes:
                HandleConnect(endpoint, bytes);
                break;
            case Opcodes.UdpData:
                HandleData(endpoint, bytes);
                break;
            case Opcodes.UdpBye when bytes.Length >= Opcodes.ByeBytes:
                HandleBye(endpoint, bytes);
                break;
        }
    }

    private void HandleHello(IPEndPoint endpoint, byte[] bytes)
    {
        var nonce = BinaryPrimitives.ReadUInt64LittleEndian(bytes.AsSpan(1));
        var cookie = _cookies.Cookie(endpoint, nonce, _cookies.Epoch(DateTimeOffset.UtcNow.ToUnixTimeSeconds()));
        Reply(endpoint, Wire.Challenge(nonce, cookie));
    }

    private void HandleConnect(IPEndPoint endpoint, byte[] bytes)
    {
        var nonce = BinaryPrimitives.ReadUInt64LittleEndian(bytes.AsSpan(1));
        var cookie = BinaryPrimitives.ReadUInt64LittleEndian(bytes.AsSpan(9));
        var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        if (!_cookies.Validate(endpoint, nonce, cookie, now))
            return;

        var key = Wire.EndpointKey(endpoint);
        if (_sessions.TryGetValue(key, out var existing) && existing.Nonce == nonce)
        {
            Reply(endpoint, Wire.Accept(nonce, existing.SessionId));
            return;
        }

        if (existing is not null)
        {
            EnqueueOrPause(new ReliableInput(existing.SessionId, ReliableKind.Bye, 0, 0, 0, null, null));
            _sessions.Remove(key);
        }

        var sessionId = _cookies.AllocateSessionId(endpoint, nonce);
        _sessions[key] = new LocalSession(sessionId, nonce);
        if (!EnqueueOrPause(new ReliableInput(sessionId, ReliableKind.Connect, 0, 0, 0, endpoint, null)))
            return;
        Reply(endpoint, Wire.Accept(nonce, sessionId));
    }

    private void HandleBye(IPEndPoint endpoint, byte[] bytes)
    {
        var sessionId = BinaryPrimitives.ReadUInt32LittleEndian(bytes.AsSpan(1));
        var key = Wire.EndpointKey(endpoint);
        if (!_sessions.TryGetValue(key, out var local) || local.SessionId != sessionId)
            return;
        _sessions.Remove(key);
        EnqueueOrPause(new ReliableInput(sessionId, ReliableKind.Bye, 0, 0, 0, null, null));
    }

    private void HandleData(IPEndPoint endpoint, byte[] bytes)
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

        var key = Wire.EndpointKey(endpoint);
        if (!_sessions.TryGetValue(key, out var local) || local.SessionId != session)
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

            var seq = BinaryPrimitives.ReadUInt32LittleEndian(bytes.AsSpan(offset));
            var len = BinaryPrimitives.ReadUInt16LittleEndian(bytes.AsSpan(offset + 4));
            offset += 6;
            if (offset + len > bytes.Length)
            {
                SignalMalformed(session);
                return;
            }

            var body = bytes.AsSpan(offset, len);
            offset += len;
            if (!DeliverReliable(session, seq, body))
                return;
        }

        // Unreliable client frames are not used in the core contract (MOVE is reliable).
        _ = _portIndex;
    }

    private bool DeliverReliable(uint sessionId, uint seq, ReadOnlySpan<byte> body)
    {
        var ok = true;
        var malformed = false;
        if (!Wire.ForEachFrame(body, (op, payload) =>
            {
                if (op >= Opcodes.ExtFirst)
                    return true;

                switch (op)
                {
                    case Opcodes.Hello:
                        if (!Wire.TryReadStr(payload, out var name, out var consumed) || consumed != payload.Length)
                        {
                            malformed = true;
                            return false;
                        }

                        ok = EnqueueOrPause(new ReliableInput(
                            sessionId, ReliableKind.GameHello, seq, 0, 0, null, name));
                        return ok;

                    case Opcodes.Move:
                        if (payload.Length != 12)
                        {
                            malformed = true;
                            return false;
                        }

                        var moveSeq = BinaryPrimitives.ReadUInt32LittleEndian(payload);
                        var dx = BinaryPrimitives.ReadSingleLittleEndian(payload.Slice(4));
                        var dy = BinaryPrimitives.ReadSingleLittleEndian(payload.Slice(8));
                        if (!float.IsFinite(dx) || !float.IsFinite(dy))
                        {
                            malformed = true;
                            return false;
                        }

                        // Direction is lossy/coalesced; reliable cursor advances even if the write drops.
                        if (!_moves.TryWrite(new MoveInput(sessionId, moveSeq, dx, dy)))
                        {
                            _stats.NoteDroppedMove();
                            GameMetrics.NoteMoveDropped();
                        }
                        ok = EnqueueOrPause(new ReliableInput(
                            sessionId, ReliableKind.RecvAdvance, seq, 0, 0, null, null));
                        return ok;

                    case Opcodes.Use:
                        if (payload.Length != 4)
                        {
                            malformed = true;
                            return false;
                        }

                        var usePayloadSeq = BinaryPrimitives.ReadUInt32LittleEndian(payload);
                        ok = EnqueueOrPause(new ReliableInput(
                            sessionId, ReliableKind.Use, seq, 0, 0, null, null, usePayloadSeq));
                        return ok;

                    case Opcodes.Layer:
                        if (payload.Length != 5)
                        {
                            malformed = true;
                            return false;
                        }

                        ok = EnqueueOrPause(new ReliableInput(
                            sessionId, ReliableKind.Layer, seq, 0, payload[4], null, null));
                        if (ok)
                            GameMetrics.NoteLayerEnqueued();
                        return ok;

                    default:
                        malformed = true;
                        return false;
                }
            }))
        {
            SignalMalformed(sessionId);
            return false;
        }

        if (malformed)
        {
            SignalMalformed(sessionId);
            return false;
        }

        return ok;
    }

    private void SignalMalformed(uint sessionId)
    {
        var keyToRemove = _sessions.FirstOrDefault(kv => kv.Value.SessionId == sessionId).Key;
        if (keyToRemove is not null)
            _sessions.Remove(keyToRemove);
        EnqueueOrPause(new ReliableInput(sessionId, ReliableKind.Malformed, 0, 0, 0, null, null));
    }

    private bool EnqueueOrPause(ReliableInput input)
    {
        if (_reliable.TryWrite(input))
            return true;
        _paused = true;
        _stats.NoteReliablePause();
        GameMetrics.NoteReliablePause();
        return false;
    }

    private void Reply(EndPoint endpoint, byte[] datagram)
    {
        _udp?.Tell(Udp.Send.Create(ByteString.FromBytes(datagram), endpoint));
    }

    private sealed record LocalSession(uint SessionId, ulong Nonce);
}
