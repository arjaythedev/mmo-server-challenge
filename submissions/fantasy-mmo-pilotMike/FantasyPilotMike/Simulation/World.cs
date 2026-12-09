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
/// Hot position/direction/sequence state is SoA; cold session metadata stays AoS.
/// </summary>
public sealed class World
{
    private const int InitialCapacity = 64;
    private const ulong SpawnSeedXor = 0xA5A5_5A5A_C3C3_3C3CUL;

    private static readonly int TimeoutTicks =
        ProtocolConstants.SessionTimeoutMs / ProtocolConstants.TickIntervalMs;

    private readonly Channel<MoveInput>[] _moveLanes;
    private readonly Channel<ReliableInput>[] _reliableLanes;
    private readonly HotspotPath _hotspot;
    private SplitMix64 _spawnRng;
    private readonly Dictionary<uint, int> _bySession = new();
    private readonly List<SessionRow> _sessions = new();
    private readonly PortBatch[] _batchA;
    private readonly PortBatch[] _batchB;
    private bool _useA = true;
    private uint _nextPlayerId = 1;
    private readonly List<byte> _frameScratch = new(256);
    private readonly List<uint> _leaveScratch = new(16);

    // Hot SoA — index matches _sessions[i].
    private float[] _x = new float[InitialCapacity];
    private float[] _y = new float[InitialCapacity];
    private float[] _dx = new float[InitialCapacity];
    private float[] _dy = new float[InitialCapacity];
    private uint[] _lastMoveSeq = new uint[InitialCapacity];
    private byte[] _layer = new byte[InitialCapacity];
    private byte[] _flags = new byte[InitialCapacity];
    private uint[] _parkedMoveSeq = new uint[InitialCapacity];
    private float[] _parkedDx = new float[InitialCapacity];
    private float[] _parkedDy = new float[InitialCapacity];
    private bool[] _hasParkedMove = new bool[InitialCapacity];

    public World(ulong hotspotSeed, Channel<MoveInput>[] moveLanes, Channel<ReliableInput>[] reliableLanes)
    {
        if (moveLanes.Length != ProtocolConstants.PortCount)
            throw new ArgumentException("Expected 16 move lanes.", nameof(moveLanes));
        if (reliableLanes.Length != ProtocolConstants.PortCount)
            throw new ArgumentException("Expected 16 reliable lanes.", nameof(reliableLanes));

        _moveLanes = moveLanes;
        _reliableLanes = reliableLanes;
        _hotspot = new HotspotPath(hotspotSeed);
        _spawnRng = new SplitMix64(hotspotSeed ^ SpawnSeedXor);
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
        if (_bySession.TryGetValue(sessionId, out var slot))
        {
            var row = _sessions[slot];
            snapshot = new SessionSnapshot(
                row.SessionId,
                row.PlayerId,
                row.Phase,
                _x[slot],
                _y[slot],
                row.Name,
                _dx[slot],
                _dy[slot],
                _lastMoveSeq[slot]);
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
            while (moves.Reader.TryRead(out var move))
                ParkMove(move);

            var reliable = _reliableLanes[port];
            while (reliable.Reader.TryRead(out var input))
                ApplyReliableSignal(port, tick, input);
        }
    }

    private void ParkMove(in MoveInput move)
    {
        if (!_bySession.TryGetValue(move.SessionId, out var slot))
            return;

        var row = _sessions[slot];
        if (row.Phase == SessionPhase.Closing)
            return;

        // Same-tick coalesce: greatest payload sequence wins.
        if (_hasParkedMove[slot] && move.Seq <= _parkedMoveSeq[slot])
            return;

        _hasParkedMove[slot] = true;
        _parkedMoveSeq[slot] = move.Seq;
        _parkedDx[slot] = move.Dx;
        _parkedDy[slot] = move.Dy;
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
                EnsureCapacity(_sessions.Count + 1);
                var slot = _sessions.Count;
                var connected = new SessionRow
                {
                    SessionId = input.SessionId,
                    PlayerId = 0,
                    PortIndex = port,
                    Endpoint = input.Endpoint,
                    Phase = SessionPhase.Connected,
                    Name = "",
                    LastActivityTick = tick,
                    ConnectedTick = tick,
                    RecvNext = 1,
                    SendNext = 1,
                };
                ClearHot(slot);
                _sessions.Add(connected);
                _bySession[input.SessionId] = slot;
                break;

            case ReliableKind.Ack:
                if (_bySession.TryGetValue(input.SessionId, out var ackSlot))
                {
                    var ackRow = _sessions[ackSlot];
                    ackRow.LastActivityTick = tick;
                    ackRow.PeerAck = Math.Max(ackRow.PeerAck, input.Ack);
                    TrimAcked(ackRow);
                }
                break;

            case ReliableKind.GameHello:
                if (_bySession.TryGetValue(input.SessionId, out var helloSlot))
                {
                    var helloRow = _sessions[helloSlot];
                    helloRow.LastActivityTick = tick;
                    if (input.Seq == helloRow.RecvNext)
                    {
                        helloRow.ParkedHelloName = input.Name ?? "";
                        helloRow.ParkedHello = true;
                        helloRow.RecvNext++;
                    }
                }
                break;

            case ReliableKind.RecvAdvance:
                if (_bySession.TryGetValue(input.SessionId, out var recvSlot))
                {
                    var recvRow = _sessions[recvSlot];
                    recvRow.LastActivityTick = tick;
                    if (input.Seq == recvRow.RecvNext)
                        recvRow.RecvNext++;
                }
                break;

            case ReliableKind.Bye:
            case ReliableKind.Malformed:
                if (_bySession.TryGetValue(input.SessionId, out var deadSlot))
                {
                    var dead = _sessions[deadSlot];
                    dead.LastActivityTick = tick;
                    dead.Closing = true;
                }
                break;

            case ReliableKind.Use:
            case ReliableKind.Layer:
                if (_bySession.TryGetValue(input.SessionId, out var liveSlot))
                    _sessions[liveSlot].LastActivityTick = tick;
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
        // 1. Game HELLO → welcome + uniform spawn.
        for (var i = 0; i < _sessions.Count; i++)
        {
            var row = _sessions[i];
            if (row.Phase is SessionPhase.Closing)
                continue;
            if (!row.ParkedHello)
                continue;

            row.ParkedHello = false;
            if (row.Phase != SessionPhase.Connected)
                continue;

            row.PlayerId = _nextPlayerId++;
            row.Name = PlayerNames.Sanitize(row.ParkedHelloName, row.PlayerId);
            DrawUniformSpawn(i);
            _dx[i] = 0f;
            _dy[i] = 0f;
            _lastMoveSeq[i] = 0;
            _layer[i] = 0;
            _flags[i] = 0;
            row.Phase = SessionPhase.Welcomed;
            row.NeedsWelcome = true;
            row.NeedsHotspot = true;
            row.WelcomeTick = tick;
        }

        // 2. Apply parked MOVE directions (newer payload sequence only).
        for (var i = 0; i < _sessions.Count; i++)
        {
            var row = _sessions[i];
            if (row.Phase != SessionPhase.Welcomed)
            {
                // Keep parked MOVE for Connected until welcome; drop only when closing.
                if (row.Phase == SessionPhase.Closing)
                    _hasParkedMove[i] = false;
                continue;
            }

            if (!_hasParkedMove[i])
                continue;

            var seq = _parkedMoveSeq[i];
            if (seq > _lastMoveSeq[i])
            {
                var (ndx, ndy) = Movement.UnitDir(_parkedDx[i], _parkedDy[i]);
                _dx[i] = ndx;
                _dy[i] = ndy;
                _lastMoveSeq[i] = seq;
            }

            _hasParkedMove[i] = false;
        }

        // 3. One clamped step for every welcomed player.
        for (var i = 0; i < _sessions.Count; i++)
        {
            if (_sessions[i].Phase != SessionPhase.Welcomed)
                continue;

            var (nx, ny) = Movement.StepPos(_x[i], _y[i], _dx[i], _dy[i]);
            _x[i] = nx;
            _y[i] = ny;
        }
    }

    private void DrawUniformSpawn(int slot)
    {
        var size = (float)ProtocolConstants.WorldSize;
        var u = _spawnRng.NextF64();
        var v = _spawnRng.NextF64();
        _x[slot] = Math.Clamp((float)(u * size), 0f, size);
        _y[slot] = Math.Clamp((float)(v * size), 0f, size);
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

        for (var i = 0; i < _sessions.Count; i++)
        {
            var row = _sessions[i];
            if (row.Phase != SessionPhase.Welcomed)
                continue;

            PackSession(batches[row.PortIndex], i, row, tick);
        }

        // Free closed slots after the leave snapshot has been packed for observers.
        // Swap-remove keeps hot arrays dense with the cold list.
        for (var i = _sessions.Count - 1; i >= 0; i--)
        {
            var row = _sessions[i];
            if (row.Phase != SessionPhase.Closing)
                continue;
            _bySession.Remove(row.SessionId);
            var last = _sessions.Count - 1;
            if (i != last)
            {
                SwapHot(i, last);
                _sessions[i] = _sessions[last];
                _bySession[_sessions[i].SessionId] = i;
            }

            _sessions.RemoveAt(last);
        }

        return batches;
    }

    private void PackSession(PortBatch batch, int slot, SessionRow row, uint tick)
    {
        _frameScratch.Clear();
        uint? reliableSeq = null;
        uint relNext = row.SendNext;
        var x = _x[slot];
        var y = _y[slot];

        if (row.NeedsWelcome)
        {
            Wire.AppendWelcome(_frameScratch, row.PlayerId, tick, x, y, row.Name);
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
        Wire.AppendTickEnd(
            _frameScratch,
            tick,
            _lastMoveSeq[slot],
            x,
            y,
            _flags[slot],
            _layer[slot]);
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

    private void EnsureCapacity(int needed)
    {
        if (needed <= _x.Length)
            return;

        var cap = _x.Length;
        while (cap < needed)
            cap *= 2;

        Array.Resize(ref _x, cap);
        Array.Resize(ref _y, cap);
        Array.Resize(ref _dx, cap);
        Array.Resize(ref _dy, cap);
        Array.Resize(ref _lastMoveSeq, cap);
        Array.Resize(ref _layer, cap);
        Array.Resize(ref _flags, cap);
        Array.Resize(ref _parkedMoveSeq, cap);
        Array.Resize(ref _parkedDx, cap);
        Array.Resize(ref _parkedDy, cap);
        Array.Resize(ref _hasParkedMove, cap);
    }

    private void ClearHot(int slot)
    {
        _x[slot] = 0f;
        _y[slot] = 0f;
        _dx[slot] = 0f;
        _dy[slot] = 0f;
        _lastMoveSeq[slot] = 0;
        _layer[slot] = 0;
        _flags[slot] = 0;
        _parkedMoveSeq[slot] = 0;
        _parkedDx[slot] = 0f;
        _parkedDy[slot] = 0f;
        _hasParkedMove[slot] = false;
    }

    private void SwapHot(int a, int b)
    {
        (_x[a], _x[b]) = (_x[b], _x[a]);
        (_y[a], _y[b]) = (_y[b], _y[a]);
        (_dx[a], _dx[b]) = (_dx[b], _dx[a]);
        (_dy[a], _dy[b]) = (_dy[b], _dy[a]);
        (_lastMoveSeq[a], _lastMoveSeq[b]) = (_lastMoveSeq[b], _lastMoveSeq[a]);
        (_layer[a], _layer[b]) = (_layer[b], _layer[a]);
        (_flags[a], _flags[b]) = (_flags[b], _flags[a]);
        (_parkedMoveSeq[a], _parkedMoveSeq[b]) = (_parkedMoveSeq[b], _parkedMoveSeq[a]);
        (_parkedDx[a], _parkedDx[b]) = (_parkedDx[b], _parkedDx[a]);
        (_parkedDy[a], _parkedDy[b]) = (_parkedDy[b], _parkedDy[a]);
        (_hasParkedMove[a], _hasParkedMove[b]) = (_hasParkedMove[b], _hasParkedMove[a]);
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
        public string Name = "";
        public uint LastActivityTick;
        public uint ConnectedTick;
        public uint WelcomeTick;
        public uint RecvNext = 1;
        public uint SendNext = 1;
        public uint PeerAck;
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
    string Name,
    float Dx = 0f,
    float Dy = 0f,
    uint LastMoveSeq = 0);
