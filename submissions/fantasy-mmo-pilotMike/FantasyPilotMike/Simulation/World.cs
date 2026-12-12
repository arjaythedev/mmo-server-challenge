using System.Diagnostics;
using System.Net;
using System.Runtime.InteropServices;
using System.Threading.Channels;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Hosting;
using FantasyPilotMike.Net;
using FantasyPilotMike.Terrain;
using FantasyPilotMike.Transport;
using FantasyPilotMike.World;

namespace FantasyPilotMike.Simulation;

/// <summary>
/// Sole mutator of world state. The dedicated tick thread calls <see cref="Step"/>
/// and publishes each returned batch into that port's slot.
/// Actors never call into this type, and this type never sends a socket datagram.
/// Phase order is the contract in Plan.md section 7.
/// Hot position/direction/sequence state is SoA; cold session metadata stays AoS.
/// </summary>
public sealed class World
{
    private const int InitialCapacity = 64;
    internal const ulong SpawnSeedXor = 0xA5A5_5A5A_C3C3_3C3CUL;
    private const ulong UseSeedXor = 0x0F0F_F0F0_A5C3_3C5AUL;
    private const float EnterR2 = ProtocolConstants.EnterRadius * ProtocolConstants.EnterRadius;
    private const float KeepR2 = ProtocolConstants.KeepRadius * ProtocolConstants.KeepRadius;
    private const float NearR2 = ProtocolConstants.NearRadius * ProtocolConstants.NearRadius;
    private const int TickEndFrameBytes = 21;

    private static readonly int TimeoutTicks =
        ProtocolConstants.SessionTimeoutMs / ProtocolConstants.TickIntervalMs;

    private readonly Channel<MoveInput>[] _moveLanes;
    private readonly Channel<ReliableInput>[] _reliableLanes;
    private readonly TerrainMap? _terrain;
    private readonly HotspotPath _hotspot;
    private SplitMix64 _spawnRng;
    private SplitMix64 _useRng;
    private readonly Dictionary<uint, int> _bySession = new();
    private readonly List<SessionRow> _sessions = new();
    private readonly PortBatchPool _pool = new();
    internal PortBatchPool Pool => _pool;
    private readonly PortBatch[] _packed = new PortBatch[ProtocolConstants.PortCount];
    private uint _nextPlayerId = 1;
    private GameMetrics.TickCounts _stepMetrics;
    private readonly PortScratch[] _scratch;
    private readonly List<int>[] _portSlots;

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
    private uint[] _playerId = new uint[InitialCapacity];

    // Spatial grid (Plan §7.1).
    private int[] _cellOf = new int[InitialCapacity];
    private readonly int[] _cellCounts = new int[SpatialGrid.CellCount];
    private readonly int[] _cellStart = new int[SpatialGrid.CellCount];
    private readonly int[] _cursor = new int[SpatialGrid.CellCount];
    private int[] _items = new int[InitialCapacity];
    // Grid order, filled with the slot so the 9×9 scan reads x/y/id sequentially.
    private float[] _gridX = new float[InitialCapacity];
    private float[] _gridY = new float[InitialCapacity];
    private uint[] _gridId = new uint[InitialCapacity];

    // Player-id indexed (grow with _nextPlayerId). Interest stamps live on each port scratch.
    private int[] _slotOf = new int[InitialCapacity];

    private const int ReliableBucketCount = 12;

    public World(
        ulong hotspotSeed,
        Channel<MoveInput>[] moveLanes,
        Channel<ReliableInput>[] reliableLanes,
        TerrainMap? terrain = null)
    {
        if (moveLanes.Length != ProtocolConstants.PortCount)
            throw new ArgumentException("Expected 16 move lanes.", nameof(moveLanes));
        if (reliableLanes.Length != ProtocolConstants.PortCount)
            throw new ArgumentException("Expected 16 reliable lanes.", nameof(reliableLanes));

        _moveLanes = moveLanes;
        _reliableLanes = reliableLanes;
        _terrain = terrain;
        _hotspot = new HotspotPath(hotspotSeed, terrain);
        _spawnRng = new SplitMix64(hotspotSeed ^ SpawnSeedXor);
        _useRng = new SplitMix64(hotspotSeed ^ UseSeedXor);
        _scratch = new PortScratch[ProtocolConstants.PortCount];
        _portSlots = new List<int>[ProtocolConstants.PortCount];
        for (var i = 0; i < ProtocolConstants.PortCount; i++)
        {
            _scratch[i] = new PortScratch();
            _portSlots[i] = new List<int>(64);
        }

        Array.Fill(_slotOf, -1);
    }

    public int SessionCount => _sessions.Count;

    /// <summary>Sum of visible-set sizes across welcomed observers after the last <see cref="Step"/>.</summary>
    public int VisiblePairsThisTick { get; private set; }

    /// <summary>Sum of STATE records written this tick (after far-tier stripe skips).</summary>
    public int StateRecordsThisTick { get; private set; }

    /// <summary>Packed datagrams this tick whose body is a due reliable chunk. TICK_END may ride the last one.</summary>
    public int ReliableDatagramsThisTick { get; private set; }

    /// <summary>Packed datagrams this tick that carry STATE. TICK_END rides the last one.</summary>
    public int StateDatagramsThisTick { get; private set; }

    /// <summary>Packed datagrams this tick that are TICK_END with no reliable body and no STATE.</summary>
    public int TickEndDatagramsThisTick { get; private set; }

    /// <summary>Bytes in <see cref="ReliableDatagramsThisTick"/>.</summary>
    public int ReliableBytesThisTick { get; private set; }

    /// <summary>Bytes in <see cref="StateDatagramsThisTick"/>.</summary>
    public int StateBytesThisTick { get; private set; }

    /// <summary>Bytes in <see cref="TickEndDatagramsThisTick"/>.</summary>
    public int TickEndBytesThisTick { get; private set; }

    /// <summary>Stopwatch ticks inside the last <see cref="Step"/>, split by phase.</summary>
    public long LastDrainTicks { get; private set; }
    public long LastGridTicks { get; private set; }
    public long LastInterestTicks { get; private set; }
    public long LastPackTicks { get; private set; }

    /// <summary>Largest <c>nseg</c> among welcomed sessions this tick.</summary>
    public int MaxNsegThisTick { get; private set; }

    /// <summary>Largest reliable-group chunk count among welcomed sessions this tick.</summary>
    public int MaxReliableChunksThisTick { get; private set; }

    /// <summary>Ports that dropped STATE records to stay within 255 datagrams. One per port, not per session.</summary>
    public int SnapshotOmitThisTick { get; private set; }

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
                _lastMoveSeq[slot],
                _layer[slot],
                row.Balance);
            return true;
        }

        snapshot = default;
        return false;
    }

    /// <summary>Current hotspot position (f64 path; cast to f32 only on the wire).</summary>
    internal (double X, double Y, ulong Period) Hotspot => (_hotspot.X, _hotspot.Y, _hotspot.Period);

    /// <summary>Test seam: place a welcomed session at an absolute position.</summary>
    internal bool TrySetPosition(uint sessionId, float x, float y)
    {
        if (!_bySession.TryGetValue(sessionId, out var slot))
            return false;
        if (_sessions[slot].Phase != SessionPhase.Welcomed)
            return false;
        var size = (float)ProtocolConstants.WorldSize;
        _x[slot] = Math.Clamp(x, 0f, size);
        _y[slot] = Math.Clamp(y, 0f, size);
        return true;
    }

    /// <summary>Test seam: current visible player ids for a welcomed session (after last Step).</summary>
    internal bool TryGetVisible(uint sessionId, out IReadOnlyList<uint> visible)
    {
        if (_bySession.TryGetValue(sessionId, out var slot)
            && _sessions[slot].Phase == SessionPhase.Welcomed)
        {
            visible = _sessions[slot].Visible;
            return true;
        }

        visible = Array.Empty<uint>();
        return false;
    }

    /// <summary>Test seam: refresh activity so long fixture setup does not hit the 5s timeout.</summary>
    internal void TouchAll(uint tick)
    {
        foreach (var row in _sessions)
        {
            if (row.Phase != SessionPhase.Closing)
                row.LastActivityTick = tick;
        }
    }

    /// <summary>Bench seam: drop a session's visible set so the next Step re-emits INFO.</summary>
    internal bool TryClearVisible(uint sessionId)
    {
        if (!_bySession.TryGetValue(sessionId, out var slot))
            return false;
        if (_sessions[slot].Phase != SessionPhase.Welcomed)
            return false;
        _sessions[slot].Visible.Clear();
        return true;
    }

    public PortBatch[] Step(uint tick)
    {
        _stepMetrics = default;
        MaxNsegThisTick = 0;
        var drainStart = Stopwatch.GetTimestamp();
        try
        {
            DrainIngress(tick);
            CloseExpiredSessions(tick);
            ApplyInputsThenMove(tick);
            var gridStart = Stopwatch.GetTimestamp();
            RebuildGrid();
            AdvanceHotspot(tick);
            var gridEnd = Stopwatch.GetTimestamp();
            return SnapshotAndPack(tick, gridStart - drainStart, gridEnd - gridStart);
        }
        finally
        {
            _stepMetrics.MaxNseg = MaxNsegThisTick;
            GameMetrics.FlushTick(_stepMetrics);
        }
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
                    TrimAcked(ackRow, tick);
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

            case ReliableKind.GameHello:
            case ReliableKind.RecvAdvance:
            case ReliableKind.Use:
            case ReliableKind.Layer:
            case ReliableKind.ChunkCommit:
                ApplySequencedReliable(tick, input);
                break;
        }
    }

    /// <summary>
    /// Plan §8: one reliable sequence is one body. Every frame in the body is applied
    /// once; <see cref="ReliableKind.ChunkCommit"/> then advances RecvNext by one.
    /// Duplicates are ignored. Gaps wait in a small ooo buffer (Tidepool caps at 64).
    /// </summary>
    private void ApplySequencedReliable(uint tick, in ReliableInput input)
    {
        if (!_bySession.TryGetValue(input.SessionId, out var slot))
            return;

        var row = _sessions[slot];
        row.LastActivityTick = tick;
        var recvBefore = row.RecvNext;
        AcceptInOrder(row, input);
        if (row.RecvNext != recvBefore)
            DrainOoo(row);
    }

    private void AcceptInOrder(SessionRow row, in ReliableInput input)
    {
        if (input.Seq < row.RecvNext)
        {
            if (input.Kind == ReliableKind.Layer)
                _stepMetrics.LayerDuplicate++;
            return;
        }

        if (input.Seq > row.RecvNext)
        {
            ParkOoo(row, input);
            return;
        }

        if (input.Kind == ReliableKind.ChunkCommit)
        {
            row.RecvNext++;
            return;
        }

        ApplySequencedExact(row, input);
    }

    private void DrainOoo(SessionRow row)
    {
        while (row.Ooo.Remove(row.RecvNext, out var pending))
        {
            foreach (var frame in pending.Frames)
                AcceptInOrder(row, frame);
        }
    }

    private void ParkOoo(SessionRow row, in ReliableInput input)
    {
        if (row.Ooo.TryGetValue(input.Seq, out var existing))
        {
            if (existing.Closed)
                return;
            existing.Frames.Add(input);
            if (input.Kind == ReliableKind.ChunkCommit)
                existing.Closed = true;
            if (input.Kind == ReliableKind.Layer)
            {
                _stepMetrics.LayerOooBuffered++;
                GameMetrics.NoteOooDepth(row.Ooo.Count);
            }

            return;
        }

        if (row.Ooo.Count >= MaxOooBuffered
            && input.Kind is ReliableKind.Layer or ReliableKind.Use)
        {
            // Prefer probe-sensitive messages over MOVE-only bodies when full.
            uint? evict = null;
            foreach (var (k, body) in row.Ooo)
            {
                if (!IsMoveOnly(body))
                    continue;
                evict = k;
                break;
            }

            if (evict is { } key)
            {
                row.Ooo.Remove(key);
                _stepMetrics.OooEvictRecvAdvance++;
            }
        }

        if (row.Ooo.Count >= MaxOooBuffered)
        {
            if (input.Kind == ReliableKind.Layer)
                _stepMetrics.LayerOooDropped++;
            return;
        }

        var pending = new PendingBody();
        pending.Frames.Add(input);
        if (input.Kind == ReliableKind.ChunkCommit)
            pending.Closed = true;
        row.Ooo.Add(input.Seq, pending);
        if (input.Kind == ReliableKind.Layer)
        {
            _stepMetrics.LayerOooBuffered++;
            GameMetrics.NoteOooDepth(row.Ooo.Count);
        }
    }

    private static bool IsMoveOnly(PendingBody body)
    {
        if (body.Frames.Count == 0)
            return false;
        foreach (var frame in body.Frames)
        {
            if (frame.Kind is not (ReliableKind.RecvAdvance or ReliableKind.ChunkCommit))
                return false;
        }

        return true;
    }

    private void ApplySequencedExact(SessionRow row, in ReliableInput input)
    {
        switch (input.Kind)
        {
            case ReliableKind.GameHello:
                row.ParkedHelloName = input.Name ?? "";
                row.ParkedHello = true;
                break;
            case ReliableKind.RecvAdvance:
                break;
            case ReliableKind.Use:
                row.ParkedUses.Add(input.PayloadSeq);
                break;
            case ReliableKind.Layer:
                row.ParkedLayers.Add(input.Layer);
                _stepMetrics.LayerParked++;
                break;
        }
    }

    private void TrimAcked(SessionRow row, uint tick)
    {
        while (row.OutboundHead < row.Outbound.Count
               && row.Outbound[row.OutboundHead].Seq < row.PeerAck)
        {
            var index = row.OutboundHead;
            var head = row.Outbound[index];
            row.Outbound[index] = default;
            row.OutboundHead = index + 1;
            if (row.HotspotOutboundIndex == index)
                row.HotspotOutboundIndex = -1;
            if (head.LayerRejectFrames > 0)
            {
                GameMetrics.NoteRejectAcked(head.LayerRejectFrames, head.CreatedTick, tick);
                if (!head.SlowNoted)
                {
                    GameMetrics.NoteLayerRejectProbe(new GameMetrics.LayerRejectProbe(
                        row.PlayerId,
                        head.Seq,
                        head.CreatedTick,
                        head.ChunksAhead,
                        tick,
                        Trimmed: true));
                }
            }

            if (head.Pooled && head.Body is not null)
                ReturnReliableBody(row, head.Body);
        }

        CompactOutbound(row);
    }

    /// <summary>
    /// Drop the acked prefix in one shift once it is long enough to matter.
    /// A single ack does not slide the live tail.
    /// </summary>
    private static void CompactOutbound(SessionRow row)
    {
        var head = row.OutboundHead;
        if (head == 0)
            return;
        if (head < 64 && head * 2 < row.Outbound.Count)
            return;

        row.Outbound.RemoveRange(0, head);
        if (row.HotspotOutboundIndex >= 0)
            row.HotspotOutboundIndex -= head;
        row.OutboundHead = 0;
    }

    private void CloseExpiredSessions(uint tick)
    {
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
                row.Phase = SessionPhase.Closing;
            }
        }
        // Disconnect LEAVE is emitted by interest: Closing slots are off-grid.
        // The stripe walk misses them and queues LEAVE. A non-stripe tick checks
        // the held id and queues LEAVE without walking the far ring.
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

            EnsurePlayerIdCapacity(_nextPlayerId);
            row.PlayerId = _nextPlayerId++;
            row.Name = PlayerNames.Sanitize(row.ParkedHelloName, row.PlayerId);
            DrawUniformSpawn(i);
            _dx[i] = 0f;
            _dy[i] = 0f;
            _lastMoveSeq[i] = 0;
            _layer[i] = 0;
            row.Unlocked = _terrain?.FreeMask ?? TerrainMap.OpenFreeMask;
            _flags[i] = 0;
            _playerId[i] = row.PlayerId;
            _slotOf[row.PlayerId] = i;
            row.Phase = SessionPhase.Welcomed;
            row.NeedsWelcome = true;
            row.NeedsHotspot = true;
            row.WelcomeTick = tick;
        }

        // 2. LAYER, then USE (ADR-010 / Plan §7).
        for (var i = 0; i < _sessions.Count; i++)
        {
            var row = _sessions[i];
            if (row.Phase == SessionPhase.Closing)
            {
                _stepMetrics.LayerDroppedClosing += row.ParkedLayers.Count;
                row.ParkedLayers.Clear();
                row.ParkedUses.Clear();
                continue;
            }

            if (row.Phase != SessionPhase.Welcomed)
            {
                // Defer until welcome; keep parked inputs.
                continue;
            }

            ApplyParkedLayers(row, i);
            ApplyParkedUses(row, tick);
        }

        // 3. Apply parked MOVE directions (newer payload sequence only).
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

        // 4. One clamped step for every welcomed player.
        for (var i = 0; i < _sessions.Count; i++)
        {
            if (_sessions[i].Phase != SessionPhase.Welcomed)
                continue;

            var (nx, ny) = _terrain is null
                ? Movement.StepPos(_x[i], _y[i], _dx[i], _dy[i])
                : Movement.StepTerrain(_x[i], _y[i], _dx[i], _dy[i], _layer[i], _terrain);
            _x[i] = nx;
            _y[i] = ny;
        }
    }

    private void ApplyParkedLayers(SessionRow row, int slot)
    {
        foreach (var layer in row.ParkedLayers)
        {
            if (layer == _layer[slot])
            {
                _stepMetrics.LayerApplied++;
                continue;
            }

            // Map first: layer >= 4, or a cell that does not allow it, is reason 16.
            // Allowed but locked is 17. Both is 16.
            if (layer >= TerrainMap.LayerCount || !CellAllows(slot, layer))
            {
                Wire.AppendReject(row.PendingReply, Opcodes.Layer, ProtocolConstants.RejectLayerNotAllowed);
                _stepMetrics.RejectQueued++;
                continue;
            }

            if ((row.Unlocked & (1 << layer)) == 0)
            {
                Wire.AppendReject(row.PendingReply, Opcodes.Layer, ProtocolConstants.RejectLayerLocked);
                _stepMetrics.RejectQueued++;
                continue;
            }

            _layer[slot] = layer;
            _stepMetrics.LayerApplied++;
        }

        row.ParkedLayers.Clear();
    }

    private void ApplyParkedUses(SessionRow row, uint tick)
    {
        foreach (var payloadSeq in row.ParkedUses)
        {
            if (row.NextUseTick != 0 && tick < row.NextUseTick)
            {
                Wire.AppendReject(row.PendingReply, Opcodes.Use, ProtocolConstants.RejectUseTooSoon);
                continue;
            }

            row.NextUseTick = tick + (uint)ProtocolConstants.UseCooldownTicks;
            var outcome = (ushort)UseTable.Roll(_useRng.NextF64());
            row.Balance += UseTable.Reward(outcome);
            Wire.AppendResult(row.PendingReply, payloadSeq, outcome, row.Balance);
        }

        row.ParkedUses.Clear();
    }

    private void DrawUniformSpawn(int slot)
    {
        var size = (float)ProtocolConstants.WorldSize;
        for (var attempt = 0; attempt < 100_000; attempt++)
        {
            var u = _spawnRng.NextF64();
            var v = _spawnRng.NextF64();
            var x = Math.Clamp((float)(u * size), 0f, size);
            var y = Math.Clamp((float)(v * size), 0f, size);
            if (_terrain is null || _terrain.Allows(x, y, 0))
            {
                _x[slot] = x;
                _y[slot] = y;
                return;
            }
        }

        throw new InvalidOperationException("No layer-0 cell accepted a spawn draw.");
    }

    private bool CellAllows(int slot, byte layer)
    {
        if (layer >= TerrainMap.LayerCount)
            return false;
        if (_terrain is null)
            return layer == 0;
        return _terrain.Allows(_x[slot], _y[slot], layer);
    }

    /// <summary>Plan §7.1. Internal for benchmarks.</summary>
    internal void RebuildGrid()
    {
        Array.Clear(_cellCounts);
        var live = 0;
        for (var i = 0; i < _sessions.Count; i++)
        {
            if (_sessions[i].Phase != SessionPhase.Welcomed)
                continue;
            _cellOf[i] = SpatialGrid.CellOf(_y[i]) * SpatialGrid.GridSize
                         + SpatialGrid.CellOf(_x[i]);
            _cellCounts[_cellOf[i]]++;
            live++;
        }

        var acc = 0;
        for (var c = 0; c < SpatialGrid.CellCount; c++)
        {
            _cellStart[c] = acc;
            acc += _cellCounts[c];
            _cursor[c] = 0;
        }

        if (live > _items.Length)
        {
            var cap = Math.Max(live, _items.Length * 2);
            Array.Resize(ref _items, cap);
            Array.Resize(ref _gridX, cap);
            Array.Resize(ref _gridY, cap);
            Array.Resize(ref _gridId, cap);
        }

        for (var i = 0; i < _sessions.Count; i++)
        {
            if (_sessions[i].Phase != SessionPhase.Welcomed)
                continue;
            var cell = _cellOf[i];
            var at = _cellStart[cell] + _cursor[cell]++;
            _items[at] = i;
            _gridX[at] = _x[i];
            _gridY[at] = _y[i];
            _gridId[at] = _playerId[i];
        }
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

    private PortBatch[] SnapshotAndPack(uint tick, long drainTicks, long gridTicks)
    {
        for (var port = 0; port < ProtocolConstants.PortCount; port++)
        {
            var batch = _pool.Acquire(port);
            batch.Tick = tick;
            _packed[port] = batch;
        }

        ApplyClaims();

        VisiblePairsThisTick = 0;
        StateRecordsThisTick = 0;
        ReliableDatagramsThisTick = 0;
        StateDatagramsThisTick = 0;
        TickEndDatagramsThisTick = 0;
        ReliableBytesThisTick = 0;
        StateBytesThisTick = 0;
        TickEndBytesThisTick = 0;
        SnapshotOmitThisTick = 0;
        MaxNsegThisTick = 0;
        MaxReliableChunksThisTick = 0;
        for (var port = 0; port < ProtocolConstants.PortCount; port++)
            _portSlots[port].Clear();
        for (var i = 0; i < _sessions.Count; i++)
        {
            var row = _sessions[i];
            if (row.Phase == SessionPhase.Welcomed)
                _portSlots[row.PortIndex].Add(i);
        }

        PrepareScratchStamps();
        var interestStart = Stopwatch.GetTimestamp();
        Parallel.For(0, ProtocolConstants.PortCount, port =>
        {
            var scratch = _scratch[port];
            scratch.Pairs = 0;
            scratch.Records = 0;
            var slots = _portSlots[port];
            for (var n = 0; n < slots.Count; n++)
            {
                var i = slots[n];
                var session = _sessions[i];
                if ((tick & 3) == (session.PlayerId & 3))
                    BuildInterest(i, session, scratch);
                else
                    BuildNearInterest(i, session, scratch);
                scratch.Records += session.StateCount;
            }
        });

        var pairs = 0;
        var records = 0;
        for (var port = 0; port < ProtocolConstants.PortCount; port++)
        {
            pairs += _scratch[port].Pairs;
            records += _scratch[port].Records;
        }

        VisiblePairsThisTick = pairs;
        StateRecordsThisTick = records;

        var packStart = Stopwatch.GetTimestamp();
        Parallel.For(0, ProtocolConstants.PortCount, port =>
        {
            var scratch = _scratch[port];
            scratch.Counts = default;
            scratch.MaxNseg = 0;
            scratch.MaxReliable = 0;
            var batch = _packed[port];
            var slots = _portSlots[port];
            for (var n = 0; n < slots.Count; n++)
            {
                var i = slots[n];
                PackSession(batch, i, _sessions[i], tick, scratch);
            }
        });

        for (var port = 0; port < ProtocolConstants.PortCount; port++)
        {
            var scratch = _scratch[port];
            AddPackCounts(ref _stepMetrics, scratch.Counts);
            if (scratch.MaxNseg > MaxNsegThisTick)
                MaxNsegThisTick = scratch.MaxNseg;
            if (scratch.MaxReliable > MaxReliableChunksThisTick)
                MaxReliableChunksThisTick = scratch.MaxReliable;
        }

        ReliableDatagramsThisTick = _stepMetrics.ReliableDatagrams;
        StateDatagramsThisTick = _stepMetrics.StateDatagrams;
        TickEndDatagramsThisTick = _stepMetrics.TickEndDatagrams;
        ReliableBytesThisTick = _stepMetrics.ReliableBytes;
        StateBytesThisTick = _stepMetrics.StateBytes;
        TickEndBytesThisTick = _stepMetrics.TickEndBytes;
        SnapshotOmitThisTick = _stepMetrics.SnapshotOmit;

        // Free closed slots after the leave snapshot has been packed for observers.
        // Swap-remove keeps hot arrays dense with the cold list.
        for (var i = _sessions.Count - 1; i >= 0; i--)
        {
            var row = _sessions[i];
            if (row.Phase != SessionPhase.Closing)
                continue;
            _bySession.Remove(row.SessionId);
            if (row.PlayerId != 0 && row.PlayerId < _slotOf.Length)
                _slotOf[row.PlayerId] = -1;
            ReturnOutbound(row);
            var last = _sessions.Count - 1;
            if (i != last)
            {
                SwapHot(i, last);
                _sessions[i] = _sessions[last];
                _bySession[_sessions[i].SessionId] = i;
                if (_sessions[i].PlayerId != 0)
                    _slotOf[_sessions[i].PlayerId] = i;
            }

            _sessions.RemoveAt(last);
        }

        LastDrainTicks = drainTicks;
        LastGridTicks = gridTicks;
        LastInterestTicks = packStart - interestStart;
        LastPackTicks = Stopwatch.GetTimestamp() - packStart;
        return _packed;
    }

    private void PrepareScratchStamps()
    {
        var needed = _slotOf.Length;
        for (var port = 0; port < _scratch.Length; port++)
        {
            var stamp = _scratch[port].Stamp;
            if (stamp.Length >= needed)
                continue;
            var cap = stamp.Length;
            while (cap < needed)
                cap *= 2;
            Array.Resize(ref stamp, cap);
            _scratch[port].Stamp = stamp;
        }
    }

    /// <summary>
    /// Stripe tick: full keep radius. Near and far STATE both go out. Far enter and leave
    /// are reconciled here. Called only when <c>(tick &amp; 3) == (playerId &amp; 3)</c>.
    /// </summary>
    private void BuildInterest(int selfSlot, SessionRow session, PortScratch scratch)
    {
        session.PendingInfoIds.Clear();
        session.PendingLeaveIds.Clear();
        session.StateCount = 0;

        if (scratch.Gen > int.MaxValue - 2)
        {
            Array.Clear(scratch.Stamp);
            scratch.Gen = 2;
        }

        var gen = scratch.Gen += 2;
        foreach (var id in session.Visible)
        {
            scratch.Stamp[id] = gen;
            scratch.Touched.Add(id);
        }

        var scan = session.VisibleScratch;
        scan.Clear();
        scratch.Dist2.Clear();
        var sx = _x[selfSlot];
        var sy = _y[selfSlot];
        var window = SpatialGrid.Window(sx, sy);
        for (var r = window.R0; r <= window.R1; r++)
        {
            var top = r * SpatialGrid.CellSize;
            var bot = top + SpatialGrid.CellSize;
            var rowDy = sy < top ? top - sy : sy > bot ? sy - bot : 0f;
            if (rowDy > ProtocolConstants.KeepRadius)
                continue;
            var half = MathF.Sqrt(MathF.Max(0f, KeepR2 - rowDy * rowDy));
            var c0 = Math.Max(window.C0, SpatialGrid.CellOf(sx - half) - 1);
            var c1 = Math.Min(window.C1, SpatialGrid.CellOf(sx + half) + 1);
            for (var c = c0; c <= c1; c++)
            {
                var cell = r * SpatialGrid.GridSize + c;
                var start = _cellStart[cell];
                var end = start + _cellCounts[cell];
                for (var k = start; k < end; k++)
                {
                    var slot = _items[k];
                    if (slot == selfSlot)
                        continue;
                    var id = _gridId[k];
                    var dx = _gridX[k] - sx;
                    var dy = _gridY[k] - sy;
                    var d2 = dx * dx + dy * dy;
                    var wasVisible = scratch.Stamp[id] == gen;
                    if (d2 > (wasVisible ? KeepR2 : EnterR2))
                        continue;
                    scan.Add(id);
                    scratch.Dist2.Add(d2);
                }
            }
        }

        foreach (var id in scan)
        {
            if (scratch.Stamp[id] != gen)
                session.PendingInfoIds.Add(id);
            scratch.Stamp[id] = gen + 1;
            scratch.Touched.Add(id);
        }

        foreach (var id in session.Visible)
        {
            if (scratch.Stamp[id] == gen)
                session.PendingLeaveIds.Add(id);
        }

        EnsureStateCapacity(session, scan.Count);
        var nearCount = 0;
        for (var n = 0; n < scan.Count; n++)
        {
            if (scratch.Dist2[n] > NearR2)
                continue;
            AppendState(session, scan[n]);
            nearCount++;
        }

        for (var n = 0; n < scan.Count; n++)
        {
            if (scratch.Dist2[n] <= NearR2)
                continue;
            AppendState(session, scan[n]);
        }

        session.StateNearCount = nearCount;
        if (session.StateCount > session.StateNearCount)
            session.FarOwed = true;

        scratch.Pairs += scan.Count;

        foreach (var id in scratch.Touched)
            scratch.Stamp[id] = 0;
        scratch.Touched.Clear();

        (session.Visible, session.VisibleScratch) = (scan, session.Visible);
    }

    /// <summary>
    /// Non-stripe tick: 50-unit walk only. Far ids already visible stay, with no STATE and no
    /// LEAVE, unless the session is gone, past 155, or a stripe's far STATE is still unclaimed.
    /// </summary>
    private void BuildNearInterest(int selfSlot, SessionRow session, PortScratch scratch)
    {
        session.PendingInfoIds.Clear();
        session.PendingLeaveIds.Clear();
        session.StateCount = 0;

        if (scratch.Gen > int.MaxValue - 2)
        {
            Array.Clear(scratch.Stamp);
            scratch.Gen = 2;
        }

        var gen = scratch.Gen += 2;
        foreach (var id in session.Visible)
        {
            scratch.Stamp[id] = gen;
            scratch.Touched.Add(id);
        }

        var scan = session.VisibleScratch;
        scan.Clear();
        var sx = _x[selfSlot];
        var sy = _y[selfSlot];
        var window = SpatialGrid.NearWindow(sx, sy);
        for (var r = window.R0; r <= window.R1; r++)
        {
            for (var c = window.C0; c <= window.C1; c++)
            {
                var cell = r * SpatialGrid.GridSize + c;
                var start = _cellStart[cell];
                var end = start + _cellCounts[cell];
                for (var k = start; k < end; k++)
                {
                    var slot = _items[k];
                    if (slot == selfSlot)
                        continue;
                    var dx = _gridX[k] - sx;
                    var dy = _gridY[k] - sy;
                    var d2 = dx * dx + dy * dy;
                    if (d2 > NearR2)
                        continue;
                    var id = _gridId[k];
                    if (scratch.Stamp[id] != gen)
                        session.PendingInfoIds.Add(id);
                    scratch.Stamp[id] = gen + 1;
                    scratch.Touched.Add(id);
                    scan.Add(id);
                    AppendState(session, id);
                }
            }
        }

        session.StateNearCount = session.StateCount;
        foreach (var id in session.Visible)
        {
            if (scratch.Stamp[id] != gen)
                continue;
            if (LeavesView(id, sx, sy))
                session.PendingLeaveIds.Add(id);
            else
            {
                scan.Add(id);
                if (session.FarOwed)
                    AppendState(session, id);
            }
        }

        scratch.Pairs += scan.Count;

        foreach (var id in scratch.Touched)
            scratch.Stamp[id] = 0;
        scratch.Touched.Clear();

        (session.Visible, session.VisibleScratch) = (scan, session.Visible);
    }

    /// <summary>A held id the near walk did not see. Closing and missing rows leave even inside 155.</summary>
    private bool LeavesView(uint id, float sx, float sy)
    {
        if (id >= (uint)_slotOf.Length)
            return true;
        var slot = _slotOf[id];
        if ((uint)slot >= (uint)_sessions.Count)
            return true;
        var row = _sessions[slot];
        if (row.Phase == SessionPhase.Closing || row.PlayerId != id)
            return true;
        var dx = _x[slot] - sx;
        var dy = _y[slot] - sy;
        return dx * dx + dy * dy > KeepR2;
    }

    private void AppendState(SessionRow session, uint id)
    {
        var slot = _slotOf[id];
        EnsureStateCapacity(session, session.StateCount + 1);
        var si = session.StateCount++;
        session.StateIds[si] = id;
        session.StateX[si] = _x[slot];
        session.StateY[si] = _y[slot];
        session.StateFlags[si] = _flags[slot];
    }

    private void PackSession(PortBatch batch, int slot, SessionRow row, uint tick, PortScratch scratch)
    {
        scratch.FrameScratch.Clear();
        var x = _x[slot];
        var y = _y[slot];

        if (row.NeedsWelcome)
        {
            Wire.AppendWelcome(scratch.FrameScratch, row.PlayerId, tick, x, y, row.Name);
            row.NeedsWelcome = false;
        }

        // HOTSPOT on join shares the WELCOME reliable group (F-Hello: one datagram).
        // Later jumps coalesce onto a retained HOTSPOT-only outbound slot (0 alloc).
        if (row.NeedsHotspot)
        {
            if (scratch.FrameScratch.Count == 0
                && row.PendingReply.Count == 0
                && row.PendingInfoIds.Count == 0
                && row.PendingLeaveIds.Count == 0
                && TryCoalesceHotspot(row, tick, scratch))
            {
                row.NeedsHotspot = false;
            }
            else
            {
                Wire.AppendHotspot(
                    scratch.FrameScratch,
                    tick,
                    (float)_hotspot.X,
                    (float)_hotspot.Y,
                    ProtocolConstants.HotspotRadius);
                row.NeedsHotspot = false;
            }
        }

        // Same order as Tidepool send_tick: events (REJECT/RESULT), then interest.
        if (row.PendingReply.Count > 0)
        {
            scratch.FrameScratch.AddRange(row.PendingReply);
            row.PendingReply.Clear();
        }

        foreach (var id in row.PendingInfoIds)
        {
            var targetSlot = _slotOf[id];
            if (targetSlot < 0)
                continue;
            Wire.AppendInfo(scratch.FrameScratch, id, _sessions[targetSlot].Name);
        }

        row.PendingInfoIds.Clear();

        if (row.PendingLeaveIds.Count > 0)
        {
            Wire.AppendLeave(scratch.FrameScratch, tick, CollectionsMarshal.AsSpan(row.PendingLeaveIds));
            row.PendingLeaveIds.Clear();
        }

        scratch.TickEnd.Clear();
        Wire.AppendTickEnd(
            scratch.TickEnd,
            tick,
            _lastMoveSeq[slot],
            x,
            y,
            _flags[slot],
            _layer[slot]);

        EnqueueReliableScratch(row, tick, scratch);
        NoteStaleLayerRejects(row, tick);

        // Due chunks ride this snapshot, oldest first. A chunk stays due until the
        // batch that copied it is claimed. An aged resend waits 5 ticks after that claim.
        scratch.Due.Clear();
        var resendAfter = (uint)ProtocolConstants.ReliableResendTicks;
        for (var i = row.OutboundHead; i < row.Outbound.Count; i++)
        {
            var queued = row.Outbound[i];
            var aged = !queued.Due && tick >= queued.FirstSentTick + resendAfter;
            if (!queued.Due && !aged)
                continue;
            scratch.Due.Add(i);
        }

        EmitSnapshotDatagrams(batch, row, tick, row.SendNext, scratch);
    }

    /// <summary>Split the port frame scratch into reliable chunks and append them.</summary>
    private void EnqueueReliableScratch(SessionRow row, uint tick, PortScratch scratch)
    {
        if (scratch.FrameScratch.Count == 0)
            return;

        SplitReliableChunks(CollectionsMarshal.AsSpan(scratch.FrameScratch), scratch.Chunks);
        var frames = CollectionsMarshal.AsSpan(scratch.FrameScratch);
        for (var i = 0; i < scratch.Chunks.Count; i++)
        {
            var chunk = scratch.Chunks[i];
            var rented = RentReliableBody(scratch, chunk.Length);
            frames.Slice(chunk.Offset, chunk.Length).CopyTo(rented);
            var body = rented.AsSpan(0, chunk.Length);
            var isHotspotOnly = IsHotspotOnlyFrame(body);
            var rejectFrames = CountLayerRejects(body);
            var ahead = row.Outbound.Count - row.OutboundHead;
            if (rejectFrames > 0)
            {
                scratch.Counts.RejectPacked += rejectFrames;
                GameMetrics.RecordRejectChunk(ahead, UnackedReliableBytes(row));
            }

            row.Outbound.Add(new OutboundReliable(
                row.SendNext,
                rented,
                chunk.Length,
                FirstSentTick: 0,
                Pooled: true,
                CreatedTick: tick,
                InitialSendTick: 0,
                LayerRejectFrames: rejectFrames,
                ChunksAhead: ahead,
                Due: true));
            if (isHotspotOnly)
                row.HotspotOutboundIndex = row.Outbound.Count - 1;
            row.SendNext++;
        }

        scratch.FrameScratch.Clear();

        if (UnackedReliableBytes(row) > ProtocolConstants.MaxUnackedReliableBytes)
        {
            row.Closing = true;
            row.Phase = SessionPhase.Closing;
        }
    }

    private void NoteStaleLayerRejects(SessionRow row, uint tick)
    {
        for (var i = row.OutboundHead; i < row.Outbound.Count; i++)
        {
            var queued = row.Outbound[i];
            if (queued.LayerRejectFrames <= 0 || queued.SlowNoted)
                continue;
            if (tick - queued.CreatedTick < LayerRejectReplyTicks)
                continue;

            GameMetrics.NoteLayerRejectProbe(new GameMetrics.LayerRejectProbe(
                row.PlayerId,
                queued.Seq,
                queued.CreatedTick,
                queued.ChunksAhead,
                AckTick: 0,
                Trimmed: false));
            row.Outbound[i] = queued with { SlowNoted = true };
        }
    }

    /// <summary>
    /// Rewrite an existing HOTSPOT-only outbound slot in place (fixed frame size).
    /// Returns false when no such slot exists yet (first jump after join blob).
    /// </summary>
    private bool TryCoalesceHotspot(SessionRow row, uint tick, PortScratch scratch)
    {
        scratch.Hotspot.Clear();
        Wire.AppendHotspot(
            scratch.Hotspot,
            tick,
            (float)_hotspot.X,
            (float)_hotspot.Y,
            ProtocolConstants.HotspotRadius);
        var needed = scratch.Hotspot.Count;

        var idx = row.HotspotOutboundIndex;
        if (idx < row.OutboundHead || idx >= row.Outbound.Count)
            return false;

        var existing = row.Outbound[idx];
        if (!IsHotspotOnlyFrame(existing.Body.AsSpan(0, existing.Length)))
        {
            row.HotspotOutboundIndex = -1;
            return false;
        }

        if (existing.Body.Length < needed)
            return false;

        CollectionsMarshal.AsSpan(scratch.Hotspot).CopyTo(existing.Body);
        row.Outbound[idx] = existing with { Length = needed, Due = true };
        return true;
    }

    private static bool IsHotspotOnlyFrame(ReadOnlySpan<byte> body)
    {
        if (body.Length < 3)
            return false;
        var len = body[0] | (body[1] << 8);
        return 2 + len == body.Length && body[2] == Opcodes.Hotspot;
    }

    /// <summary>Count LAYER REJECT frames in a reliable body. No allocation.</summary>
    private static int CountLayerRejects(ReadOnlySpan<byte> body)
    {
        var layerRejects = 0;
        var cursor = 0;
        while (cursor + 2 <= body.Length)
        {
            var len = body[cursor] | (body[cursor + 1] << 8);
            var frame = cursor + 2;
            if (len < 1 || frame + len > body.Length)
                break;
            if (body[frame] == Opcodes.Reject
                && len >= 3
                && body[frame + 1] == Opcodes.Layer)
                layerRejects++;
            cursor = frame + len;
        }

        return layerRejects;
    }

    private static byte[] RentReliableBody(PortScratch scratch, int length)
    {
        var b = ReliableClass(length);
        var bucket = scratch.Buckets[b];
        if (bucket.Count > 0)
        {
            var last = bucket.Count - 1;
            var buf = bucket[last];
            bucket.RemoveAt(last);
            return buf;
        }

        var cap = 16 << b;
        if (cap < length)
            cap = length;
        return new byte[cap];
    }

    private void ReturnReliableBody(SessionRow row, byte[] body) =>
        _scratch[row.PortIndex].Buckets[ReliableClass(body.Length)].Add(body);

    private static int ReliableClass(int length)
    {
        var cap = 16;
        var b = 0;
        while (cap < length && b < ReliableBucketCount - 1)
        {
            cap <<= 1;
            b++;
        }

        return b;
    }

    private static List<byte[]>[] CreateReliableBuckets()
    {
        var buckets = new List<byte[]>[ReliableBucketCount];
        for (var i = 0; i < buckets.Length; i++)
            buckets[i] = new List<byte[]>(16);
        return buckets;
    }

    private void EmitSnapshotDatagrams(
        PortBatch batch,
        SessionRow row,
        uint tick,
        uint relNext,
        PortScratch scratch)
    {
        var stateCount = row.StateCount;
        var nearCount = row.StateNearCount;

        // STATE plan assumes reliable datagrams are separate; TICK_END rides the last
        // reliable datagram when there is no STATE. Near records are a prefix of the
        // state arrays, so a cap trim drops the far tail first.
        var stateSegs = SegmentsFor(stateCount);

        var dueCount = scratch.Due.Count;
        var demand = dueCount + stateSegs;
        if (demand == 0)
            demand = 1;
        if (demand > scratch.MaxNseg)
            scratch.MaxNseg = demand;
        if (dueCount > scratch.MaxReliable)
            scratch.MaxReliable = dueCount;

        var cap = ProtocolConstants.MaxDatagramsPerTick;
        if (dueCount + stateSegs > cap)
        {
            var room = Math.Max(0, cap - dueCount);
            var fitted = FitStateRecords(nearCount, stateCount, room);
            if (fitted < stateCount)
                scratch.Counts.SnapshotOmit = 1;
            stateCount = fitted;
            stateSegs = SegmentsFor(stateCount);
        }

        if (stateCount > nearCount)
            row.FarPackedGeneration = batch.Generation;

        Span<int> statePerSeg = stackalloc int[64];
        var packedStateSegs = stateCount > 0 ? PlanStateSegments(stateCount, statePerSeg) : 0;
        var reliableToPack = Math.Min(dueCount, cap);
        if (dueCount > reliableToPack)
        {
            scratch.Counts.NsegTruncated++;
            scratch.Counts.AgedSkipped += dueCount - reliableToPack;
        }

        var nseg = reliableToPack + packedStateSegs;
        if (nseg == 0)
            nseg = 1; // TICK_END only

        var seg = 0;
        var recordOffset = 0;
        var stateSegIndex = 0;

        for (var i = 0; i < reliableToPack; i++)
        {
            var index = scratch.Due[i];
            var queued = row.Outbound[index];
            scratch.Unreliable.Clear();
            if (seg == nseg - 1)
                AppendTickEndScratch(scratch);
            AddPackedDatagram(
                batch, row, tick, relNext, (byte)seg, (byte)nseg,
                queued.Seq, queued.Body.AsSpan(0, queued.Length),
                queued.LayerRejectFrames,
                stateBearing: false,
                scratch);
            NotePacked(row, index, tick, batch.Generation, scratch);
            seg++;
        }

        while (seg < nseg)
        {
            var take = stateSegIndex < packedStateSegs ? statePerSeg[stateSegIndex++] : 0;
            var isLast = seg == nseg - 1;
            scratch.Unreliable.Clear();
            if (take > 0)
            {
                Wire.AppendState(
                    scratch.Unreliable,
                    tick,
                    row.StateIds.AsSpan(0, stateCount),
                    row.StateX.AsSpan(0, stateCount),
                    row.StateY.AsSpan(0, stateCount),
                    row.StateFlags.AsSpan(0, stateCount),
                    recordOffset,
                    take);
                recordOffset += take;
            }

            if (isLast)
                AppendTickEndScratch(scratch);

            AddPackedDatagram(
                batch, row, tick, relNext, (byte)seg, (byte)nseg,
                reliableSeq: null, reliableBody: ReadOnlySpan<byte>.Empty,
                layerRejectFrames: 0,
                stateBearing: take > 0,
                scratch: scratch);
            seg++;
        }
    }

    /// <summary>
    /// Stamp the batch generation on a copied chunk. <see cref="ApplyClaims"/> writes
    /// <c>FirstSentTick</c> once that generation is taken. A 255-cap skip is not stamped.
    /// </summary>
    private static void NotePacked(SessionRow row, int index, uint tick, long generation, PortScratch scratch)
    {
        var queued = row.Outbound[index];
        if (queued.IncludedInGeneration == 0)
        {
            if (queued.Due)
            {
                scratch.Counts.RejectSent += queued.LayerRejectFrames;
                var initial = queued.InitialSendTick == 0 ? tick : queued.InitialSendTick;
                row.Outbound[index] = queued with
                {
                    IncludedInGeneration = generation,
                    InitialSendTick = initial,
                };
                return;
            }

            scratch.Counts.AgedSent++;
            scratch.Counts.RejectResent += queued.LayerRejectFrames;
        }

        row.Outbound[index] = queued with { IncludedInGeneration = generation };
    }

    /// <summary>
    /// Credit reliable chunks and far <c>STATE</c> that rode a batch egress took,
    /// or that a fixture reclaimed without publishing.
    /// </summary>
    private void ApplyClaims()
    {
        for (var i = 0; i < _sessions.Count; i++)
        {
            var row = _sessions[i];
            var generation = _pool.ClaimedGeneration(row.PortIndex);
            if (generation == 0)
                continue;

            var claimedTick = _pool.ClaimedTick(row.PortIndex);
            if (row.FarPackedGeneration == generation)
            {
                row.FarOwed = false;
                row.FarPackedGeneration = 0;
            }

            for (var n = row.OutboundHead; n < row.Outbound.Count; n++)
            {
                var queued = row.Outbound[n];
                if (queued.IncludedInGeneration != generation)
                    continue;
                var initial = queued.InitialSendTick == 0 ? claimedTick : queued.InitialSendTick;
                row.Outbound[n] = queued with
                {
                    Due = false,
                    FirstSentTick = claimedTick,
                    InitialSendTick = initial,
                    IncludedInGeneration = 0,
                };
            }
        }
    }

    private static void AppendTickEndScratch(PortScratch scratch)
    {
        var dest = scratch.Unreliable;
        var src = CollectionsMarshal.AsSpan(scratch.TickEnd);
        var at = dest.Count;
        CollectionsMarshal.SetCount(dest, at + src.Length);
        src.CopyTo(CollectionsMarshal.AsSpan(dest).Slice(at));
    }

    private void AddPackedDatagram(
        PortBatch batch,
        SessionRow row,
        uint tick,
        uint relNext,
        byte seg,
        byte nseg,
        uint? reliableSeq,
        ReadOnlySpan<byte> reliableBody,
        int layerRejectFrames,
        bool stateBearing,
        PortScratch scratch)
    {
        var (slot, pinned) = batch.TakeSlot();
        var length = Wire.PackData(
            slot,
            row.SessionId,
            row.RecvNext,
            tick,
            relNext,
            seg,
            nseg,
            reliableSeq,
            reliableBody,
            CollectionsMarshal.AsSpan(scratch.Unreliable));
        batch.Datagrams.Add(new OutboundDatagram(row.Endpoint, slot, length, pooled: false, pinned: pinned));
        if (reliableBody.Length > 0)
        {
            scratch.Counts.ReliableDatagrams++;
            scratch.Counts.ReliableBytes += length;
        }
        else if (stateBearing)
        {
            scratch.Counts.StateDatagrams++;
            scratch.Counts.StateBytes += length;
        }
        else
        {
            scratch.Counts.TickEndDatagrams++;
            scratch.Counts.TickEndBytes += length;
        }
        if (layerRejectFrames > 0)
        {
            batch.LayerRejectDatagrams++;
            batch.LayerRejectFrames += layerRejectFrames;
        }
    }

    /// <summary>Split frame bytes into ≤ REL_MAX chunks on frame boundaries.</summary>
    private static void SplitReliableChunks(ReadOnlySpan<byte> frames, List<(int Offset, int Length)> chunks)
    {
        chunks.Clear();
        var start = 0;
        var cursor = 0;
        while (cursor < frames.Length)
        {
            if (frames.Length - cursor < 2)
                break;
            var len = frames[cursor] | (frames[cursor + 1] << 8);
            var frameBytes = 2 + len;
            if (cursor + frameBytes > frames.Length)
                break;

            if (cursor > start && (cursor + frameBytes - start) > ProtocolConstants.ReliableGroupMaxBytes)
            {
                chunks.Add((start, cursor - start));
                start = cursor;
            }

            cursor += frameBytes;
        }

        if (cursor > start)
            chunks.Add((start, cursor - start));
    }

    /// <summary>
    /// Largest prefix of the state array that fits in <paramref name="room"/> datagrams.
    /// Near records are kept whole, or the prefix is empty when they do not fit.
    /// </summary>
    private static int FitStateRecords(int nearCount, int stateCount, int room)
    {
        if (room <= 0 || stateCount <= 0)
            return 0;
        if (SegmentsFor(stateCount) <= room)
            return stateCount;
        if (nearCount > 0 && SegmentsFor(nearCount) > room)
            return 0;

        var lo = nearCount;
        var hi = stateCount;
        while (lo < hi)
        {
            var mid = lo + ((hi - lo + 1) / 2);
            if (SegmentsFor(mid) <= room)
                lo = mid;
            else
                hi = mid - 1;
        }

        return lo;
    }

    /// <summary>Datagrams a STATE record count needs. Matches <see cref="PlanStateSegments"/>.</summary>
    private static int SegmentsFor(int stateCount)
    {
        if (stateCount <= 0)
            return 0;

        var budget = Wire.DataPayloadBudget(0, hasReliable: false);
        var per = MaxStateRecords(budget);
        var withEnd = MaxStateRecords(budget - TickEndFrameBytes);
        if (stateCount <= withEnd)
            return 1;

        var segs = 0;
        var remaining = stateCount;
        while (remaining > withEnd)
        {
            segs++;
            remaining -= per;
        }

        return segs + 1;
    }

    /// <summary>
    /// Fills <paramref name="perSeg"/> with STATE record counts per datagram (no reliable).
    /// TICK_END is reserved on the last segment only.
    /// </summary>
    private static int PlanStateSegments(int stateCount, Span<int> perSeg)
    {
        var remaining = stateCount;
        var nseg = 0;

        while (true)
        {
            if (nseg >= perSeg.Length)
                throw new InvalidOperationException("Snapshot exceeded segment scratch.");

            var budget = Wire.DataPayloadBudget(0, hasReliable: false);
            var maxWithEnd = MaxStateRecords(budget - TickEndFrameBytes);
            if (remaining <= maxWithEnd)
            {
                perSeg[nseg++] = remaining;
                return nseg;
            }

            var take = Math.Min(MaxStateRecords(budget), remaining);
            if (take <= 0)
                throw new InvalidOperationException("STATE record cannot fit in a datagram.");
            perSeg[nseg++] = take;
            remaining -= take;
        }
    }

    private static int MaxStateRecords(int unreliableBudget)
    {
        if (unreliableBudget < Wire.StateFrameBytes(1))
            return 0;
        return (unreliableBudget - 9) / ProtocolConstants.StateRecordBytes;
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
        Array.Resize(ref _playerId, cap);
        Array.Resize(ref _cellOf, cap);
        Array.Resize(ref _items, cap);
        Array.Resize(ref _gridX, cap);
        Array.Resize(ref _gridY, cap);
        Array.Resize(ref _gridId, cap);
    }

    private void EnsurePlayerIdCapacity(uint id)
    {
        var needed = (int)id + 1;
        if (needed <= _slotOf.Length)
            return;

        var cap = _slotOf.Length;
        while (cap < needed)
            cap *= 2;

        var oldSlot = _slotOf.Length;
        Array.Resize(ref _slotOf, cap);
        Array.Fill(_slotOf, -1, oldSlot, cap - oldSlot);
    }

    private static void EnsureStateCapacity(SessionRow row, int needed)
    {
        if (needed <= row.StateIds.Length)
            return;
        var cap = Math.Max(needed, row.StateIds.Length == 0 ? 16 : row.StateIds.Length * 2);
        while (cap < needed)
            cap *= 2;
        Array.Resize(ref row.StateIds, cap);
        Array.Resize(ref row.StateX, cap);
        Array.Resize(ref row.StateY, cap);
        Array.Resize(ref row.StateFlags, cap);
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
        _playerId[slot] = 0;
        _cellOf[slot] = 0;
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
        (_playerId[a], _playerId[b]) = (_playerId[b], _playerId[a]);
        (_cellOf[a], _cellOf[b]) = (_cellOf[b], _cellOf[a]);
    }

    private void ReturnOutbound(SessionRow row)
    {
        for (var i = row.OutboundHead; i < row.Outbound.Count; i++)
        {
            var o = row.Outbound[i];
            if (o.LayerRejectFrames > 0)
                GameMetrics.NoteRejectDropped(o.LayerRejectFrames);
            if (o.Pooled && o.Body is not null)
                ReturnReliableBody(row, o.Body);
        }

        row.Outbound.Clear();
        row.OutboundHead = 0;
        row.HotspotOutboundIndex = -1;
    }

    private static long UnackedReliableBytes(SessionRow row)
    {
        long sum = 0;
        for (var i = row.OutboundHead; i < row.Outbound.Count; i++)
            sum += row.Outbound[i].Length;
        return sum;
    }

    /// <summary>
    /// Bench seam: ack every unacked reliable chunk so the next step starts from an empty queue.
    /// </summary>
    internal void AckAllForBench(uint tick)
    {
        foreach (var row in _sessions)
        {
            row.PeerAck = row.SendNext;
            TrimAcked(row, tick);
        }
    }

    /// <summary>
    /// Bench helper: mark a hotspot period jump so the next <see cref="Step"/> fans out HOTSPOT.
    /// Used to pay first-jump body retention during setup (subsequent jumps coalesce).
    /// </summary>
    internal void TriggerHotspotJumpForBench()
    {
        _hotspot.Seek(_hotspot.Period + 1);
        foreach (var row in _sessions)
        {
            if (row.Phase == SessionPhase.Welcomed)
                row.NeedsHotspot = true;
        }
    }

    private static void AddPackCounts(ref GameMetrics.TickCounts dest, in GameMetrics.TickCounts src)
    {
        dest.RejectPacked += src.RejectPacked;
        dest.RejectSent += src.RejectSent;
        dest.RejectResent += src.RejectResent;
        dest.AgedSent += src.AgedSent;
        dest.AgedSkipped += src.AgedSkipped;
        dest.NsegTruncated += src.NsegTruncated;
        dest.SnapshotOmit += src.SnapshotOmit;
        dest.ReliableDatagrams += src.ReliableDatagrams;
        dest.StateDatagrams += src.StateDatagrams;
        dest.TickEndDatagrams += src.TickEndDatagrams;
        dest.ReliableBytes += src.ReliableBytes;
        dest.StateBytes += src.StateBytes;
        dest.TickEndBytes += src.TickEndBytes;
    }

    /// <summary>
    /// Per-port interest and pack buffers. Sixteen of these run together;
    /// a session is only touched by the scratch of its own port.
    /// </summary>
    private sealed class PortScratch
    {
        public List<float> Dist2 { get; } = new(64);
        public List<uint> Touched { get; } = new(64);
        public int[] Stamp = new int[InitialCapacity];
        public int Gen = 2;
        public List<byte> FrameScratch { get; } = new(256);
        public List<byte> Unreliable { get; } = new(512);
        public List<byte> TickEnd { get; } = new(32);
        public List<byte> Hotspot { get; } = new(32);
        public List<(int Offset, int Length)> Chunks { get; } = new(8);
        public List<int> Due { get; } = new(16);
        public List<byte[]>[] Buckets = CreateReliableBuckets();
        public GameMetrics.TickCounts Counts;
        public int Pairs;
        public int Records;
        public int MaxNseg;
        public int MaxReliable;
    }

    private const int MaxOooBuffered = 256;
    /// <summary>Bot REPLY window: 2 seconds at 50 ms. A LAYER REJECT still queued then is logged once.</summary>
    private const uint LayerRejectReplyTicks = 40;

    /// <summary>Frames of one ahead-of-cursor reliable body, in wire order. Closed after its commit.</summary>
    private sealed class PendingBody
    {
        public List<ReliableInput> Frames { get; } = new(2);
        public bool Closed;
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
        public ulong Balance;
        public uint NextUseTick;
        public byte Unlocked = TerrainMap.OpenFreeMask;
        public Dictionary<uint, PendingBody> Ooo { get; } = new(8);
        public List<byte> ParkedLayers { get; } = new(2);
        public List<uint> ParkedUses { get; } = new(2);
        public List<byte> PendingReply { get; } = new(32);
        public List<uint> Visible = new(16);
        /// <summary>Previous visible-id buffer. Swapped with <see cref="Visible"/> after each scan.</summary>
        public List<uint> VisibleScratch = new(16);
        /// <summary>Index of the first unacked outbound slot. Ack advances this; it does not shift the tail.</summary>
        public int OutboundHead;
        public List<uint> PendingInfoIds { get; } = new(8);
        public List<uint> PendingLeaveIds { get; } = new(8);
        public uint[] StateIds = Array.Empty<uint>();
        public float[] StateX = Array.Empty<float>();
        public float[] StateY = Array.Empty<float>();
        public byte[] StateFlags = Array.Empty<byte>();
        public int StateCount;
        /// <summary>Leading <see cref="StateCount"/> entries that are inside 50 units. Far records follow.</summary>
        public int StateNearCount;
        /// <summary>A stripe's far <c>STATE</c> has not been claimed yet. Later ticks repay it.</summary>
        public bool FarOwed;
        /// <summary>Generation of the batch that copied this viewer's far <c>STATE</c>. Zero if none.</summary>
        public long FarPackedGeneration;
        public List<OutboundReliable> Outbound { get; } = new();
        /// <summary>Index of the HOTSPOT-only outbound slot for coalesce, or -1.</summary>
        public int HotspotOutboundIndex = -1;
    }

    private readonly record struct OutboundReliable(
        uint Seq,
        byte[] Body,
        int Length,
        uint FirstSentTick,
        bool Pooled,
        uint CreatedTick = 0,
        uint InitialSendTick = 0,
        int LayerRejectFrames = 0,
        int ChunksAhead = 0,
        bool SlowNoted = false,
        bool Due = false,
        long IncludedInGeneration = 0);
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
    uint LastMoveSeq = 0,
    byte Layer = 0,
    ulong Balance = 0);
