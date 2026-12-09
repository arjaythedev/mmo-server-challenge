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
/// and then hands the returned batches to the egress actors.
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
    private readonly PortBatch[] _batchA;
    private readonly PortBatch[] _batchB;
    private bool _useA = true;
    private uint _nextPlayerId = 1;
    private readonly List<byte> _frameScratch = new(256);
    private readonly List<byte> _unreliableScratch = new(512);
    private readonly List<byte> _tickEndScratch = new(32);
    private readonly List<(int Offset, int Length)> _reliableChunks = new(8);
    /// <summary>Outbound indices due this tick (new or ≥ ReliableResendTicks old).</summary>
    private readonly List<int> _dueOutbound = new(16);
    private GameMetrics.TickCounts _stepMetrics;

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

    // Player-id indexed (grow with _nextPlayerId).
    private int[] _slotOf = new int[InitialCapacity];
    private int[] _stamp = new int[InitialCapacity];

    // Observer scratch (Plan §7.2).
    private List<uint> _current = new(64);
    /// <summary>INFO ids held by the 16-chunk cap. Survives the next interest rebuild.</summary>
    private readonly List<uint> _carryInfo = new(8);
    /// <summary>LEAVE ids held by the 16-chunk cap. Survives the next interest rebuild.</summary>
    private readonly List<uint> _carryLeave = new(8);
    private readonly List<float> _dist2 = new(64);
    private readonly List<uint> _touched = new(64);
    private int _scratchGen = 2;

    // Reliable body free-list (ArrayPool.Shared drops excess under fan-out).
    private readonly List<byte[]> _reliableFree = new(256);
    private readonly List<byte> _hotspotScratch = new(32);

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
        _batchA = CreateBatches();
        _batchB = CreateBatches();
        Array.Fill(_slotOf, -1);
    }

    public int SessionCount => _sessions.Count;

    /// <summary>Sum of visible-set sizes across welcomed observers after the last <see cref="Step"/>.</summary>
    public int VisiblePairsThisTick { get; private set; }

    /// <summary>Sum of STATE records written this tick (after far-tier stripe skips).</summary>
    public int StateRecordsThisTick { get; private set; }

    /// <summary>Stopwatch ticks inside the last <see cref="Step"/>, split by phase.</summary>
    public long LastDrainTicks { get; private set; }
    public long LastGridTicks { get; private set; }
    public long LastInterestTicks { get; private set; }
    public long LastPackTicks { get; private set; }

    /// <summary>Largest <c>nseg</c> among welcomed sessions this tick.</summary>
    public int MaxNsegThisTick { get; private set; }

    /// <summary>Largest reliable-group chunk count among welcomed sessions this tick.</summary>
    public int MaxReliableChunksThisTick { get; private set; }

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
                ApplySequencedReliable(tick, input);
                break;
        }
    }

    /// <summary>
    /// Plan §8: apply in-order; duplicates ignored; gaps wait in a small ooo buffer
    /// (Tidepool caps at 64). Dropping ahead-of-cursor LAYER/USE caused probe timeouts.
    /// </summary>
    private void ApplySequencedReliable(uint tick, in ReliableInput input)
    {
        if (!_bySession.TryGetValue(input.SessionId, out var slot))
            return;

        var row = _sessions[slot];
        row.LastActivityTick = tick;

        if (input.Seq < row.RecvNext)
        {
            if (input.Kind == ReliableKind.Layer)
                _stepMetrics.LayerDuplicate++;
            return;
        }

        if (input.Seq > row.RecvNext)
        {
            if (row.Ooo.Count >= MaxOooBuffered
                && input.Kind is ReliableKind.Layer or ReliableKind.Use)
            {
                // Prefer probe-sensitive messages over MOVE cursor advances when full.
                foreach (var (k, v) in row.Ooo)
                {
                    if (v.Kind != ReliableKind.RecvAdvance)
                        continue;
                    row.Ooo.Remove(k);
                    _stepMetrics.OooEvictRecvAdvance++;
                    break;
                }
            }

            if (row.Ooo.Count < MaxOooBuffered && row.Ooo.TryAdd(input.Seq, input))
            {
                if (input.Kind == ReliableKind.Layer)
                {
                    _stepMetrics.LayerOooBuffered++;
                    GameMetrics.NoteOooDepth(row.Ooo.Count);
                }
            }
            else if (input.Kind == ReliableKind.Layer)
            {
                _stepMetrics.LayerOooDropped++;
            }

            return;
        }

        ApplySequencedExact(row, input);
        row.RecvNext++;
        while (row.Ooo.Remove(row.RecvNext, out var next))
        {
            ApplySequencedExact(row, next);
            row.RecvNext++;
        }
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
        while (row.Outbound.Count > 0 && row.Outbound[0].Seq < row.PeerAck)
        {
            var head = row.Outbound[0];
            row.Outbound.RemoveAt(0);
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
            if (head.Pooled)
                ReturnReliableBody(head.Body);
            if (row.HotspotOutboundIndex == 0)
                row.HotspotOutboundIndex = -1;
            else if (row.HotspotOutboundIndex > 0)
                row.HotspotOutboundIndex--;
        }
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
        // Disconnect LEAVE is emitted by BuildInterest: Closing slots are off-grid,
        // so observers who still list the id QueueLeave via the stamp path.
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
            Array.Resize(ref _items, Math.Max(live, _items.Length * 2));

        for (var i = 0; i < _sessions.Count; i++)
        {
            if (_sessions[i].Phase != SessionPhase.Welcomed)
                continue;
            var cell = _cellOf[i];
            _items[_cellStart[cell] + _cursor[cell]++] = i;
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
        var batches = _useA ? _batchA : _batchB;
        _useA = !_useA;
        foreach (var batch in batches)
            batch.Clear();

        VisiblePairsThisTick = 0;
        StateRecordsThisTick = 0;
        MaxNsegThisTick = 0;
        MaxReliableChunksThisTick = 0;
        var interestStart = Stopwatch.GetTimestamp();
        for (var i = 0; i < _sessions.Count; i++)
        {
            var row = _sessions[i];
            if (row.Phase != SessionPhase.Welcomed)
                continue;
            BuildInterest(i, row, tick);
            StateRecordsThisTick += row.StateCount;
        }

        var packStart = Stopwatch.GetTimestamp();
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
        return batches;
    }

    private void BuildInterest(int selfSlot, SessionRow session, uint tick)
    {
        // Pack held these because the non-reply cap was full. The visible set
        // already counts them as known, so the diff below will not re-queue them.
        _carryInfo.Clear();
        _carryInfo.AddRange(session.PendingInfoIds);
        _carryLeave.Clear();
        _carryLeave.AddRange(session.PendingLeaveIds);
        session.PendingInfoIds.Clear();
        session.PendingLeaveIds.Clear();
        session.StateCount = 0;

        if (_scratchGen > int.MaxValue - 2)
        {
            Array.Clear(_stamp);
            _scratchGen = 2;
        }

        var gen = _scratchGen += 2;
        foreach (var id in session.Visible)
        {
            EnsurePlayerIdCapacity(id);
            _stamp[id] = gen;
            _touched.Add(id);
        }

        _current.Clear();
        _dist2.Clear();
        var sx = _x[selfSlot];
        var sy = _y[selfSlot];
        var window = SpatialGrid.Window(sx, sy);
        for (var r = window.R0; r <= window.R1; r++)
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
                var id = _playerId[slot];
                var dx = _x[slot] - sx;
                var dy = _y[slot] - sy;
                var d2 = dx * dx + dy * dy;
                var wasVisible = _stamp[id] == gen;
                if (d2 > (wasVisible ? KeepR2 : EnterR2))
                    continue;
                _current.Add(id);
                _dist2.Add(d2);
            }
        }

        foreach (var id in _current)
        {
            if (_stamp[id] != gen)
                session.PendingInfoIds.Add(id);
            _stamp[id] = gen + 1;
            _touched.Add(id);
        }

        foreach (var id in session.Visible)
        {
            if (_stamp[id] == gen)
                session.PendingLeaveIds.Add(id);
        }

        // Re-queue ids PackSession could not send. An id back in range stays INFO;
        // a held LEAVE stays a LEAVE unless that player re-entered.
        for (var i = 0; i < _carryInfo.Count; i++)
        {
            var id = _carryInfo[i];
            if (id >= _slotOf.Length || _slotOf[id] < 0)
                continue;
            if (id >= _stamp.Length || _stamp[id] != gen + 1)
                continue;
            if (!ListContains(session.PendingInfoIds, id))
                session.PendingInfoIds.Add(id);
        }

        for (var i = 0; i < _carryLeave.Count; i++)
        {
            var id = _carryLeave[i];
            if (id < _stamp.Length && _stamp[id] == gen + 1)
                continue;
            if (!ListContains(session.PendingLeaveIds, id))
                session.PendingLeaveIds.Add(id);
        }

        var emitFar = (tick & 3) == (session.PlayerId & 3);
        EnsureStateCapacity(session, _current.Count);
        for (var n = 0; n < _current.Count; n++)
        {
            if (_dist2[n] > NearR2 && !emitFar)
                continue;
            var id = _current[n];
            var slot = _slotOf[id];
            var si = session.StateCount++;
            session.StateIds[si] = id;
            session.StateX[si] = _x[slot];
            session.StateY[si] = _y[slot];
            session.StateFlags[si] = _flags[slot];
        }

        VisiblePairsThisTick += _current.Count;

        foreach (var id in _touched)
            _stamp[id] = 0;
        _touched.Clear();

        (session.Visible, _current) = (_current, session.Visible);
    }

    private void PackSession(PortBatch batch, int slot, SessionRow row, uint tick)
    {
        _frameScratch.Clear();
        var x = _x[slot];
        var y = _y[slot];

        if (row.NeedsWelcome)
        {
            Wire.AppendWelcome(_frameScratch, row.PlayerId, tick, x, y, row.Name);
            row.NeedsWelcome = false;
        }

        // HOTSPOT on join shares the WELCOME reliable group (F-Hello: one datagram).
        // Later jumps coalesce onto a retained HOTSPOT-only outbound slot (0 alloc).
        // A brand-new HOTSPOT chunk is non-reply, so it waits once 16 of those are unacked.
        if (row.NeedsHotspot)
        {
            if (_frameScratch.Count == 0
                && row.PendingReply.Count == 0
                && row.PendingInfoIds.Count == 0
                && row.PendingLeaveIds.Count == 0
                && TryCoalesceHotspot(row, tick))
            {
                row.NeedsHotspot = false;
            }
            else if (CountNonReply(row) < MaxAgedResendsPerTick)
            {
                Wire.AppendHotspot(
                    _frameScratch,
                    tick,
                    (float)_hotspot.X,
                    (float)_hotspot.Y,
                    ProtocolConstants.HotspotRadius);
                row.NeedsHotspot = false;
            }
        }

        // REJECT/RESULT always enqueue. They do not consume a non-reply slot.
        if (row.PendingReply.Count > 0)
        {
            _frameScratch.AddRange(row.PendingReply);
            row.PendingReply.Clear();
        }

        _tickEndScratch.Clear();
        Wire.AppendTickEnd(
            _tickEndScratch,
            tick,
            _lastMoveSeq[slot],
            x,
            y,
            _flags[slot],
            _layer[slot]);

        EnqueueReliableScratch(row, tick);

        // INFO one id at a time, LEAVE as one frame, while non-reply chunks stay ≤ 16.
        // Ids that do not fit stay pending for the next tick.
        _frameScratch.Clear();
        var room = MaxAgedResendsPerTick - CountNonReply(row);
        if (room < 0)
            room = 0;
        var budget = new InterestBudget(room);
        var heldInfo = 0;
        for (var i = 0; i < row.PendingInfoIds.Count; i++)
        {
            var id = row.PendingInfoIds[i];
            if (id >= _slotOf.Length || _slotOf[id] < 0)
                continue;
            var targetSlot = _slotOf[id];
            if (!budget.TryAdmit(InfoFrameBytes(_sessions[targetSlot].Name)))
            {
                row.PendingInfoIds[heldInfo++] = id;
                continue;
            }

            Wire.AppendInfo(_frameScratch, id, _sessions[targetSlot].Name);
        }

        if (heldInfo < row.PendingInfoIds.Count)
            row.PendingInfoIds.RemoveRange(heldInfo, row.PendingInfoIds.Count - heldInfo);

        if (row.PendingLeaveIds.Count > 0
            && budget.TryAdmit(LeaveFrameBytes(row.PendingLeaveIds.Count)))
        {
            Wire.AppendLeave(_frameScratch, tick, CollectionsMarshal.AsSpan(row.PendingLeaveIds));
            row.PendingLeaveIds.Clear();
        }

        EnqueueReliableScratch(row, tick);
        NoteStaleLayerRejects(row, tick);

        // New messages always ride this snapshot. Aged non-reply resends walk from
        // the head, at most 16 per tick. A chunk that contains REJECT or RESULT is
        // resent on the same 5-tick cadence even when those 16 slots are full.
        _dueOutbound.Clear();
        var resendAfter = (uint)ProtocolConstants.ReliableResendTicks;
        var aged = 0;
        for (var i = 0; i < row.Outbound.Count; i++)
        {
            var queued = row.Outbound[i];
            var isNew = queued.FirstSentTick == tick;
            var isAged = !isNew && tick >= queued.FirstSentTick + resendAfter;
            if (!isNew && !isAged)
                continue;
            if (isAged)
            {
                if (!queued.Probe && aged >= MaxAgedResendsPerTick)
                {
                    _stepMetrics.AgedSkipped++;
                    _stepMetrics.RejectResendSkipped += queued.LayerRejectFrames;
                    continue;
                }

                if (!queued.Probe)
                    aged++;
                _stepMetrics.AgedSent++;
                _stepMetrics.RejectResent += queued.LayerRejectFrames;
                // FirstSentTick is the last send. Resend cadence depends on overwriting it.
                // CreatedTick and InitialSendTick stay at the original apply/send tick.
                row.Outbound[i] = queued with { FirstSentTick = tick };
            }
            else
            {
                _stepMetrics.RejectSent += queued.LayerRejectFrames;
            }

            _dueOutbound.Add(i);
        }

        EmitSnapshotDatagrams(batch, row, tick, row.SendNext);
    }

    /// <summary>
    /// Split <see cref="_frameScratch"/> into reliable chunks and append them.
    /// A chunk that contains <c>REJECT</c> or <c>RESULT</c> is a probe chunk.
    /// </summary>
    private void EnqueueReliableScratch(SessionRow row, uint tick)
    {
        if (_frameScratch.Count == 0)
            return;

        SplitReliableChunks(CollectionsMarshal.AsSpan(_frameScratch), _reliableChunks);
        var frames = CollectionsMarshal.AsSpan(_frameScratch);
        for (var i = 0; i < _reliableChunks.Count; i++)
        {
            var chunk = _reliableChunks[i];
            var rented = RentReliableBody(chunk.Length);
            frames.Slice(chunk.Offset, chunk.Length).CopyTo(rented);
            var body = rented.AsSpan(0, chunk.Length);
            var isHotspotOnly = IsHotspotOnlyFrame(body);
            ClassifyReliableBody(body, out var rejectFrames, out var probe);
            var ahead = row.Outbound.Count;
            if (rejectFrames > 0)
            {
                _stepMetrics.RejectPacked += rejectFrames;
                GameMetrics.RecordRejectChunk(ahead, UnackedReliableBytes(row));
            }

            row.Outbound.Add(new OutboundReliable(
                row.SendNext,
                rented,
                chunk.Length,
                tick,
                Pooled: true,
                CreatedTick: tick,
                InitialSendTick: tick,
                LayerRejectFrames: rejectFrames,
                Probe: probe,
                ChunksAhead: ahead));
            if (isHotspotOnly)
                row.HotspotOutboundIndex = row.Outbound.Count - 1;
            row.SendNext++;
        }

        _frameScratch.Clear();

        if (UnackedReliableBytes(row) > ProtocolConstants.MaxUnackedReliableBytes)
        {
            row.Closing = true;
            row.Phase = SessionPhase.Closing;
        }
    }

    private void NoteStaleLayerRejects(SessionRow row, uint tick)
    {
        for (var i = 0; i < row.Outbound.Count; i++)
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

    private static int CountNonReply(SessionRow row)
    {
        var n = 0;
        foreach (var queued in row.Outbound)
        {
            if (!queued.Probe)
                n++;
        }

        return n;
    }

    /// <summary>Bytes of one INFO frame. Matches <see cref="Wire.AppendInfo"/>.</summary>
    private static int InfoFrameBytes(string name)
    {
        // u16 length prefix + opcode + u32 id + u8 n + UTF-8 name.
        // Sanitized names are ASCII, so the char length is the byte length.
        return 2 + 1 + 4 + 1 + name.Length;
    }

    /// <summary>Bytes of one LEAVE frame. Matches <see cref="Wire.AppendLeave"/>.</summary>
    private static int LeaveFrameBytes(int idCount) => 2 + 1 + 4 + 2 + (idCount * 4);

    private static bool ListContains(List<uint> ids, uint id)
    {
        for (var i = 0; i < ids.Count; i++)
        {
            if (ids[i] == id)
                return true;
        }

        return false;
    }

    /// <summary>
    /// How many non-reply chunks an interest frame would add, given REL_MAX splits.
    /// One frame is never split, even when it is larger than REL_MAX.
    /// </summary>
    private struct InterestBudget
    {
        public InterestBudget(int room) => Room = room;

        public int Room { get; }
        public int Chunks { get; private set; }
        public int OpenBytes { get; private set; }

        public bool TryAdmit(int frameBytes)
        {
            var startsChunk = OpenBytes == 0
                              || OpenBytes + frameBytes > ProtocolConstants.ReliableGroupMaxBytes;
            if (!startsChunk)
            {
                OpenBytes += frameBytes;
                return true;
            }

            if (Chunks >= Room)
                return false;

            Chunks++;
            OpenBytes = frameBytes;
            return true;
        }
    }

    /// <summary>
    /// Rewrite an existing HOTSPOT-only outbound slot in place (fixed frame size).
    /// Returns false when no such slot exists yet (first jump after join blob).
    /// </summary>
    private bool TryCoalesceHotspot(SessionRow row, uint tick)
    {
        _hotspotScratch.Clear();
        Wire.AppendHotspot(
            _hotspotScratch,
            tick,
            (float)_hotspot.X,
            (float)_hotspot.Y,
            ProtocolConstants.HotspotRadius);
        var needed = _hotspotScratch.Count;

        var idx = row.HotspotOutboundIndex;
        if (idx < 0 || idx >= row.Outbound.Count)
            return false;

        var existing = row.Outbound[idx];
        if (!IsHotspotOnlyFrame(existing.Body.AsSpan(0, existing.Length)))
        {
            row.HotspotOutboundIndex = -1;
            return false;
        }

        if (existing.Body.Length < needed)
            return false;

        CollectionsMarshal.AsSpan(_hotspotScratch).CopyTo(existing.Body);
        row.Outbound[idx] = existing with { Length = needed, FirstSentTick = tick };
        return true;
    }

    private static bool IsHotspotOnlyFrame(ReadOnlySpan<byte> body)
    {
        if (body.Length < 3)
            return false;
        var len = body[0] | (body[1] << 8);
        return 2 + len == body.Length && body[2] == Opcodes.Hotspot;
    }

    /// <summary>
    /// Count LAYER REJECT frames and whether the chunk is a probe reply
    /// (<c>REJECT</c> or <c>RESULT</c>). No allocation.
    /// </summary>
    private static void ClassifyReliableBody(ReadOnlySpan<byte> body, out int layerRejects, out bool probe)
    {
        layerRejects = 0;
        probe = false;
        var cursor = 0;
        while (cursor + 2 <= body.Length)
        {
            var len = body[cursor] | (body[cursor + 1] << 8);
            var frame = cursor + 2;
            if (len < 1 || frame + len > body.Length)
                break;
            var op = body[frame];
            if (op == Opcodes.Reject || op == Opcodes.Result)
                probe = true;
            if (op == Opcodes.Reject
                && len >= 3
                && body[frame + 1] == Opcodes.Layer)
                layerRejects++;
            cursor = frame + len;
        }
    }

    private byte[] RentReliableBody(int length)
    {
        for (var i = _reliableFree.Count - 1; i >= 0; i--)
        {
            var b = _reliableFree[i];
            if (b.Length < length)
                continue;
            _reliableFree.RemoveAt(i);
            return b;
        }

        return new byte[length];
    }

    private void ReturnReliableBody(byte[] body) => _reliableFree.Add(body);

    private void EmitSnapshotDatagrams(
        PortBatch batch,
        SessionRow row,
        uint tick,
        uint relNext)
    {
        var stateCount = row.StateCount;

        // STATE plan assumes reliable datagrams are separate; TICK_END rides the last
        // reliable datagram when there is no STATE.
        Span<int> statePerSeg = stackalloc int[64];
        var stateSegs = stateCount > 0 ? PlanStateSegments(stateCount, statePerSeg) : 0;

        var reliableCount = _dueOutbound.Count;
        var nseg = reliableCount + stateSegs;
        if (nseg == 0)
            nseg = 1; // TICK_END only

        if (nseg > 255)
            _stepMetrics.NsegTruncated++;

        if (nseg > MaxNsegThisTick)
            MaxNsegThisTick = nseg;
        if (reliableCount > MaxReliableChunksThisTick)
            MaxReliableChunksThisTick = reliableCount;

        var seg = 0;
        var recordOffset = 0;
        var stateSegIndex = 0;

        // 1) Every due reliable message (new + resends).
        for (var i = 0; i < reliableCount; i++)
        {
            var queued = row.Outbound[_dueOutbound[i]];
            _unreliableScratch.Clear();
            if (seg == nseg - 1)
                AppendTickEndScratch();
            AddPackedDatagram(
                batch, row, tick, relNext, (byte)seg, (byte)nseg,
                queued.Seq, queued.Body.AsSpan(0, queued.Length),
                queued.LayerRejectFrames);
            seg++;
        }

        // 2) STATE segments (and TICK_END-only when there was no reliable).
        while (seg < nseg)
        {
            var take = stateSegIndex < stateSegs ? statePerSeg[stateSegIndex++] : 0;
            var isLast = seg == nseg - 1;
            _unreliableScratch.Clear();
            if (take > 0)
            {
                Wire.AppendState(
                    _unreliableScratch,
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
                AppendTickEndScratch();

            AddPackedDatagram(
                batch, row, tick, relNext, (byte)seg, (byte)nseg,
                reliableSeq: null, reliableBody: ReadOnlySpan<byte>.Empty,
                layerRejectFrames: 0);
            seg++;
        }
    }

    private void AppendTickEndScratch()
    {
        var dest = _unreliableScratch;
        var src = CollectionsMarshal.AsSpan(_tickEndScratch);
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
        int layerRejectFrames)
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
            CollectionsMarshal.AsSpan(_unreliableScratch));
        batch.Datagrams.Add(new OutboundDatagram(row.Endpoint, slot, length, pooled: false, pinned: pinned));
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
        Array.Resize(ref _stamp, cap);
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
        foreach (var o in row.Outbound)
        {
            if (o.LayerRejectFrames > 0)
                GameMetrics.NoteRejectDropped(o.LayerRejectFrames);
            if (o.Pooled)
                ReturnReliableBody(o.Body);
        }

        row.Outbound.Clear();
        row.HotspotOutboundIndex = -1;
    }

    private static long UnackedReliableBytes(SessionRow row)
    {
        long sum = 0;
        foreach (var o in row.Outbound)
            sum += o.Length;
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

    private static PortBatch[] CreateBatches()
    {
        var batches = new PortBatch[ProtocolConstants.PortCount];
        for (var i = 0; i < batches.Length; i++)
            batches[i] = new PortBatch(i);
        return batches;
    }

    private const int MaxOooBuffered = 256;
    private const int MaxAgedResendsPerTick = 16;
    /// <summary>Bot REPLY window: 2 seconds at 50 ms. A LAYER REJECT still queued then is logged once.</summary>
    private const uint LayerRejectReplyTicks = 40;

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
        public Dictionary<uint, ReliableInput> Ooo { get; } = new(8);
        public List<byte> ParkedLayers { get; } = new(2);
        public List<uint> ParkedUses { get; } = new(2);
        public List<byte> PendingReply { get; } = new(32);
        public List<uint> Visible = new(16);
        public List<uint> PendingInfoIds { get; } = new(8);
        public List<uint> PendingLeaveIds { get; } = new(8);
        public uint[] StateIds = Array.Empty<uint>();
        public float[] StateX = Array.Empty<float>();
        public float[] StateY = Array.Empty<float>();
        public byte[] StateFlags = Array.Empty<byte>();
        public int StateCount;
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
        bool Probe = false,
        int ChunksAhead = 0,
        bool SlowNoted = false);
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
