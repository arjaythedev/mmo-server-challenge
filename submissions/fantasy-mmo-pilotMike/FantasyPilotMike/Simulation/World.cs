using SpatialGrid = FantasyPilotMike.World.SpatialGrid;
using System.Diagnostics;
using System.Net;
using System.Threading.Channels;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Game;
using FantasyPilotMike.Hosting;
using FantasyPilotMike.Net;
using FantasyPilotMike.Terrain;
using FantasyPilotMike.Transport;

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

    private static readonly int TimeoutTicks =
        ProtocolConstants.SessionTimeoutMs / ProtocolConstants.TickIntervalMs;

    private readonly Channel<MoveInput>[] _moveLanes;
    private readonly Channel<ReliableInput>[] _reliableLanes;
    private readonly TerrainMap? _terrain;
    internal HotspotPath Hotspot { get; }
    internal BossSim Boss;
    /// <summary>Last <see cref="BossSim.StateVersion"/> broadcast to welcomed sessions (ADR-018).</summary>
    private uint _lastStoryVersion;
    private SplitMix64 _spawnRng;
    private SplitMix64 _useRng;
    internal SessionTable Sessions { get; } = new();
    internal SnapshotPacker Packer { get; } = new();
    private readonly ReliablePipe _reliable = new();
    internal SpatialIndex Spatial { get; } = new();
    private readonly InterestView _interest = new();
    internal PortBatchPool Pool => Packer.Pool;
    internal StepStats Stats { get; } = new();

    /// <summary>
    /// This tick's near walk must visit every held id. A teleport
    /// (<see cref="TrySetPosition"/>) invalidates the keep bands. A closing player
    /// does not: interest drops those ids out of the bands instead.
    /// </summary>
    internal bool ForceFullHeldWalk;

    /// <summary>Near walks that rebuilt bands by visiting every held id. Tests use this.</summary>
    internal int NearFullWalks;

    /// <summary>
    /// Player ids interest must drop from keep bands this tick. Zero means none.
    /// Closing players are stamped before interest. A player removed after interest
    /// (reliable backlog) is stamped on the next tick.
    /// </summary>
    /// <summary>
    /// Position per player id, written once per tick by <see cref="RebuildGrid"/>.
    /// The near-tick edge pass reads positions straight from the id it holds, one cache
    /// line per id, with no id -> slot -> SoA indirection.
    /// </summary>
    internal Pos[] PosById = new Pos[InitialCapacity];
    /// <summary>
    /// This tick's grid position per player id, written once per tick by
    /// <see cref="RebuildGrid"/> alongside <see cref="PosById"/>. Sentinel
    /// <see cref="NoGridPos"/> for ids that are not welcomed this tick.
    /// </summary>
    internal ushort[] GridPosById = new ushort[InitialCapacity];
    internal const ushort NoGridPos = ushort.MaxValue;

    internal int DropGeneration;

    internal int[] DropStamp = new int[InitialCapacity];
    private readonly List<uint> _pendingDropIds = new(4);
    private readonly List<uint> _removedIds = new(4);
    /// <summary>Tick being stepped.</summary>
    private uint _tick;
    /// <summary>Players welcomed in the last four ticks, used to keep the steady near tick per observer.</summary>
    private readonly List<RecentJoin> _recentJoins = new(16);

    private readonly record struct RecentJoin(uint Tick, uint PlayerId);

    // History AOI (docs/history-aoi-plan.md). Null means the stripe path. Enabled by AOI_MODE=history
    // or UseHistoryAoi() before the first Step.
    private HistoryAoi? _history = string.Equals(
        Environment.GetEnvironmentVariable("AOI_MODE"), "history", StringComparison.OrdinalIgnoreCase)
        ? new HistoryAoi()
        : null;
    private readonly List<uint> _closers = new(8);
    private readonly List<(uint Id, float X, float Y)> _teleports = new(4);
    private readonly List<uint>[] _nearTold = CreateNearTold();
    private readonly byte[] _recentCell = new byte[SpatialGrid.CellCount];
    private readonly List<int> _recentCellList = new(16);
    private readonly List<uint> _scratchIds = new(32);

    private static List<uint>[] CreateNearTold()
    {
        var lists = new List<uint>[HistoryAoi.RingDepth];
        for (var i = 0; i < lists.Length; i++)
            lists[i] = new List<uint>(16);
        return lists;
    }

    internal bool HistoryAoiEnabled => _history is not null;

    /// <summary>Switch to the history AOI. Call before the first <see cref="Step"/>.</summary>
    internal void UseHistoryAoi() => _history ??= new HistoryAoi();
    /// <summary>Tick before the last teleport. None in the last four ticks lets a near tick skip stamps.</summary>
    private uint _lastJumpTick;
    /// <summary>Next session to offer join slack. A full pass wraps to zero.</summary>
    private int _headroomCursor;

    /// <summary>Next port to top up with full-chunk reliable bodies.</summary>
    private int _reservePortCursor;

    /// <summary>Next port whose batches still need to catch the slot high water.</summary>
    private int _slotEqualizeCursor;

    /// <summary>
    /// Stop reserving once this tick's interest wall is already the slow kind.
    /// Settled interest p99 on the 11 500 band is about 22 ms. The join burst is about 40 ms.
    /// </summary>
    private const double JoinSlackMaxInterestMs = 28;

    /// <summary>
    /// Pre-join growth of visible and reliable buffers. Off by default: reserving 20 full reliable
    /// chunks per welcomed session grew the GC heap to 1.8-2 GB and caused gen2 pauses during ramp
    /// joins. JOIN_RESERVE=1 restores it; tests enable it directly when covering that path.
    /// </summary>
    internal static bool JoinReserveEnabled =
        Environment.GetEnvironmentVariable("JOIN_RESERVE") == "1";

    /// <summary>RELIABLE_RESERVE_PER_SESSION overrides the 20 full-chunk bodies kept per welcomed session.</summary>
    private static readonly int ReserveChunksPerSession =
        int.TryParse(Environment.GetEnvironmentVariable("RELIABLE_RESERVE_PER_SESSION"), out var reserve)
            ? Math.Max(0, reserve)
            : SessionRow.ReliableReserveChunksPerSession;

    // Hot SoA — index matches session slots. Struct bag: no container null check.
    internal HotSoA Soa = HotSoA.Create(InitialCapacity);

    // Compat accessors for collaborators that still use the old field names.
    internal Dictionary<uint, int> BySession => Sessions.BySession;
    internal int[] SlotOf => Sessions.SlotOf;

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
        Hotspot = new HotspotPath(hotspotSeed, terrain);
        _spawnRng = new SplitMix64(hotspotSeed ^ SpawnSeedXor);
        _useRng = new SplitMix64(hotspotSeed ^ UseSeedXor);
    }

    public int SessionCount => Sessions.Count;

    /// <summary>Observations from the last <see cref="Step"/>.</summary>
    public StepStats LastStep => Stats;

    public int WelcomedCount
    {
        get
        {
            var n = 0;
            for (int i = 0; i < Sessions.Count; i++)
            {
                var s = Sessions[i];
                if (s.Phase == SessionPhase.Welcomed)
                    n++;
            }

            return n;
        }
    }

    public bool TryGetSession(uint sessionId, out SessionSnapshot snapshot)
    {
        if (BySession.TryGetValue(sessionId, out var slot))
        {
            var row = Sessions[slot];
            snapshot = new SessionSnapshot(
                row.SessionId,
                row.PlayerId,
                row.Phase,
                Soa.X[slot],
                Soa.Y[slot],
                row.Name,
                Soa.Dx[slot],
                Soa.Dy[slot],
                Soa.LastMoveSeq[slot],
                Soa.Layer[slot],
                row.Balance);
            return true;
        }

        snapshot = default;
        return false;
    }

    internal bool IsDropped(uint id) =>
        DropGeneration != 0
        && id < (uint)DropStamp.Length
        && DropStamp[id] == DropGeneration;

    /// <summary>
    /// Stamp player ids the banded near walk must remove without a distance test.
    /// </summary>
    private void PrepareDrops()
    {
        _closers.Clear();
        var any = Sessions.LeavingPlayer || _pendingDropIds.Count > 0;
        if (!any)
        {
            DropGeneration = 0;
            return;
        }

        var gen = DropGeneration + 1;
        if (gen == int.MaxValue)
        {
            Array.Clear(DropStamp);
            gen = 1;
        }

        if (Sessions.LeavingPlayer)
        {
            for (int i = 0; i < Sessions.Count; i++)
            {
                var row = Sessions[i];
                if (row.Phase != SessionPhase.Closing || row.PlayerId == 0)
                    continue;
                StampDrop(row.PlayerId, gen);
                _closers.Add(row.PlayerId);
            }
        }

        for (int i = 0; i < _pendingDropIds.Count; i++)
        {
            var id = _pendingDropIds[i];
            StampDrop(id, gen);
            _closers.Add(id);
        }
        _pendingDropIds.Clear();
        DropGeneration = gen;
    }

    private void StampDrop(uint id, int gen)
    {
        var needed = (int)id + 1;
        if (needed > DropStamp.Length)
        {
            var cap = DropStamp.Length;
            while (cap < needed)
                cap *= 2;
            Array.Resize(ref DropStamp, cap);
        }

        DropStamp[id] = gen;
    }

    /// <summary>Test seam: place a welcomed session at an absolute position.</summary>
    internal bool TrySetPosition(uint sessionId, float x, float y)
    {
        if (!BySession.TryGetValue(sessionId, out var slot))
            return false;
        if (Sessions[slot].Phase != SessionPhase.Welcomed)
            return false;
        var size = (float)ProtocolConstants.WorldSize;
        if (_history is not null)
        {
            var jumper = Sessions[slot].PlayerId;
            var known = false;
            foreach (var t in _teleports)
                known |= t.Id == jumper;
            if (!known)
                _teleports.Add((jumper, Soa.X[slot], Soa.Y[slot]));
            _recentJoins.Add(new RecentJoin(_tick, jumper));
        }

        Soa.X[slot] = Math.Clamp(x, 0f, size);
        Soa.Y[slot] = Math.Clamp(y, 0f, size);
        ForceFullHeldWalk = true;
        _lastJumpTick = _tick;
        return true;
    }

    /// <summary>Test seam: current visible player ids for a welcomed session (after last Step).</summary>
    internal bool TryGetVisible(uint sessionId, out IReadOnlyList<ushort> visible)
    {
        if (BySession.TryGetValue(sessionId, out var slot)
            && Sessions[slot].Phase == SessionPhase.Welcomed)
        {
            visible = Sessions[slot].Visible;
            return true;
        }

        visible = Array.Empty<ushort>();
        return false;
    }

    /// <summary>Test seam: refresh activity so long fixture setup does not hit the 5s timeout.</summary>
    internal void TouchAll(uint tick)
    {
        for (var i = 0; i < Sessions.Count; i++)
        {
            var row = Sessions[i];
            if (row.Phase != SessionPhase.Closing)
                row.LastActivityTick = tick;
        }
    }

    /// <summary>Bench seam: drop a session's visible set so the next Step re-emits INFO.</summary>
    internal bool TryClearVisible(uint sessionId)
    {
        if (!BySession.TryGetValue(sessionId, out var slot))
            return false;
        if (Sessions[slot].Phase != SessionPhase.Welcomed)
            return false;
        var row = Sessions[slot];
        row.Visible.Clear();
        row.HeldStampCount = -1;
        row.HeldCoreCount = -1;
        return true;
    }

    public PortBatch[] Step(uint tick)
    {
        Stats.Reset();
        _tick = tick;
        var drainStart = Stopwatch.GetTimestamp();
        try
        {
            DrainIngress(tick);
            Sessions.CloseExpired(tick, TimeoutTicks);
            PrepareDrops();
            ApplyInputsThenMove(tick);
            var gridStart = Stopwatch.GetTimestamp();
            RebuildGrid();
            AdvanceHotspot(tick);
            Boss.Sync(tick);
            if (Boss.StateVersion != _lastStoryVersion)
            {
                _lastStoryVersion = Boss.StateVersion;
                BroadcastStory();
            }
            var gridEnd = Stopwatch.GetTimestamp();
            return SnapshotAndPack(tick, gridStart - drainStart, gridEnd - gridStart);
        }
        finally
        {
            Stats.TickCounts.MaxNseg = Stats.MaxNseg;
            GameMetrics.FlushTick(Stats.TickCounts);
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
                _reliable.ApplyReliableSignal(this, port, tick, input);
        }
    }

    private void ParkMove(in MoveInput move)
    {
        if (!BySession.TryGetValue(move.SessionId, out var slot))
            return;

        var row = Sessions[slot];
        if (row.Phase == SessionPhase.Closing)
            return;

        // Same-tick coalesce: greatest payload sequence wins.
        if (Soa.HasParkedMove[slot] && move.Seq <= Soa.ParkedMoveSeq[slot])
            return;

        Soa.HasParkedMove[slot] = true;
        Soa.ParkedMoveSeq[slot] = move.Seq;
        Soa.ParkedDx[slot] = move.Dx;
        Soa.ParkedDy[slot] = move.Dy;
    }

    private void ApplyInputsThenMove(uint tick)
    {
        // 1. Game HELLO → welcome + uniform spawn.
        for (var i = 0; i < Sessions.Count; i++)
        {
            var row = Sessions[i];
            if (row.Phase is SessionPhase.Closing)
                continue;
            if (!row.ParkedHello)
                continue;

            row.ParkedHello = false;
            if (row.Phase != SessionPhase.Connected)
                continue;

            // Visible lists store ushort. Past that, welcoming would truncate the id
            // and stamp the wrong slot. The session closes with no player id.
            if (Sessions.NextPlayerId > SessionRow.MaxPlayerId)
            {
                row.Closing = true;
                row.Phase = SessionPhase.Closing;
                continue;
            }

            Sessions.EnsurePlayerIdCapacity(Sessions.NextPlayerId);
            var posNeeded = Sessions.SlotOf.Length;
            if (PosById.Length < posNeeded)
                Array.Resize(ref PosById, posNeeded);
            if (GridPosById.Length < posNeeded)
            {
                var oldLen = GridPosById.Length;
                var cap = oldLen;
                while (cap < posNeeded)
                    cap *= 2;
                Array.Resize(ref GridPosById, cap);
                Array.Fill(GridPosById, NoGridPos, oldLen, cap - oldLen);
            }
            row.PlayerId = Sessions.NextPlayerId++;
            row.Name = PlayerNames.Sanitize(row.ParkedHelloName, row.PlayerId);
            DrawUniformSpawn(i);
            Soa.Dx[i] = 0f;
            Soa.Dy[i] = 0f;
            Soa.LastMoveSeq[i] = 0;
            Soa.Layer[i] = 0;
            row.Unlocked = _terrain?.FreeMask ?? TerrainMap.OpenFreeMask;
            Soa.Flags[i] = 0;
            Soa.PlayerId[i] = row.PlayerId;
            SlotOf[row.PlayerId] = i;
            row.Phase = SessionPhase.Welcomed;
            row.NeedsWelcome = true;
            row.NeedsHotspot = true;
            row.NeedsStory = true;
            row.WelcomeTick = tick;
            _recentJoins.Add(new RecentJoin(tick, row.PlayerId));
        }

        // 2. LAYER, then USE, then CAST (ADR-010 / Plan §7 / ADR-012 player attack).
        for (var i = 0; i < Sessions.Count; i++)
        {
            var row = Sessions[i];
            if (row.Phase == SessionPhase.Closing)
            {
                Stats.TickCounts.LayerDroppedClosing += row.ParkedLayers.Count;
                row.ParkedLayers.Clear();
                row.ParkedUses.Clear();
                row.ParkedCasts.Clear();
                row.ParkedTeleport = false;
                continue;
            }

            if (row.Phase != SessionPhase.Welcomed)
            {
                // Defer until welcome; keep parked inputs.
                continue;
            }

            ApplyParkedLayers(row, i);
            ApplyParkedUses(row, tick);
            ApplyParkedCasts(row, i, tick);
            ApplyParkedTeleport(row, i);
        }

        // 3+4. Apply parked MOVE directions, then one clamped step for every welcomed player.
        // Slots are independent, so large populations split into chunks (PAR_MOVE=0 keeps it serial).
        var count = Sessions.Count;
        if (ParallelMove && count >= ParallelMoveMin)
        {
            const int chunk = 1024;
            var chunks = (count + chunk - 1) / chunk;
            Parallel.For(0, chunks, PoolOptions, c =>
            {
                var lo = c * chunk;
                MoveRange(lo, Math.Min(count, lo + chunk));
            });
        }
        else
        {
            MoveRange(0, count);
        }
    }

    private static readonly bool ParallelMove =
        Environment.GetEnvironmentVariable("PAR_MOVE") != "0";
    private const int ParallelMoveMin = 4096;

    private void MoveRange(int lo, int hi)
    {
        for (var i = lo; i < hi; i++)
        {
            var row = Sessions[i];
            if (row.Phase != SessionPhase.Welcomed)
            {
                // Keep parked MOVE for Connected until welcome; drop only when closing.
                if (row.Phase == SessionPhase.Closing)
                    Soa.HasParkedMove[i] = false;
                continue;
            }

            if (Soa.HasParkedMove[i])
            {
                var seq = Soa.ParkedMoveSeq[i];
                if (seq > Soa.LastMoveSeq[i])
                {
                    var (ndx, ndy) = Movement.UnitDir(Soa.ParkedDx[i], Soa.ParkedDy[i]);
                    Soa.Dx[i] = ndx;
                    Soa.Dy[i] = ndy;
                    Soa.LastMoveSeq[i] = seq;
                }

                Soa.HasParkedMove[i] = false;
            }

            var (nx, ny) = _terrain is null
                ? Movement.StepPos(Soa.X[i], Soa.Y[i], Soa.Dx[i], Soa.Dy[i])
                : Movement.StepTerrain(Soa.X[i], Soa.Y[i], Soa.Dx[i], Soa.Dy[i], Soa.Layer[i], _terrain);
            Soa.X[i] = nx;
            Soa.Y[i] = ny;
        }
    }

    private void ApplyParkedLayers(SessionRow row, int slot)
    {
        for (int i = 0; i < row.ParkedLayers.Count; i++)
        {
            var layer = row.ParkedLayers[i];
            if (layer == Soa.Layer[slot])
            {
                Stats.TickCounts.LayerApplied++;
                continue;
            }

            // Map first: layer >= 4, or a cell that does not allow it, is reason 16.
            // Allowed but locked is 17. Both is 16.
            if (layer >= TerrainMap.LayerCount || !CellAllows(slot, layer))
            {
                Wire.AppendReject(row.PendingReply, Opcodes.Layer, ProtocolConstants.RejectLayerNotAllowed);
                Stats.TickCounts.RejectQueued++;
                continue;
            }

            if ((row.Unlocked & (1 << layer)) == 0)
            {
                Wire.AppendReject(row.PendingReply, Opcodes.Layer, ProtocolConstants.RejectLayerLocked);
                Stats.TickCounts.RejectQueued++;
                continue;
            }

            Soa.Layer[slot] = layer;
            Stats.TickCounts.LayerApplied++;
        }

        row.ParkedLayers.Clear();
    }

    private void ApplyParkedUses(SessionRow row, uint tick)
    {
        for (var i = 0; i < row.ParkedUses.Count; i++)
        {
            var payloadSeq = row.ParkedUses[i];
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

    private void ApplyParkedCasts(SessionRow row, int slot, uint tick)
    {
        // ADR-015/ADR-018: range and hit target use the current boss period anchor.
        // Boss.Sync runs later in Step, so Boss.PeriodIndex is the identity applied last tick.
        var anchor = BossAnchors.ForPeriod(Boss.PeriodIndex);
        foreach (var aim in row.ParkedCasts)
        {
            if (row.NextCastTick != 0 && tick < row.NextCastTick)
            {
                Wire.AppendPersonal(row.PendingReply, PersonalOutcome.Cooldown, Boss.HpBand);
                continue;
            }

            row.NextCastTick = tick + (uint)ProtocolConstants.CastCooldownTicks;
            var x = Soa.X[slot];
            var y = Soa.Y[slot];
            if (!CastGeometry.InRange(x, y, anchor.X, anchor.Y))
            {
                Wire.AppendPersonal(row.PendingReply, PersonalOutcome.OutOfRange, Boss.HpBand);
                continue;
            }

            // While the defeated boss holds (HP 0) casts do not damage or credit pieces.
            if (Boss.Defeated || Boss.Hp == 0)
            {
                Wire.AppendPersonal(row.PendingReply, PersonalOutcome.Miss, Boss.HpBand);
                continue;
            }

            var hit = CastGeometry.Hits(
                CastGeometry.PlayerBolt,
                x,
                y,
                anchor.X,
                anchor.Y,
                aim);
            if (!hit)
            {
                Wire.AppendPersonal(row.PendingReply, PersonalOutcome.Miss, Boss.HpBand);
                continue;
            }

            Boss.ApplyHit(BossRoster.PlayerHitDamage);
            Wire.AppendPersonal(row.PendingReply, PersonalOutcome.Hit, Boss.HpBand);
        }

        row.ParkedCasts.Clear();
    }

    /// <summary>Demo town square. Matches the market / period 3–4 boss anchor.</summary>
    public const float TownX = 4600f;
    public const float TownY = 5400f;

    private void ApplyParkedTeleport(SessionRow row, int slot)
    {
        if (!row.ParkedTeleport)
            return;
        row.ParkedTeleport = false;
        Soa.X[slot] = TownX;
        Soa.Y[slot] = TownY;
        Soa.Dx[slot] = 0f;
        Soa.Dy[slot] = 0f;
    }

    private void DrawUniformSpawn(int slot)
    {
        var size = (float)ProtocolConstants.WorldSize;
        var useLegalSpawn = _terrain is not null && _terrain.HasLegalSpawn;
        for (var attempt = 0; attempt < 100_000; attempt++)
        {
            var u = _spawnRng.NextF64();
            var v = _spawnRng.NextF64();
            var x = Math.Clamp((float)(u * size), 0f, size);
            var y = Math.Clamp((float)(v * size), 0f, size);
            if (_terrain is null
                || (useLegalSpawn ? _terrain.AllowsSpawn(x, y) : _terrain.Allows(x, y, 0)))
            {
                Soa.X[slot] = x;
                Soa.Y[slot] = y;
                return;
            }
        }

        throw new InvalidOperationException(
            useLegalSpawn
                ? "No legal-spawn cell accepted a spawn draw."
                : "No layer-0 cell accepted a spawn draw.");
    }

    private bool CellAllows(int slot, byte layer)
    {
        if (layer >= TerrainMap.LayerCount)
            return false;
        if (_terrain is null)
            return layer == 0;
        return _terrain.Allows(Soa.X[slot], Soa.Y[slot], layer);
    }

    /// <summary>Plan §7.1. Internal for benchmarks.</summary>
    internal void RebuildGrid()
    {
        Spatial.RebuildGrid(this);
    }

    /// <summary>ADR-018: every welcomed session gets a reliable STORY frame on any story change.</summary>
    private void BroadcastStory()
    {
        for (var i = 0; i < Sessions.Count; i++)
        {
            var row = Sessions[i];
            if (row.Phase == SessionPhase.Welcomed)
                row.NeedsStory = true;
        }
    }

    private void AdvanceHotspot(uint tick)
    {
        var period = tick / (uint)ProtocolConstants.HotspotPeriodTicks;
        var before = Hotspot.Period;
        Hotspot.Seek(period);
        if (Hotspot.Period == before)
            return;

        for (var i = 0; i < Sessions.Count; i++)
        {
            var row = Sessions[i];
            if (row.Phase == SessionPhase.Welcomed)
                row.NeedsHotspot = true;
        }
    }


    /// <summary>
    /// Off-survey ticks check unknown near ids when the viewer has no usable last survey or a
    /// player joined/jumped inside its 3x3 cells in the last 8 ticks.
    /// </summary>
    private bool NearNeedsExact(HistoryAoi history, uint id, int viewerGrid)
    {
        if (history.NearNeedsExact(id))
            return true;
        if (_recentCellList.Count == 0)
            return false;
        var cx = SpatialGrid.CellOf(Soa.GridX[viewerGrid]);
        var cy = SpatialGrid.CellOf(Soa.GridY[viewerGrid]);
        var c0 = Math.Max(cx - 1, 0);
        var c1 = Math.Min(cx + 1, SpatialGrid.GridSize - 1);
        var r0 = Math.Max(cy - 1, 0);
        var r1 = Math.Min(cy + 1, SpatialGrid.GridSize - 1);
        for (var r = r0; r <= r1; r++)
        for (var c = c0; c <= c1; c++)
            if (_recentCell[r * SpatialGrid.GridSize + c] != 0)
                return true;
        return false;
    }

    private static void CancelInfoLeave(SessionRow row)
    {
        // An id the client already knew that left and re-entered in the same tick needs neither frame.
        for (var i = row.PendingLeaveIds.Count - 1; i >= 0; i--)
        {
            var id = row.PendingLeaveIds[i];
            var at = row.PendingInfoIds.IndexOf(id);
            if (at < 0)
                continue;
            row.PendingInfoIds.RemoveAt(at);
            row.PendingLeaveIds.RemoveAt(i);
        }
    }

    /// <summary>
    /// History AOI serial pre-pass: this tick's grid, jumpers (test seam), closers, and the cells
    /// that hold recent joins. Everything per-viewer happens later in the parallel pass.
    /// </summary>
    private void PrepareHistory(HistoryAoi history, uint tick)
    {
        history.BeginTick(
            tick, Spatial.CellStart, Spatial.CellCounts, Soa.GridX, Soa.GridY, Soa.GridId, Spatial.Records, Spatial.Live);
        _nearTold[(int)(tick % HistoryAoi.RingDepth)].Clear();

        // Jumpers first: their observers' windows and their own known set come from the histories before any wipe.
        foreach (var (id, oldX, oldY) in _teleports)
        {
            if (!TryWelcomedRow(id, out var row))
                continue;
            _scratchIds.Clear();
            history.ObserversKnowing(id, oldX, oldY, _scratchIds);
            AddToldObservers(id, _scratchIds);
            foreach (var viewer in _scratchIds)
            {
                if (viewer == id || IsJumper(viewer) || !TryWelcomedRow(viewer, out var observer))
                    continue;
                QueueLeave(observer, id);
            }

            _scratchIds.Clear();
            history.KnownSet(id, _scratchIds);
            foreach (var nj in row.NearJoined)
                _scratchIds.Add(nj);
            foreach (var closer in _closers)
                if (history.Knows(id, closer))
                    _scratchIds.Add(closer);
            foreach (var (other, _, _) in _teleports)
                if (other != id && history.Knows(id, other))
                    _scratchIds.Add(other);
            foreach (var known in _scratchIds)
                QueueLeave(row, known);
            row.NearJoined.Clear();
        }

        foreach (var (id, _, _) in _teleports)
            history.Invalidate(id, keepCurrent: true);
        _teleports.Clear();

        foreach (var closer in _closers)
        {
            ref var last = ref (closer < (uint)PosById.Length ? ref PosById[closer] : ref PosById[0]);
            _scratchIds.Clear();
            history.ObserversKnowing(closer, last.X, last.Y, _scratchIds);
            AddToldObservers(closer, _scratchIds);
            foreach (var viewer in _scratchIds)
            {
                if (viewer == closer || !TryWelcomedRow(viewer, out var observer))
                    continue;
                QueueLeave(observer, closer);
                observer.NearJoined.Remove((ushort)closer);
            }

            history.Invalidate(closer);
        }

        foreach (var cell in _recentCellList)
            _recentCell[cell] = 0;
        _recentCellList.Clear();
        foreach (var join in _recentJoins)
        {
            if (join.PlayerId >= (uint)PosById.Length || GridPosById.Length <= join.PlayerId
                || GridPosById[join.PlayerId] == NoGridPos)
                continue;
            var p = PosById[join.PlayerId];
            var cell = SpatialGrid.CellOf(p.Y) * SpatialGrid.GridSize + SpatialGrid.CellOf(p.X);
            if (_recentCell[cell] == 0)
            {
                _recentCell[cell] = 1;
                _recentCellList.Add(cell);
            }
        }
    }

    private bool IsJumper(uint id)
    {
        foreach (var t in _teleports)
            if (t.Id == id)
                return true;
        return false;
    }

    private bool TryWelcomedRow(uint id, out SessionRow row)
    {
        row = null!;
        if (id >= (uint)SlotOf.Length)
            return false;
        var slot = SlotOf[id];
        if (slot < 0 || slot >= Sessions.Count)
            return false;
        row = Sessions[slot];
        return row.Phase == SessionPhase.Welcomed && row.PlayerId == id;
    }

    private static void QueueLeave(SessionRow observer, uint subject)
    {
        var id = (ushort)subject;
        observer.NearJoined.Remove(id);
        if (!observer.PendingLeaveIds.Contains(id))
            observer.PendingLeaveIds.Add(id);
    }

    /// <summary>Viewers told about <paramref name="subject"/> off-survey in the last 8 ticks and still holding it.</summary>
    private void AddToldObservers(uint subject, List<uint> into)
    {
        foreach (var list in _nearTold)
        {
            for (var i = 0; i + 1 < list.Count; i += 2)
            {
                if (list[i] != subject)
                    continue;
                var viewer = list[i + 1];
                if (TryWelcomedRow(viewer, out var row) && row.NearJoined.Contains((ushort)subject))
                    into.Add(viewer);
            }
        }
    }

    private void PruneRecentJoins(uint tick)
    {
        var joins = _recentJoins;
        if (joins.Count == 0)
            return;
        var write = 0;
        for (var i = 0; i < joins.Count; i++)
        {
            var join = joins[i];
            if ((uint)(tick - join.Tick) < (_history is null ? 4u : (uint)HistoryAoi.RingDepth))
                joins[write++] = join;
        }

        if (write < joins.Count)
            joins.RemoveRange(write, joins.Count - write);
    }

    /// <summary>
    /// True when a player welcomed within the last four ticks is inside the observer's
    /// near disc, so that observer must take the banded near tick. Joins elsewhere do not
    /// affect the observer; a join wave falls back to banded for everyone like before.
    /// </summary>
    internal bool HasRecentJoinNear(float sx, float sy)
    {
        var joins = _recentJoins;
        var count = joins.Count;
        if (count == 0)
            return false;
        if (count > 16)
            return true;
        var pos = PosById;
        for (var i = 0; i < count; i++)
        {
            var id = joins[i].PlayerId;
            if (id >= (uint)pos.Length)
                return true;
            ref var p = ref pos[id];
            var dx = p.X - sx;
            var dy = p.Y - sy;
            if (dx * dx + dy * dy <= InterestView.NearR2)
                return true;
        }

        return false;
    }

    /// <summary>
    /// <c>POOL_DOP=N</c> caps how many pool threads the interest and pack passes use at once
    /// (default: <see cref="Environment.ProcessorCount"/>). The tick thread joins in, and egress and ingress
    /// threads need CPU too, so on an SMT box fewer than the reported CPUs can wait less.
    /// </summary>
    private static readonly ParallelOptions PoolOptions = new()
    {
        MaxDegreeOfParallelism =
            int.TryParse(Environment.GetEnvironmentVariable("POOL_DOP"), out var dop) && dop > 0
                ? dop
                : Math.Max(1, Environment.ProcessorCount),
    };

    /// <summary>
    /// <c>EARLY_PUBLISH=1</c>: each pack task publishes its port's batch and calls <see cref="PortReady"/>
    /// the moment the port is packed, so egress starts while other ports are still packing. Off by default;
    /// tests and fixtures publish by hand after <c>Step</c>.
    /// </summary>
    internal static bool EarlyPublish { get; set; } = Environment.GetEnvironmentVariable("EARLY_PUBLISH") == "1";

    /// <summary>Called from the pack worker after an early publish. Arms and signals that port's egress.</summary>
    internal Action<int>? PortReady { get; set; }

    /// <summary>
    /// Per-observer histogram probes (bucket scans, per-session stopwatch, probe clears) feed only
    /// the 1-second telemetry line. Tests and benchmarks keep them on; Production runs with
    /// <c>LogTickTelemetry=false</c> turn them off.
    /// </summary>
    internal bool CollectObserverProbes { get; set; } = true;

    /// <summary>
    /// Materialize one <see cref="OutboundDatagram"/> view per train segment for tests, fixtures and
    /// legacy readers. Production sends from <see cref="OutboundTrain"/> and only needs the counts.
    /// </summary>
    internal bool MaterializeDatagrams { get; set; } = true;

    /// <summary>Per-port datagram and byte counts for this tick; set before any early publish.</summary>
    internal readonly int[] PortDatagrams = new int[ProtocolConstants.PortCount];

    internal readonly long[] PortBytes = new long[ProtocolConstants.PortCount];

    private PortBatch[] SnapshotAndPack(uint tick, long drainTicks, long gridTicks)
    {
        for (var port = 0; port < ProtocolConstants.PortCount; port++)
        {
            var batch = Packer.Pool.Acquire(port);
            batch.Tick = tick;
            Packer.Packed[port] = batch;
        }

        Packer.ApplyClaims(this);

        for (var port = 0; port < ProtocolConstants.PortCount; port++)
            Packer.PortSlots[port].Clear();
        for (var i = 0; i < Sessions.Count; i++)
        {
            var row = Sessions[i];
            if (row.Phase == SessionPhase.Welcomed)
                Packer.PortSlots[row.PortIndex].Add(i);
        }

        var slots = Packer.InterestSlots;
        slots.Clear();
        for (var port = 0; port < ProtocolConstants.PortCount; port++)
            slots.AddRange(Packer.PortSlots[port]);

        Packer.PrepareScratchStamps(this);
        var interestStart = Stopwatch.GetTimestamp();
        var hotR2 = ProtocolConstants.HotspotRadius * ProtocolConstants.HotspotRadius;
        var hotX = (float)Hotspot.X;
        var hotY = (float)Hotspot.Y;
        // With no teleport in the last four ticks and no drops, every non-joined player
        // a near scan can find within 50 was inside 150 at the viewer's last stripe and
        // is already in the visible set. A join only taints observers whose near disc
        // currently contains that player, so reconnects do not force banded near ticks.
        var nearSteady = DropGeneration == 0
            && (uint)(tick - _lastJumpTick) >= 4;
        PruneRecentJoins(tick);
        var history = _history;
        if (history is not null)
            PrepareHistory(history, tick);
        // ADR-015: engagement telemetry splits on the fixed boss anchor, not the hotspot.
        var bossAnchor = BossAnchors.ForPeriod(Boss.PeriodIndex);
        var bossX = bossAnchor.X;
        var bossY = bossAnchor.Y;
        var workers = Packer.InterestWorkers;
        var probes = CollectObserverProbes;
        var cursor = 0;
        Parallel.For(0, workers.Length, PoolOptions, worker =>
        {
            var scratch = workers[worker];
            scratch.Pairs = 0;
            scratch.Records = 0;
            if (probes)
                scratch.BeginInterestProbe();
            while (true)
            {
                var start = Interlocked.Add(ref cursor, SnapshotPacker.InterestChunk) - SnapshotPacker.InterestChunk;
                if ((uint)start >= (uint)slots.Count)
                    break;
                var end = Math.Min(start + SnapshotPacker.InterestChunk, slots.Count);
                for (var i = start; i < end; i++)
                {
                    var slot = slots[i];
                    var session = Sessions[slot];
                    var callStart = probes ? Stopwatch.GetTimestamp() : 0;
                    if (history is not null)
                    {
                        var viewer = Spatial.GridPos[slot];
                        var id = session.PlayerId;
                        if ((tick & 3) == (id & 3) || session.FarOwed || history.SurveyOverdue(id, tick))
                        {
                            history.BuildSurvey(viewer, session, scratch.Hist);
                            if (session.StateCount > session.StateNearCount)
                                session.FarOwed = true;
                            if (probes)
                                scratch.FarTicks += Stopwatch.GetTimestamp() - callStart;
                        }
                        else
                        {
                            history.BuildNear(viewer, session, scratch.Hist, NearNeedsExact(history, id, viewer));
                            if (probes)
                                scratch.NearTicks += Stopwatch.GetTimestamp() - callStart;
                        }

                        if (session.PendingInfoIds.Count > 0 && session.PendingLeaveIds.Count > 0)
                            CancelInfoLeave(session);
                        scratch.Pairs += session.StateCount;
                    }
                    else if ((tick & 3) == (session.PlayerId & 3))
                    {
                        _interest.BuildInterest(this, slot, session, scratch);
                        if (probes)
                            scratch.FarTicks += Stopwatch.GetTimestamp() - callStart;
                    }
                    else
                    {
                        _interest.BuildNearInterest(this, slot, session, scratch, nearSteady);
                        if (probes)
                            scratch.NearTicks += Stopwatch.GetTimestamp() - callStart;
                    }

                    if (probes)
                    {
                        var dx = Soa.X[slot] - hotX;
                        var dy = Soa.Y[slot] - hotY;
                        var stripe = (tick & 3) == (session.PlayerId & 3);
                        var engaged = CastGeometry.InRange(Soa.X[slot], Soa.Y[slot], bossX, bossY);
                        scratch.NoteVisible(
                            dx * dx + dy * dy <= hotR2,
                            engaged,
                            history is null ? session.Visible.Count : session.StateCount,
                            session.StateNearCount,
                            tick,
                            stripe);
                        if (session.StateCount > scratch.StateMax)
                            scratch.StateMax = session.StateCount;
                    }

                    scratch.Records += session.StateCount;
                }
            }
        });

        ForceFullHeldWalk = false;
        if (history is not null)
        {
            // Off-survey INFOs: remember (subject, viewer) so a later close can reach them.
            var told = _nearTold[(int)(tick % HistoryAoi.RingDepth)];
            for (var worker = 0; worker < workers.Length; worker++)
            {
                var list = workers[worker].Hist.NearTold;
                told.AddRange(list);
                list.Clear();
            }
        }

        var pairs = 0;
        var records = 0;
        for (var worker = 0; worker < workers.Length; worker++)
        {
            pairs += workers[worker].Pairs;
            records += workers[worker].Records;
        }

        Stats.VisiblePairs = pairs;
        Stats.StateRecords = records;

        var packStart = Stopwatch.GetTimestamp();

        Parallel.For(0, ProtocolConstants.PortCount, PoolOptions, port =>
        {
            var scratch = Packer.Scratch[port];
            scratch.Counts = default;
            scratch.MaxNseg = 0;
            scratch.MaxReliable = 0;
            if (probes)
            {
                scratch.BeginInterestProbe();
                scratch.BeginPackProbe();
            }
            var batch = Packer.Packed[port];
            var slots = Packer.PortSlots[port];
            for (int si = 0; si < slots.Count; si++)
            {
                var slot = slots[si];
                var session = Sessions[slot];
                var before = probes
                    ? scratch.Counts.ReliableBytes + scratch.Counts.StateBytes + scratch.Counts.TickEndBytes
                    : 0;
                Packer.PackSession(this, batch, slot, session, tick, scratch);
                if (probes)
                {
                    var packed = scratch.Counts.ReliableBytes + scratch.Counts.StateBytes + scratch.Counts.TickEndBytes - before;
                    var dx = Soa.X[slot] - hotX;
                    var dy = Soa.Y[slot] - hotY;
                    var engaged = CastGeometry.InRange(Soa.X[slot], Soa.Y[slot], bossX, bossY);
                    scratch.NotePacked(
                        dx * dx + dy * dy <= hotR2,
                        engaged,
                        packed,
                        scratch.LastPackedNseg,
                        tick,
                        (tick & 3) == (session.PlayerId & 3));
                }
            }

            if (MaterializeDatagrams)
                Packer.FinishPort(batch);
            var datagrams = 0;
            long portBytes = 0;
            if (batch.Trains.Count > 0)
            {
                for (var t = 0; t < batch.Trains.Count; t++)
                {
                    var train = batch.Trains[t];
                    datagrams += train.Segments;
                    portBytes += train.Length;
                }
            }
            else
            {
                for (var d = 0; d < batch.Datagrams.Count; d++)
                {
                    datagrams++;
                    portBytes += batch.Datagrams[d].Length;
                }
            }

            PortDatagrams[port] = datagrams;
            PortBytes[port] = portBytes;
            if (EarlyPublish && PortReady is { } ready)
            {
                batch.Publish();
                ready(port);
            }
        });

        for (var port = 0; port < ProtocolConstants.PortCount; port++)
        {
            var scratch = Packer.Scratch[port];
            SnapshotPacker.AddPackCounts(ref Stats.TickCounts, scratch.Counts);
            if (scratch.MaxNseg > Stats.MaxNseg)
                Stats.MaxNseg = scratch.MaxNseg;
            if (scratch.MaxReliable > Stats.MaxReliableChunks)
                Stats.MaxReliableChunks = scratch.MaxReliable;
        }

        Stats.ReliableDatagrams = Stats.TickCounts.ReliableDatagrams;
        Stats.StateDatagrams = Stats.TickCounts.StateDatagrams;
        Stats.TickEndDatagrams = Stats.TickCounts.TickEndDatagrams;
        Stats.ReliableBytes = Stats.TickCounts.ReliableBytes;
        Stats.StateBytes = Stats.TickCounts.StateBytes;
        Stats.TickEndBytes = Stats.TickCounts.TickEndBytes;
        Stats.SnapshotOmit = Stats.TickCounts.SnapshotOmit;

        // Free closed slots after the leave snapshot has been packed. Ids interest
        // was not told to drop (closed during pack) are repaired on the next tick.
        _removedIds.Clear();
        Sessions.RemoveClosing(Soa, Packer.ReturnOutbound, _removedIds);
        for (var i = 0; i < _removedIds.Count; i++)
        {
            var id = _removedIds[i];
            if (id < (uint)GridPosById.Length)
                GridPosById[id] = NoGridPos;
            if (!IsDropped(id))
                _pendingDropIds.Add(id);
        }

        Stats.DrainTicks = drainTicks;
        Stats.GridTicks = gridTicks;
        Stats.InterestTicks = packStart - interestStart;
        Stats.PackTicks = Stopwatch.GetTimestamp() - packStart;
        if (probes)
        {
            for (var worker = 0; worker < workers.Length; worker++)
                Stats.AbsorbProbe(workers[worker]);
            for (var port = 0; port < ProtocolConstants.PortCount; port++)
                Stats.AbsorbProbe(Packer.Scratch[port]);
        }

        // The cohort's first dense second doubles crowded visible lists and then allocates
        // the reliable bodies and the pinned slots. Pay that on ticks that still have
        // interest budget, one megabyte at a time, so the dense second rents what it copies.
        var interestMs = Stats.InterestTicks * 1000.0 / Stopwatch.Frequency;
        if (JoinReserveEnabled && interestMs < JoinSlackMaxInterestMs)
            ReserveJoinSlack();
        return Packer.Packed;
    }

    /// <summary>
    /// Grow visible buffers that are within one join of their capacity, up to
    /// <see cref="SessionRow.JoinSlackBudgetBytes"/> of new arrays. Both swapped
    /// lists and the state-id array share the larger count, because the next tick
    /// writes into the scratch list and a stripe emits the whole set.
    /// Whatever budget the lists do not spend fills full-chunk reliable bodies,
    /// then brings the port's other batches up to the slot high water already paid.
    /// </summary>
    private void ReserveJoinSlack()
    {
        var n = Sessions.Count;
        var budget = SessionRow.JoinSlackBudgetBytes;
        if (n == 0)
        {
            ReserveBurstCapacity(budget);
            return;
        }

        var start = _headroomCursor;
        if ((uint)start >= (uint)n)
            start = 0;
        for (var k = 0; k < n; k++)
        {
            var index = start + k;
            if (index >= n)
                index -= n;
            var row = Sessions[index];
            if (row.Phase != SessionPhase.Welcomed)
                continue;
            var count = Math.Max(row.Visible.Count, row.VisibleScratch.Count);
            if (!SessionRow.TryReserve(row.Visible, count, ref budget)
                || !SessionRow.TryReserve(row.VisibleScratch, count, ref budget)
                || !SessionRow.TryReserveState(ref row.StateGrid, count, ref budget))
            {
                _headroomCursor = index;
                ReserveBurstCapacity(budget);
                return;
            }
        }

        _headroomCursor = 0;
        ReserveBurstCapacity(budget);
    }

    /// <summary>
    /// Spend leftover join budget on the two buffers the 13 500 join allocates in one second.
    /// Full-chunk bodies come first: a 500-player wave of max-length INFO is 10 chunks, and
    /// the next fat second arrives before those acks return, so each welcomed session keeps
    /// two waves. Shorter chunks stay on their own size class. Datagram batches then catch
    /// up to the most slots one batch on that port already holds, not to a multiple of it.
    /// </summary>
    private void ReserveBurstCapacity(int budget)
    {
        var n = Sessions.Count;
        Span<int> welcomed = stackalloc int[ProtocolConstants.PortCount];
        var total = 0;
        for (var i = 0; i < n; i++)
        {
            var row = Sessions[i];
            if (row.Phase != SessionPhase.Welcomed || row.Closing)
                continue;
            welcomed[row.PortIndex]++;
            total++;
        }

        if (total >= SessionRow.JoinSlackMinCount)
            budget = FillReliableReserve(welcomed, budget);

        if (budget >= ProtocolConstants.DatagramMaxBytes)
            Pool.EqualizeSlots(ref budget, ref _slotEqualizeCursor);
    }

    private int FillReliableReserve(ReadOnlySpan<int> welcomed, int budget)
    {
        var cap = PortScratch.FullChunkCapacity;
        if (budget < cap)
            return budget;

        var ports = welcomed.Length;
        var start = _reservePortCursor;
        if ((uint)start >= (uint)ports)
            start = 0;
        for (var k = 0; k < ports; k++)
        {
            var port = start + k;
            if (port >= ports)
                port -= ports;
            var target = welcomed[port] * ReserveChunksPerSession;
            if (Packer.TopUpReliableReserve(port, target, ref budget))
                continue;
            _reservePortCursor = port;
            return budget;
        }

        _reservePortCursor = 0;
        return budget;
    }


    /// <summary>
    /// Bench seam: ack every unacked reliable chunk so the next step starts from an empty queue.
    /// </summary>
    internal void AckAllForBench(uint tick)
    {
        for (var i = 0; i < Sessions.Count; i++)
        {
            var row = Sessions[i];
            row.PeerAck = row.SendNext;
            _reliable.TrimAcked(this, row, tick);
        }
    }

    /// <summary>
    /// Bench helper: mark a hotspot period jump so the next <see cref="Step"/> fans out HOTSPOT.
    /// Used to pay first-jump body retention during setup (subsequent jumps coalesce).
    /// </summary>
    internal void TriggerHotspotJumpForBench()
    {
        Hotspot.Seek(Hotspot.Period + 1);
        for (var i = 0; i < Sessions.Count; i++)
        {
            var row = Sessions[i];
            if (row.Phase == SessionPhase.Welcomed)
                row.NeedsHotspot = true;
        }
    }
}
