﻿﻿using System.Diagnostics;
using System.Net;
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

    private static readonly int TimeoutTicks =
        ProtocolConstants.SessionTimeoutMs / ProtocolConstants.TickIntervalMs;

    private readonly Channel<MoveInput>[] _moveLanes;
    private readonly Channel<ReliableInput>[] _reliableLanes;
    private readonly TerrainMap? _terrain;
    internal readonly HotspotPath _hotspot;
    private SplitMix64 _spawnRng;
    private SplitMix64 _useRng;
    private readonly Dictionary<uint, int> _bySession = new();
    internal readonly List<SessionRow> _sessions = new();
    private readonly SnapshotPacker _packer = new();
    internal PortBatchPool Pool => _packer.Pool;
    private uint _nextPlayerId = 1;
    private GameMetrics.TickCounts _stepMetrics;

    // Hot SoA — index matches _sessions[i]. Struct bag: no container null check.
    internal HotSoA _soa = HotSoA.Create(InitialCapacity);

    // Spatial grid bookkeeping (Plan §7.1). Column buffers live on _soa.
    private readonly int[] _cellCounts = new int[SpatialGrid.CellCount];
    private readonly int[] _cellStart = new int[SpatialGrid.CellCount];
    private readonly int[] _cursor = new int[SpatialGrid.CellCount];

    // Player-id indexed (grow with _nextPlayerId). Interest stamps live on each port scratch.
    internal int[] _slotOf = new int[InitialCapacity];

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
                _soa.X[slot],
                _soa.Y[slot],
                row.Name,
                _soa.Dx[slot],
                _soa.Dy[slot],
                _soa.LastMoveSeq[slot],
                _soa.Layer[slot],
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
        _soa.X[slot] = Math.Clamp(x, 0f, size);
        _soa.Y[slot] = Math.Clamp(y, 0f, size);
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
        if (_soa.HasParkedMove[slot] && move.Seq <= _soa.ParkedMoveSeq[slot])
            return;

        _soa.HasParkedMove[slot] = true;
        _soa.ParkedMoveSeq[slot] = move.Seq;
        _soa.ParkedDx[slot] = move.Dx;
        _soa.ParkedDy[slot] = move.Dy;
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
                _soa.EnsureCapacity(_sessions.Count + 1);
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
                _soa.Clear(slot);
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
                _packer.ReturnReliableBody(row, head.Body);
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
            _soa.Dx[i] = 0f;
            _soa.Dy[i] = 0f;
            _soa.LastMoveSeq[i] = 0;
            _soa.Layer[i] = 0;
            row.Unlocked = _terrain?.FreeMask ?? TerrainMap.OpenFreeMask;
            _soa.Flags[i] = 0;
            _soa.PlayerId[i] = row.PlayerId;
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
                    _soa.HasParkedMove[i] = false;
                continue;
            }

            if (!_soa.HasParkedMove[i])
                continue;

            var seq = _soa.ParkedMoveSeq[i];
            if (seq > _soa.LastMoveSeq[i])
            {
                var (ndx, ndy) = Movement.UnitDir(_soa.ParkedDx[i], _soa.ParkedDy[i]);
                _soa.Dx[i] = ndx;
                _soa.Dy[i] = ndy;
                _soa.LastMoveSeq[i] = seq;
            }

            _soa.HasParkedMove[i] = false;
        }

        // 4. One clamped step for every welcomed player.
        for (var i = 0; i < _sessions.Count; i++)
        {
            if (_sessions[i].Phase != SessionPhase.Welcomed)
                continue;

            var (nx, ny) = _terrain is null
                ? Movement.StepPos(_soa.X[i], _soa.Y[i], _soa.Dx[i], _soa.Dy[i])
                : Movement.StepTerrain(_soa.X[i], _soa.Y[i], _soa.Dx[i], _soa.Dy[i], _soa.Layer[i], _terrain);
            _soa.X[i] = nx;
            _soa.Y[i] = ny;
        }
    }

    private void ApplyParkedLayers(SessionRow row, int slot)
    {
        foreach (var layer in row.ParkedLayers)
        {
            if (layer == _soa.Layer[slot])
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

            _soa.Layer[slot] = layer;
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
                _soa.X[slot] = x;
                _soa.Y[slot] = y;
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
        return _terrain.Allows(_soa.X[slot], _soa.Y[slot], layer);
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
            _soa.CellOf[i] = SpatialGrid.CellOf(_soa.Y[i]) * SpatialGrid.GridSize
                         + SpatialGrid.CellOf(_soa.X[i]);
            _cellCounts[_soa.CellOf[i]]++;
            live++;
        }

        var acc = 0;
        for (var c = 0; c < SpatialGrid.CellCount; c++)
        {
            _cellStart[c] = acc;
            acc += _cellCounts[c];
            _cursor[c] = 0;
        }

        _soa.EnsureGridCapacity(live);

        for (var i = 0; i < _sessions.Count; i++)
        {
            if (_sessions[i].Phase != SessionPhase.Welcomed)
                continue;
            var cell = _soa.CellOf[i];
            var at = _cellStart[cell] + _cursor[cell]++;
            _soa.Items[at] = i;
            _soa.GridX[at] = _soa.X[i];
            _soa.GridY[at] = _soa.Y[i];
            _soa.GridId[at] = _soa.PlayerId[i];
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
            var batch = _packer.Pool.Acquire(port);
            batch.Tick = tick;
            _packer.Packed[port] = batch;
        }

        _packer.ApplyClaims(this);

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
            _packer.PortSlots[port].Clear();
        for (var i = 0; i < _sessions.Count; i++)
        {
            var row = _sessions[i];
            if (row.Phase == SessionPhase.Welcomed)
                _packer.PortSlots[row.PortIndex].Add(i);
        }

        _packer.PrepareScratchStamps(this);
        var interestStart = Stopwatch.GetTimestamp();
        Parallel.For(0, ProtocolConstants.PortCount, port =>
        {
            var scratch = _packer.Scratch[port];
            scratch.Pairs = 0;
            scratch.Records = 0;
            var slots = _packer.PortSlots[port];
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
            pairs += _packer.Scratch[port].Pairs;
            records += _packer.Scratch[port].Records;
        }

        VisiblePairsThisTick = pairs;
        StateRecordsThisTick = records;

        var packStart = Stopwatch.GetTimestamp();
        Parallel.For(0, ProtocolConstants.PortCount, port =>
        {
            var scratch = _packer.Scratch[port];
            scratch.Counts = default;
            scratch.MaxNseg = 0;
            scratch.MaxReliable = 0;
            var batch = _packer.Packed[port];
            var slots = _packer.PortSlots[port];
            for (var n = 0; n < slots.Count; n++)
            {
                var i = slots[n];
                _packer.PackSession(this, batch, i, _sessions[i], tick, scratch);
            }
        });

        for (var port = 0; port < ProtocolConstants.PortCount; port++)
        {
            var scratch = _packer.Scratch[port];
            SnapshotPacker.AddPackCounts(ref _stepMetrics, scratch.Counts);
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
            _packer.ReturnOutbound(row);
            var last = _sessions.Count - 1;
            if (i != last)
            {
                _soa.Swap(i, last);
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
        return _packer.Packed;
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
        var sx = _soa.X[selfSlot];
        var sy = _soa.Y[selfSlot];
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
                    var slot = _soa.Items[k];
                    if (slot == selfSlot)
                        continue;
                    var id = _soa.GridId[k];
                    var dx = _soa.GridX[k] - sx;
                    var dy = _soa.GridY[k] - sy;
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
        var sx = _soa.X[selfSlot];
        var sy = _soa.Y[selfSlot];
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
                    var slot = _soa.Items[k];
                    if (slot == selfSlot)
                        continue;
                    var dx = _soa.GridX[k] - sx;
                    var dy = _soa.GridY[k] - sy;
                    var d2 = dx * dx + dy * dy;
                    if (d2 > NearR2)
                        continue;
                    var id = _soa.GridId[k];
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
        var dx = _soa.X[slot] - sx;
        var dy = _soa.Y[slot] - sy;
        return dx * dx + dy * dy > KeepR2;
    }

    private void AppendState(SessionRow session, uint id)
    {
        var slot = _slotOf[id];
        EnsureStateCapacity(session, session.StateCount + 1);
        var si = session.StateCount++;
        session.StateIds[si] = id;
        session.StateX[si] = _soa.X[slot];
        session.StateY[si] = _soa.Y[slot];
        session.StateFlags[si] = _soa.Flags[slot];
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

    private const int MaxOooBuffered = 256;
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
