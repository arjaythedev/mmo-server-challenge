using System.Diagnostics;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Runtime.Intrinsics;
using System.Runtime.Intrinsics.X86;
using FantasyPilotMike.Contracts;

namespace FantasyPilotMike.Simulation;

/// <summary>
/// Per-observer interest: visible set, INFO/LEAVE intent, and STATE row buffers.
/// Reads SoA + spatial index; does not pack datagrams.
/// The 3×3 and 9×9 distance tests run on <see cref="DistanceScanner"/>, chosen once.
/// STATE records are stored in grid order; a session keeps grid positions for the
/// records it emits, so pack copies the encoded bytes straight out of grid storage.
/// </summary>
internal sealed class InterestView
{
    private readonly DistanceScanner _distance;

    internal InterestView()
    {
        _distance = DistanceScanner.Create();
    }

    internal const float EnterR2 = ProtocolConstants.EnterRadius * ProtocolConstants.EnterRadius;
    internal const float KeepR2 = ProtocolConstants.KeepRadius * ProtocolConstants.KeepRadius;
    internal const float NearR2 = ProtocolConstants.NearRadius * ProtocolConstants.NearRadius;

    /// <summary>
    /// How far a pair can separate between a stripe and the third following near tick.
    /// Each tick both players move at most one step. The slack covers f32 unit-length error;
    /// terrain slide and the world clamp only shorten a step.
    /// </summary>
    private const float StepSlack = 0.25f;
    private const int BandHops = 3;
    internal const float BandSep = (ProtocolConstants.StepUnits + StepSlack) * 2f * BandHops;
    internal const float StampR2 = (ProtocolConstants.NearRadius + BandSep) * (ProtocolConstants.NearRadius + BandSep);
    internal const float CoreR2 = (ProtocolConstants.KeepRadius - BandSep) * (ProtocolConstants.KeepRadius - BandSep);

    /// <summary>Benchmark and differential test seam: use the former stripe keep walk.</summary>
    internal bool LegacyStripe;

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    internal static void EnsureStateGridCapacity(SessionRow row, int needed)
    {
        if (needed <= row.StateGrid.Length)
            return;
        GrowStateGrid(row, needed);
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    private static void GrowStateGrid(SessionRow row, int needed)
    {
        var cap = Math.Max(needed, row.StateGrid.Length == 0 ? 16 : row.StateGrid.Length * 2);
        while (cap < needed)
            cap *= 2;
        Array.Resize(ref row.StateGrid, cap);
    }

    /// <summary>Record a grid position whose 13-byte record was encoded once this tick.</summary>
    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    internal void AppendStateGrid(SessionRow session, ushort gridPos)
    {
        AppendGrid(session, gridPos);
    }

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    private static void AppendGrid(SessionRow session, ushort gridPos)
    {
        var n = session.StateCount;
        var grid = session.StateGrid;
        if ((uint)n < (uint)grid.Length)
        {
            grid[n] = gridPos;
            session.StateCount = n + 1;
            return;
        }

        AppendGridGrow(session, gridPos);
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    private static void AppendGridGrow(SessionRow session, ushort gridPos)
    {
        EnsureStateGridCapacity(session, session.StateCount + 1);
        session.StateGrid[session.StateCount++] = gridPos;
    }

    private static void AppendStateForId(World world, SessionRow session, ushort id)
    {
        var gridPosById = world.GridPosById;
        if (id >= gridPosById.Length)
            return;
        var pos = gridPosById[id];
        if (pos == World.NoGridPos)
            return;
        AppendGrid(session, pos);
    }

    /// <summary>A held id the near walk did not see. Closing and missing rows leave even inside 155.</summary>
    internal bool LeavesView(World world, uint id, float sx, float sy)
        => LeavesView(world, id, sx, sy, out _);

    internal bool LeavesView(World world, uint id, float sx, float sy, out float d2)
    {
        d2 = 0f;
        if (id >= (uint)world.SlotOf.Length)
            return true;
        var slot = world.SlotOf[id];
        if ((uint)slot >= (uint)world.Sessions.Count)
            return true;
        var row = world.Sessions[slot];
        if (row.Phase == SessionPhase.Closing || row.PlayerId != id)
            return true;
        var dx = world.Soa.X[slot] - sx;
        var dy = world.Soa.Y[slot] - sy;
        d2 = dx * dx + dy * dy;
        return d2 > InterestView.KeepR2;
    }

    /// <summary>
    /// Non-stripe tick: 50-unit walk only. Far ids already visible stay, with no STATE and no
    /// LEAVE, unless the session is gone, past 155, or a stripe's far STATE is still unclaimed.
    /// After a distance partition, ids that cannot reach 50 or 155 before the next stripe are
    /// copied as a block. The edge tail and a teleport still walk ids. A closing player is
    /// dropped from the stamp and middle bands by id, without a distance test.
    /// </summary>
    internal void BuildNearInterest(World world, int selfSlot, SessionRow session, PortScratch scratch, bool steadyWorld)
    {
        session.PendingInfoIds.Clear();
        session.PendingLeaveIds.Clear();
        session.StateCount = 0;
        var gen = BeginGen(scratch);
        var banded = session.HeldStampCount >= 0
            && session.HeldCoreCount >= session.HeldStampCount
            && session.HeldCoreCount <= session.Visible.Count
            && !world.ForceFullHeldWalk;
        if (banded)
        {
            if (steadyWorld && !session.FarOwed
                && !world.HasRecentJoinNear(world.Soa.X[selfSlot], world.Soa.Y[selfSlot]))
                BuildNearSteady(world, selfSlot, session, scratch, gen);
            else
                BuildNearBanded(world, selfSlot, session, scratch, gen);
        }
        else
        {
            BuildNearFull(world, selfSlot, session, scratch, gen);
        }
    }

    /// <summary>
    /// No join, teleport, drop, or owed far record: the near scan can only find ids that
    /// are already in the stamp band. State is the near hits alone and the visible list
    /// stays put except for ids that walked out of the keep edge.
    /// </summary>
    private void BuildNearSteady(World world, int selfSlot, SessionRow session, PortScratch scratch, int gen)
    {
        var cellStart = Stopwatch.GetTimestamp();
        ScanNear(world, selfSlot, session, scratch, gen, copyIds: false, steady: true);
        scratch.NearCellTicks += Stopwatch.GetTimestamp() - cellStart;
        session.StateNearCount = session.StateCount;

        var heldStart = Stopwatch.GetTimestamp();
        var edgeStart = session.HeldCoreCount;
        var list = session.Visible;
        if (edgeStart < list.Count)
        {
            var sx = world.Soa.X[selfSlot];
            var sy = world.Soa.Y[selfSlot];
            var span = CollectionsMarshal.AsSpan(list);
            var edge = span.Slice(edgeStart);
            var written = KeepEdgeByPos(world, session, edge, edge, sx, sy);
            if (edgeStart + written < span.Length)
                CollectionsMarshal.SetCount(list, edgeStart + written);
        }

        scratch.NearHeldTicks += Stopwatch.GetTimestamp() - heldStart;
        scratch.Pairs += list.Count;
    }

    /// <summary>
    /// Edge pass: ids beyond the core band are the only held ids a legal move can take
    /// past the keep radius before the next stripe. AVX2 gathers position pairs by id
    /// and skips the writeback when a block has no leaves. Source and destination may
    /// be the same span (compacting forward) or separate spans.
    /// </summary>
    private static unsafe int KeepEdgeByPos(
        World world,
        SessionRow session,
        ReadOnlySpan<ushort> source,
        Span<ushort> span,
        float sx,
        float sy)
    {
        var pos = world.PosById;
        var idLimit = pos.Length;
        var write = 0;
        var i = 0;
        ref var sourceRef = ref MemoryMarshal.GetReference(source);
        ref var spanRef = ref MemoryMarshal.GetReference(span);
        if (Avx2.IsSupported && source.Length >= Vector256<float>.Count)
        {
            var limitVec = Vector256.Create(idLimit - 1);
            var keepVec = Vector256.Create(KeepR2);
            var sxVec = Vector256.Create(sx);
            var syVec = Vector256.Create(sy);
            const int width = 8;
            var last = source.Length - width;
            fixed (Pos* posPtr = pos)
            {
                var xBase = (float*)posPtr;
                var yBase = xBase + 1;
                for (; i <= last; i += width)
                {
                    var ids128 = Vector128.LoadUnsafe(ref sourceRef, (nuint)i);
                    var ids = Avx2.ConvertToVector256Int32(ids128);
                    if (Vector256.ExtractMostSignificantBits(Avx2.CompareGreaterThan(ids, limitVec)) != 0)
                    {
                        for (var lane = 0; lane < width; lane++)
                        {
                            var id = Unsafe.Add(ref sourceRef, i + lane);
                            if ((uint)id >= (uint)idLimit)
                            {
                                session.PendingLeaveIds.Add(id);
                                continue;
                            }

                            var p = pos[id];
                            var dx = p.X - sx;
                            var dy = p.Y - sy;
                            if (dx * dx + dy * dy > KeepR2)
                            {
                                session.PendingLeaveIds.Add(id);
                                continue;
                            }

                            Unsafe.Add(ref spanRef, write++) = id;
                        }

                        continue;
                    }

                    var xs = Avx2.GatherVector256(xBase, ids, 8);
                    var ys = Avx2.GatherVector256(yBase, ids, 8);
                    var dxv = Avx2.Subtract(xs, sxVec);
                    var dyv = Avx2.Subtract(ys, syVec);
                    var d2 = Avx2.Add(Avx2.Multiply(dxv, dxv), Avx2.Multiply(dyv, dyv));
                    var outside = (uint)Avx2.MoveMask(Avx2.CompareGreaterThan(d2, keepVec));
                    if (outside == 0)
                    {
                        if (Unsafe.AreSame(ref sourceRef, ref spanRef))
                        {
                            if (write != i)
                            {
                                var kept = Vector128.LoadUnsafe(ref sourceRef, (nuint)i);
                                Vector128.StoreUnsafe(kept, ref spanRef, (nuint)write);
                            }
                        }
                        else
                        {
                            var kept = Vector128.LoadUnsafe(ref sourceRef, (nuint)i);
                            Vector128.StoreUnsafe(kept, ref spanRef, (nuint)write);
                        }

                        write += width;
                        continue;
                    }

                    for (var lane = 0; lane < width; lane++)
                    {
                        var id = Unsafe.Add(ref sourceRef, i + lane);
                        if (((outside >> lane) & 1) != 0)
                        {
                            session.PendingLeaveIds.Add(id);
                            continue;
                        }

                        Unsafe.Add(ref spanRef, write++) = id;
                    }
                }
            }
        }

        for (; i < source.Length; i++)
        {
            var id = Unsafe.Add(ref sourceRef, i);
            if ((uint)id >= (uint)idLimit)
            {
                session.PendingLeaveIds.Add(id);
                continue;
            }

            var p = pos[id];
            var dx = p.X - sx;
            var dy = p.Y - sy;
            if (dx * dx + dy * dy > KeepR2)
            {
                session.PendingLeaveIds.Add(id);
                continue;
            }

            Unsafe.Add(ref spanRef, write++) = id;
        }

        return write;
    }

    private void BuildNearBanded(World world, int selfSlot, SessionRow session, PortScratch scratch, int gen)
    {
        var old = session.Visible;
        var oldStamp = session.HeldStampCount;
        var oldCore = session.HeldCoreCount;
        var heldStart = Stopwatch.GetTimestamp();
        for (var i = 0; i < oldStamp; i++)
            scratch.Stamp[old[i]] = (byte)gen;
        scratch.NearHeldTicks += Stopwatch.GetTimestamp() - heldStart;

        var cellStart = Stopwatch.GetTimestamp();
        ScanNear(world, selfSlot, session, scratch, gen, copyIds: false, steady: false);
        scratch.NearCellTicks += Stopwatch.GetTimestamp() - cellStart;
        session.StateNearCount = session.StateCount;

        heldStart = Stopwatch.GetTimestamp();
        var scan = session.VisibleScratch;
        scan.Clear();
        var sx = world.Soa.X[selfSlot];
        var sy = world.Soa.Y[selfSlot];
        var oldSpan = CollectionsMarshal.AsSpan(old);
        // Stamp-band ids the near scan did not see are still outside 50. Repay those
        // only. A dropped id leaves here; the middle is not distance-tested.
        KeepBand(world, session, scratch, gen, oldSpan.Slice(0, oldStamp), scan, onlyUnseen: true);

        if (session.PendingInfoIds.Count > 0)
            scan.AddRange(CollectionsMarshal.AsSpan(session.PendingInfoIds));
        var newStamp = scan.Count;

        var middle = oldCore - oldStamp;
        if (middle > 0)
            KeepBand(world, session, scratch, gen, oldSpan.Slice(oldStamp, middle), scan, onlyUnseen: false);

        var newCore = scan.Count;
        // The edge is the only held span a legal move can walk out of before the next stripe.
        // With nobody closing, that test is positions only: the session row is the same check
        // DropStamp already covers, and it does not change who leaves. On a closing tick the
        // dropped ids are exactly the ones DropStamp marked; the row checks LeavesView also
        // makes cannot fire for a visible id that was not dropped.
        if (world.DropGeneration == 0)
            KeepEdge(world, session, scratch, gen, oldSpan.Slice(oldCore), scan, sx, sy);
        else
        {
            var pos = world.PosById;
            var idLimit = pos.Length;
            var stamp = scratch.Stamp;
            var seen = gen + 1;
            var owed = session.FarOwed;
            for (var i = oldCore; i < oldSpan.Length; i++)
            {
                var id = oldSpan[i];
                if ((uint)id < (uint)stamp.Length && stamp[id] == seen)
                    continue;
                if (world.IsDropped(id) || (uint)id >= (uint)idLimit)
                {
                    session.PendingLeaveIds.Add(id);
                    continue;
                }

                var p = pos[id];
                var dx = p.X - sx;
                var dy = p.Y - sy;
                if (dx * dx + dy * dy > KeepR2)
                {
                    session.PendingLeaveIds.Add(id);
                    continue;
                }

                scan.Add(id);
                if (owed)
                    AppendStateForId(world, session, id);
            }
        }

        session.HeldStampCount = newStamp;
        session.HeldCoreCount = newCore;
        scratch.NearHeldTicks += Stopwatch.GetTimestamp() - heldStart;
        scratch.Pairs += scan.Count;
        (session.Visible, session.VisibleScratch) = (scan, session.Visible);
    }

    private void BuildNearFull(World world, int selfSlot, SessionRow session, PortScratch scratch, int gen)
    {
        Interlocked.Increment(ref world.NearFullWalks);
        var heldStart = Stopwatch.GetTimestamp();
        for (var index = 0; index < session.Visible.Count; index++)
            scratch.Stamp[session.Visible[index]] = (byte)gen;
        scratch.NearHeldTicks += Stopwatch.GetTimestamp() - heldStart;

        var scan = session.VisibleScratch;
        scan.Clear();
        scratch.Dist2.Clear();
        var cellStart = Stopwatch.GetTimestamp();
        ScanNear(world, selfSlot, session, scratch, gen, copyIds: true, steady: false);
        scratch.NearCellTicks += Stopwatch.GetTimestamp() - cellStart;

        session.StateNearCount = session.StateCount;
        var sx = world.Soa.X[selfSlot];
        var sy = world.Soa.Y[selfSlot];
        heldStart = Stopwatch.GetTimestamp();
        for (var index = 0; index < session.Visible.Count; index++)
        {
            var id = session.Visible[index];
            if (scratch.Stamp[id] != gen)
                continue;
            if (LeavesView(world, id, sx, sy, out var d2))
                session.PendingLeaveIds.Add(id);
            else
            {
                scan.Add(id);
                scratch.Dist2.Add(d2);
                if (session.FarOwed)
                    AppendStateForId(world, session, id);
            }
        }

        PartitionBands(scan, scratch.Dist2, out var stampCount, out var coreCount);
        session.HeldStampCount = stampCount;
        session.HeldCoreCount = coreCount;
        scratch.NearHeldTicks += Stopwatch.GetTimestamp() - heldStart;
        scratch.Pairs += scan.Count;
        (session.Visible, session.VisibleScratch) = (scan, session.Visible);
    }

    private void ScanNear(
        World world,
        int selfSlot,
        SessionRow session,
        PortScratch scratch,
        int gen,
        bool copyIds,
        bool steady)
    {
        _distance.ScanNear(this, world, selfSlot, session, scratch, gen, copyIds, steady);
    }

    /// <summary>
    /// Stripe tick: full keep radius. Near and far STATE both go out. Far enter and leave
    /// are reconciled here. Called only when <c>(tick &amp; 3) == (playerId &amp; 3)</c>.
    /// Each hit is stored once, already in near / stamp / middle / edge order.
    /// </summary>
    internal void BuildInterest(World world, int selfSlot, SessionRow session, PortScratch scratch)
    {
        session.PendingInfoIds.Clear();
        session.PendingLeaveIds.Clear();
        session.StateCount = 0;

        var bits = scratch.SeenBits;
        ref var bits0 = ref MemoryMarshal.GetArrayDataReference(bits);
        var old = session.Visible;
        var oldSpan = CollectionsMarshal.AsSpan(old);
        for (var index = 0; index < oldSpan.Length; index++)
        {
            var id = oldSpan[index];
            Unsafe.Add(ref bits0, id >> 6) |= 1UL << (id & 63);
        }

        var sx = world.Soa.X[selfSlot];
        var sy = world.Soa.Y[selfSlot];
        int near;
        int stampCount;
        int coreCount;
        int total;
        var scan = session.VisibleScratch;
        if (LegacyStripe)
        {
            _distance.CollectKeepLegacy(world, selfSlot, sx, sy, scratch, session);
            near = scratch.BandNearCount;
            stampCount = near + scratch.BandStampCount;
            coreCount = stampCount + scratch.BandMiddleCount;
            total = coreCount + scratch.BandEdgeCount;
            FillBandsLegacy(world, session, scan, scratch, total);
        }
        else
        {
            _distance.CollectKeep(world, selfSlot, sx, sy, scratch, session);
            FillBandsHits(world, session, scan, scratch, out near, out stampCount, out coreCount, out total);
        }

        // Bits still set are LEAVE candidates. Skip the ordered leave walk when every
        // old visible id was hit and cleared by the keep scan.
        var seenWords = (world.SlotOf.Length + 63) >> 6;
        if (seenWords > bits.Length)
            seenWords = bits.Length;
        var leftover = 0UL;
        for (var i = 0; i < seenWords; i++)
            leftover |= Unsafe.Add(ref bits0, i);
        if (leftover != 0)
        {
            for (var index = 0; index < oldSpan.Length; index++)
            {
                var id = oldSpan[index];
                ref var wordRef = ref Unsafe.Add(ref bits0, id >> 6);
                var mask = 1UL << (id & 63);
                if ((wordRef & mask) == 0)
                    continue;
                wordRef &= ~mask;
                session.PendingLeaveIds.Add(id);
            }
        }

        session.StateCount = total;
        session.StateNearCount = near;
        if (session.StateCount > session.StateNearCount)
            session.FarOwed = true;

        session.HeldStampCount = stampCount;
        session.HeldCoreCount = coreCount;
        scratch.Pairs += total;

        (session.Visible, session.VisibleScratch) = (scan, old);
    }

    /// <summary>
    /// Stable-partition the encounter-ordered keep hits into near / stamp / middle / edge
    /// order and materialize the visible id list and the grid-position STATE list.
    /// </summary>
    private static void FillBandsHits(
        World world,
        SessionRow session,
        List<ushort> dest,
        PortScratch scratch,
        out int near,
        out int stampCount,
        out int coreCount,
        out int total)
    {
        near = scratch.BandNearCount;
        stampCount = near + scratch.BandStampCount;
        coreCount = stampCount + scratch.BandMiddleCount;
        total = coreCount + scratch.BandEdgeCount;

        if (dest.Capacity < total)
        {
            var cap = dest.Capacity == 0 ? 16 : dest.Capacity;
            while (cap < total)
                cap *= 2;
            dest.Capacity = cap;
        }

        CollectionsMarshal.SetCount(dest, total);
        var ids = CollectionsMarshal.AsSpan(dest);
        EnsureStateGridCapacity(session, total);
        var grid = session.StateGrid.AsSpan(0, total);
        ref var ids0 = ref MemoryMarshal.GetReference(ids);
        ref var grid0 = ref MemoryMarshal.GetReference(grid);
        ref var narrow0 = ref MemoryMarshal.GetArrayDataReference(world.Soa.GridNarrow);
        var stage = scratch.BandStage;
        ref var stage0 = ref MemoryMarshal.GetArrayDataReference(stage);
        var stride = scratch.BandStride;
        var src = 0;
        var at = 0;
        CopyStagedBand(ref stage0, ref narrow0, ref ids0, ref grid0, src, at, scratch.BandNearCount);
        src += stride;
        at += scratch.BandNearCount;
        CopyStagedBand(ref stage0, ref narrow0, ref ids0, ref grid0, src, at, scratch.BandStampCount);
        src += stride;
        at += scratch.BandStampCount;
        CopyStagedBand(ref stage0, ref narrow0, ref ids0, ref grid0, src, at, scratch.BandMiddleCount);
        src += stride;
        at += scratch.BandMiddleCount;
        CopyStagedBand(ref stage0, ref narrow0, ref ids0, ref grid0, src, at, scratch.BandEdgeCount);
    }

    private static void CopyStagedBand(
        ref ushort stage,
        ref ushort narrow,
        ref ushort destIds,
        ref ushort destGrid,
        int src,
        int at,
        int count)
    {
        for (var i = 0; i < count; i++)
        {
            var pos = Unsafe.Add(ref stage, src + i);
            Unsafe.Add(ref destIds, at + i) = Unsafe.Add(ref narrow, pos);
            Unsafe.Add(ref destGrid, at + i) = pos;
        }
    }

    /// <summary>Former band-list materialization, used by the LegacyStripe differential seam.</summary>
    private static void FillBandsLegacy(World world, SessionRow session, List<ushort> dest, PortScratch scratch, int total)
    {
        if (dest.Capacity < total)
        {
            var cap = dest.Capacity == 0 ? 16 : dest.Capacity;
            while (cap < total)
                cap *= 2;
            dest.Capacity = cap;
        }

        CollectionsMarshal.SetCount(dest, total);
        var ids = CollectionsMarshal.AsSpan(dest);
        EnsureStateGridCapacity(session, total);
        var grid = session.StateGrid.AsSpan(0, total);
        ref var ids0 = ref MemoryMarshal.GetReference(ids);
        ref var grid0 = ref MemoryMarshal.GetReference(grid);
        ref var narrow0 = ref MemoryMarshal.GetArrayDataReference(world.Soa.GridNarrow);
        var at = 0;
        CopyBandIds(scratch.BandNear.AsSpan(0, scratch.BandNearCount), ref narrow0, ref ids0, ref grid0, ref at);
        CopyBandIds(scratch.BandStamp.AsSpan(0, scratch.BandStampCount), ref narrow0, ref ids0, ref grid0, ref at);
        CopyBandIds(scratch.BandMiddle.AsSpan(0, scratch.BandMiddleCount), ref narrow0, ref ids0, ref grid0, ref at);
        CopyBandIds(scratch.BandEdge.AsSpan(0, scratch.BandEdgeCount), ref narrow0, ref ids0, ref grid0, ref at);
    }

    private static void CopyBandIds(
        ReadOnlySpan<ushort> srcGrid,
        ref ushort narrow,
        ref ushort destIds,
        ref ushort destGrid,
        ref int at)
    {
        ref var src = ref MemoryMarshal.GetReference(srcGrid);
        var n = srcGrid.Length;
        var atLocal = at;
        for (var i = 0; i < n; i++)
        {
            var pos = Unsafe.Add(ref src, i);
            Unsafe.Add(ref destIds, atLocal) = Unsafe.Add(ref narrow, pos);
            Unsafe.Add(ref destGrid, atLocal) = pos;
            atLocal++;
        }

        at = atLocal;
    }

    private void KeepEdge(
        World world,
        SessionRow session,
        PortScratch scratch,
        int gen,
        ReadOnlySpan<ushort> edge,
        List<ushort> scan,
        float sx,
        float sy)
    {
        if (edge.Length == 0)
            return;

        var start = scan.Count;
        var room = start + edge.Length;
        if (scan.Capacity < room)
            scan.EnsureCapacity(room);
        CollectionsMarshal.SetCount(scan, room);
        var dest = CollectionsMarshal.AsSpan(scan).Slice(start);
        var owed = session.FarOwed;
        if (!owed)
        {
            var written = KeepEdgeByPos(world, session, edge, dest, sx, sy);
            CollectionsMarshal.SetCount(scan, start + written);
            return;
        }

        var pos = world.PosById;
        var idLimit = pos.Length;
        var stamp = scratch.Stamp;
        var seen = gen + 1;
        var n = 0;
        for (var i = 0; i < edge.Length; i++)
        {
            var id = edge[i];
            if ((uint)id < (uint)stamp.Length && stamp[id] == seen)
                continue;
            if ((uint)id >= (uint)idLimit)
            {
                session.PendingLeaveIds.Add(id);
                continue;
            }

            var p = pos[id];
            var dx = p.X - sx;
            var dy = p.Y - sy;
            if (dx * dx + dy * dy > KeepR2)
            {
                session.PendingLeaveIds.Add(id);
                continue;
            }

            dest[n++] = id;
            if (owed)
                AppendStateForId(world, session, id);
        }

        CollectionsMarshal.SetCount(scan, start + n);
    }

    private void KeepBand(
        World world,
        SessionRow session,
        PortScratch scratch,
        int gen,
        ReadOnlySpan<ushort> ids,
        List<ushort> scan,
        bool onlyUnseen)
    {
        if (world.DropGeneration == 0 && !session.FarOwed)
        {
            scan.AddRange(ids);
            return;
        }

        var dropGen = world.DropGeneration;
        var drop = world.DropStamp;
        for (var i = 0; i < ids.Length; i++)
        {
            var id = ids[i];
            if (dropGen != 0 && (uint)id < (uint)drop.Length && drop[id] == dropGen)
            {
                session.PendingLeaveIds.Add(id);
                continue;
            }

            scan.Add(id);
            if (session.FarOwed && (!onlyUnseen || scratch.Stamp[id] == gen))
                AppendStateForId(world, session, id);
        }
    }

    /// <summary>
    /// Next even generation. <c>gen</c> marks the previous set and <c>gen + 1</c> marks this
    /// scan. Both stay unique on this scratch until wrap, so the next observer does not
    /// need those slots zeroed.
    /// </summary>
    private static int BeginGen(PortScratch scratch)
    {
        // Gen and Gen + 1 are byte tags. Clear once per 126 observers so a stale
        // tag can never alias the current pair; zero is never a live generation.
        if (scratch.Gen > 254 - 2)
        {
            Array.Clear(scratch.Stamp);
            scratch.Gen = 0;
        }

        return scratch.Gen += 2;
    }

    /// <summary>
    /// <paramref name="ids"/> and <paramref name="dist2"/> stay parallel.
    /// Order becomes stamp band, then the unchecked middle, then the keep edge.
    /// </summary>
    private static void PartitionBands(List<ushort> ids, List<float> dist2, out int stampCount, out int coreCount)
    {
        if (dist2.Count != ids.Count)
            throw new InvalidOperationException("Interest band lists diverged.");

        var idSpan = CollectionsMarshal.AsSpan(ids);
        var distSpan = CollectionsMarshal.AsSpan(dist2);
        var n = idSpan.Length;
        var stamp = 0;
        for (var i = 0; i < n; i++)
        {
            if (distSpan[i] > StampR2)
                continue;
            Swap(idSpan, distSpan, i, stamp);
            stamp++;
        }

        var core = stamp;
        for (var i = stamp; i < n; i++)
        {
            if (distSpan[i] > CoreR2)
                continue;
            Swap(idSpan, distSpan, i, core);
            core++;
        }

        stampCount = stamp;
        coreCount = core;
    }

    private static void Swap(Span<ushort> ids, Span<float> dist, int a, int b)
    {
        if (a == b)
            return;
        (ids[a], ids[b]) = (ids[b], ids[a]);
        (dist[a], dist[b]) = (dist[b], dist[a]);
    }
}
