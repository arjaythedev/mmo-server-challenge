using System.Net;
using System.Threading.Channels;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Net;
using FantasyPilotMike.Transport;

namespace FantasyPilotMike.Simulation;

/// <summary>
/// Sole mutator of world state. The dedicated tick thread calls <see cref="Step"/>
/// and then hands the returned batches to the egress actors.
/// Actors never call into this type, and this type never sends a socket datagram.
/// Phase order is the contract in Plan.md section 7.
/// </summary>
public sealed class World
{
    public const float FixedSpawnX = 5_000f;
    public const float FixedSpawnY = 5_000f;

    private static readonly int TimeoutTicks =
        ProtocolConstants.SessionTimeoutMs / ProtocolConstants.TickIntervalMs;

    private readonly Channel<MoveInput>[] _moveLanes;
    private readonly Channel<ReliableInput>[] _reliableLanes;
    private readonly HotspotPath _hotspot;
    private readonly Dictionary<uint, SessionRow> _bySession = new();
    private readonly List<SessionRow> _sessions = new();
    private readonly PortBatch[] _batchA;
    private readonly PortBatch[] _batchB;
    private bool _useA = true;
    private uint _nextPlayerId = 1;
    private readonly List<byte> _frameScratch = new(256);
    private readonly List<uint> _leaveScratch = new(16);

    public World(ulong hotspotSeed, Channel<MoveInput>[] moveLanes, Channel<ReliableInput>[] reliableLanes)
    {
        if (moveLanes.Length != ProtocolConstants.PortCount)
            throw new ArgumentException("Expected 16 move lanes.", nameof(moveLanes));
        if (reliableLanes.Length != ProtocolConstants.PortCount)
            throw new ArgumentException("Expected 16 reliable lanes.", nameof(reliableLanes));

        _moveLanes = moveLanes;
        _reliableLanes = reliableLanes;
        _hotspot = new HotspotPath(hotspotSeed);
        _batchA = CreateBatches();
        _batchB = CreateBatches();
    }

    public int SessionCount => _sessions.Count;

    public int WelcomedCount
    {
        get
        {
            var n = 0;
            foreach (var s in _sessions)
            {
                if (s.Phase == SessionPhase.Welcomed)
                    n++;
            }

            return n;
        }
    }

    public bool TryGetSession(uint sessionId, out SessionSnapshot snapshot)
    {
        if (_bySession.TryGetValue(sessionId, out var row))
        {
            snapshot = new SessionSnapshot(row.SessionId, row.PlayerId, row.Phase, row.X, row.Y, row.Name);
            return true;
        }

        snapshot = default;
        return false;
    }

    public PortBatch[] Step(uint tick)
    {
        DrainIngress(tick);
        CloseExpiredSessions(tick);
        ApplyInputsThenMove(tick);
        RebuildGrid();
        AdvanceHotspot(tick);
        return SnapshotAndPack(tick);
    }

    private void DrainIngress(uint tick)
    {
        for (var port = 0; port < ProtocolConstants.PortCount; port++)
        {
            var moves = _moveLanes[port];
            while (moves.Reader.TryRead(out _))
            {
                // M0: directions are accepted onto the lane but not applied yet.
            }

            var reliable = _reliableLanes[port];
            while (reliable.Reader.TryRead(out var input))
                ApplyReliableSignal(port, tick, input);
        }
    }

    private void ApplyReliableSignal(int port, uint tick, in ReliableInput input)
    {
        switch (input.Kind)
        {
            case ReliableKind.Connect:
                if (input.Endpoint is null)
                    return;
                if (_bySession.ContainsKey(input.SessionId))
                    return;
                var connected = new SessionRow
                {
                    SessionId = input.SessionId,
                    PlayerId = 0,
                    PortIndex = port,
                    Endpoint = input.Endpoint,
                    Phase = SessionPhase.Connected,
                    X = FixedSpawnX,
                    Y = FixedSpawnY,
                    Name = "",
                    LastActivityTick = tick,
                    ConnectedTick = tick,
                    RecvNext = 1,
                    SendNext = 1,
                };
                _bySession[input.SessionId] = connected;
                _sessions.Add(connected);
                break;

            case ReliableKind.Ack:
                if (_bySession.TryGetValue(input.SessionId, out var ackRow))
                {
                    ackRow.LastActivityTick = tick;
                    ackRow.PeerAck = Math.Max(ackRow.PeerAck, input.Ack);
                    TrimAcked(ackRow);
                }
                break;

            case ReliableKind.GameHello:
                if (_bySession.TryGetValue(input.SessionId, out var helloRow))
                {
                    helloRow.LastActivityTick = tick;
                    if (input.Seq == helloRow.RecvNext)
                    {
                        helloRow.ParkedHelloName = input.Name ?? "";
                        helloRow.ParkedHello = true;
                        helloRow.RecvNext++;
                    }
                }
                break;

            case ReliableKind.Bye:
            case ReliableKind.Malformed:
                if (_bySession.TryGetValue(input.SessionId, out var dead))
                {
                    dead.LastActivityTick = tick;
                    dead.Closing = true;
                }
                break;

            case ReliableKind.Use:
            case ReliableKind.Layer:
                if (_bySession.TryGetValue(input.SessionId, out var live))
                    live.LastActivityTick = tick;
                break;
        }
    }

    private static void TrimAcked(SessionRow row)
    {
        while (row.Outbound.Count > 0 && row.Outbound[0].Seq < row.PeerAck)
            row.Outbound.RemoveAt(0);
    }

    private void CloseExpiredSessions(uint tick)
    {
        _leaveScratch.Clear();
        foreach (var row in _sessions)
        {
            if (row.Phase == SessionPhase.Closing)
                continue;

            var silent = tick - row.LastActivityTick >= (uint)TimeoutTicks;
            var noHello = row.Phase == SessionPhase.Connected
                          && tick - row.ConnectedTick >= (uint)TimeoutTicks;
            if (row.Closing || silent || noHello)
            {
                row.Closing = true;
                if (row.Phase == SessionPhase.Welcomed)
                    _leaveScratch.Add(row.PlayerId);
                row.Phase = SessionPhase.Closing;
            }
        }

        if (_leaveScratch.Count == 0)
            return;

        foreach (var observer in _sessions)
        {
            if (observer.Phase != SessionPhase.Welcomed)
                continue;
            foreach (var id in _leaveScratch)
            {
                if (id != observer.PlayerId)
                    observer.PendingLeaveIds.Add(id);
            }
        }
    }

    private void ApplyInputsThenMove(uint tick)
    {
        foreach (var row in _sessions)
        {
            if (row.Phase is SessionPhase.Closing)
                continue;
            if (!row.ParkedHello)
                continue;

            row.ParkedHello = false;
            if (row.Phase != SessionPhase.Connected)
                continue;

            row.PlayerId = _nextPlayerId++;
            row.Name = PlayerNames.Sanitize(row.ParkedHelloName, row.PlayerId);
            row.X = FixedSpawnX;
            row.Y = FixedSpawnY;
            row.Phase = SessionPhase.Welcomed;
            row.NeedsWelcome = true;
            row.NeedsHotspot = true;
            row.WelcomeTick = tick;
        }
    }

    private void RebuildGrid()
    {
        // M2. Empty world: LEAVE is broadcast to all other welcomed sessions above.
    }

    private void AdvanceHotspot(uint tick)
    {
        var period = tick / (uint)ProtocolConstants.HotspotPeriodTicks;
        var before = _hotspot.Period;
        _hotspot.Seek(period);
        if (_hotspot.Period == before)
            return;

        foreach (var row in _sessions)
        {
            if (row.Phase == SessionPhase.Welcomed)
                row.NeedsHotspot = true;
        }
    }

    private PortBatch[] SnapshotAndPack(uint tick)
    {
        var batches = _useA ? _batchA : _batchB;
        _useA = !_useA;
        foreach (var batch in batches)
            batch.Clear();

        foreach (var row in _sessions)
        {
            if (row.Phase != SessionPhase.Welcomed)
                continue;

            PackSession(batches[row.PortIndex], row, tick);
        }

        // Free closed slots after the leave snapshot has been packed for observers.
        // Swap-remove: session order is not meaningful, and RemoveAt(i) would memmove the tail.
        for (var i = _sessions.Count - 1; i >= 0; i--)
        {
            var row = _sessions[i];
            if (row.Phase != SessionPhase.Closing)
                continue;
            _bySession.Remove(row.SessionId);
            var last = _sessions.Count - 1;
            _sessions[i] = _sessions[last];
            _sessions.RemoveAt(last);
        }

        return batches;
    }

    private void PackSession(PortBatch batch, SessionRow row, uint tick)
    {
        _frameScratch.Clear();
        uint? reliableSeq = null;
        uint relNext = row.SendNext;

        if (row.NeedsWelcome)
        {
            Wire.AppendWelcome(_frameScratch, row.PlayerId, tick, row.X, row.Y, row.Name);
            row.NeedsWelcome = false;
        }

        if (row.NeedsHotspot)
        {
            Wire.AppendHotspot(
                _frameScratch,
                tick,
                (float)_hotspot.X,
                (float)_hotspot.Y,
                ProtocolConstants.HotspotRadius);
            row.NeedsHotspot = false;
        }

        if (row.PendingLeaveIds.Count > 0)
        {
            Wire.AppendLeave(_frameScratch, tick, row.PendingLeaveIds.ToArray());
            row.PendingLeaveIds.Clear();
        }

        byte[]? newReliable = null;
        if (_frameScratch.Count > 0)
        {
            newReliable = _frameScratch.ToArray();
            reliableSeq = row.SendNext;
            row.Outbound.Add(new OutboundReliable(row.SendNext, newReliable, tick));
            row.SendNext++;
            relNext = row.SendNext;
        }

        // Also re-attach the oldest unacked group if it was not created this tick.
        // Keep one reliable message per datagram for M0 simplicity: prefer new frames;
        // if none, resend the head of the outbound queue.
        ReadOnlySpan<byte> reliableBody = newReliable ?? ReadOnlySpan<byte>.Empty;
        if (newReliable is null && row.Outbound.Count > 0)
        {
            var head = row.Outbound[0];
            reliableBody = head.Body;
            reliableSeq = head.Seq;
            relNext = row.SendNext;
        }

        _frameScratch.Clear();
        Wire.AppendTickEnd(_frameScratch, tick, row.LastMoveSeq, row.X, row.Y, flags: 0, layer: 0);
        var unreliable = _frameScratch.ToArray();

        var datagram = Wire.PackData(
            row.SessionId,
            ack: row.RecvNext,
            tick,
            relNext,
            seg: 0,
            nseg: 1,
            reliableSeq,
            reliableBody,
            unreliable);

        batch.Datagrams.Add(new OutboundDatagram(row.Endpoint, datagram));
    }

    private static PortBatch[] CreateBatches()
    {
        var batches = new PortBatch[ProtocolConstants.PortCount];
        for (var i = 0; i < batches.Length; i++)
            batches[i] = new PortBatch(i);
        return batches;
    }

    private sealed class SessionRow
    {
        public required uint SessionId;
        public uint PlayerId;
        public required int PortIndex;
        public required IPEndPoint Endpoint;
        public SessionPhase Phase;
        public float X;
        public float Y;
        public string Name = "";
        public uint LastActivityTick;
        public uint ConnectedTick;
        public uint WelcomeTick;
        public uint RecvNext = 1;
        public uint SendNext = 1;
        public uint PeerAck;
#pragma warning disable CS0649 // M1 fills LastMoveSeq from applied MOVE sequences.
        public uint LastMoveSeq;
#pragma warning restore CS0649
        public bool Closing;
        public bool ParkedHello;
        public string ParkedHelloName = "";
        public bool NeedsWelcome;
        public bool NeedsHotspot;
        public List<uint> PendingLeaveIds { get; } = new();
        public List<OutboundReliable> Outbound { get; } = new();
    }

    private readonly record struct OutboundReliable(uint Seq, byte[] Body, uint FirstSentTick);
}

public enum SessionPhase : byte
{
    Connected = 0,
    Welcomed = 1,
    Closing = 2,
}

public readonly record struct SessionSnapshot(
    uint SessionId,
    uint PlayerId,
    SessionPhase Phase,
    float X,
    float Y,
    string Name);
