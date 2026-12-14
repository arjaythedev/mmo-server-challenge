using System.Diagnostics;
using System.Runtime.InteropServices;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.World;

namespace FantasyPilotMike.Simulation;

/// <summary>
/// Per-observer interest: visible set, INFO/LEAVE intent, and STATE row buffers.
/// Reads SoA + spatial index; does not pack datagrams.
/// </summary>
internal sealed class InterestView
{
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
    internal static readonly float BandSep = (ProtocolConstants.StepUnits + StepSlack) * 2f * BandHops;
    internal static readonly float StampR2 = (ProtocolConstants.NearRadius + BandSep) * (ProtocolConstants.NearRadius + BandSep);
    internal static readonly float CoreR2 = (ProtocolConstants.KeepRadius - BandSep) * (ProtocolConstants.KeepRadius - BandSep);

    internal static void EnsureStateCapacity(SessionRow row, int needed)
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

    internal void AppendState(World world, SessionRow session, uint id)
    {
        var slot = world.SlotOf[id];
        EnsureStateCapacity(session, session.StateCount + 1);
        var si = session.StateCount++;
        session.StateIds[si] = id;
        session.StateX[si] = world.Soa.X[slot];
        session.StateY[si] = world.Soa.Y[slot];
        session.StateFlags[si] = world.Soa.Flags[slot];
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
    internal void BuildNearInterest(World world, int selfSlot, SessionRow session, PortScratch scratch)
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
            BuildNearBanded(world, selfSlot, session, scratch, gen);
        else
            BuildNearFull(world, selfSlot, session, scratch, gen);
    }

    private void BuildNearBanded(World world, int selfSlot, SessionRow session, PortScratch scratch, int gen)
    {
        var old = session.Visible;
        var oldStamp = session.HeldStampCount;
        var oldCore = session.HeldCoreCount;
        var heldStart = Stopwatch.GetTimestamp();
        for (var i = 0; i < oldStamp; i++)
        {
            var id = old[i];
            scratch.Stamp[id] = gen;
            scratch.Touched.Add(id);
        }

        scratch.NearHeldTicks += Stopwatch.GetTimestamp() - heldStart;

        var cellStart = Stopwatch.GetTimestamp();
        ScanNear(world, selfSlot, session, scratch, gen, copyIds: false);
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
        for (var i = oldCore; i < oldSpan.Length; i++)
        {
            var id = oldSpan[i];
            if (scratch.Stamp[id] == gen + 1)
                continue;
            if (LeavesView(world, id, sx, sy))
                session.PendingLeaveIds.Add(id);
            else
            {
                scan.Add(id);
                if (session.FarOwed)
                    AppendState(world, session, id);
            }
        }

        session.HeldStampCount = newStamp;
        session.HeldCoreCount = newCore;
        scratch.NearHeldTicks += Stopwatch.GetTimestamp() - heldStart;
        scratch.Pairs += scan.Count;
        EndStamps(scratch);
        (session.Visible, session.VisibleScratch) = (scan, session.Visible);
    }

    private void BuildNearFull(World world, int selfSlot, SessionRow session, PortScratch scratch, int gen)
    {
        Interlocked.Increment(ref world.NearFullWalks);
        var heldStart = Stopwatch.GetTimestamp();
        foreach (var id in session.Visible)
        {
            scratch.Stamp[id] = gen;
            scratch.Touched.Add(id);
        }

        scratch.NearHeldTicks += Stopwatch.GetTimestamp() - heldStart;

        var scan = session.VisibleScratch;
        scan.Clear();
        scratch.Dist2.Clear();
        var cellStart = Stopwatch.GetTimestamp();
        ScanNear(world, selfSlot, session, scratch, gen, copyIds: true);
        scratch.NearCellTicks += Stopwatch.GetTimestamp() - cellStart;

        session.StateNearCount = session.StateCount;
        var sx = world.Soa.X[selfSlot];
        var sy = world.Soa.Y[selfSlot];
        heldStart = Stopwatch.GetTimestamp();
        foreach (var id in session.Visible)
        {
            if (scratch.Stamp[id] != gen)
                continue;
            if (LeavesView(world, id, sx, sy, out var d2))
                session.PendingLeaveIds.Add(id);
            else
            {
                scan.Add(id);
                scratch.Dist2.Add(d2);
                if (session.FarOwed)
                    AppendState(world, session, id);
            }
        }

        PartitionBands(scan, scratch.Dist2, out var stampCount, out var coreCount);
        session.HeldStampCount = stampCount;
        session.HeldCoreCount = coreCount;
        scratch.NearHeldTicks += Stopwatch.GetTimestamp() - heldStart;
        scratch.Pairs += scan.Count;
        EndStamps(scratch);
        (session.Visible, session.VisibleScratch) = (scan, session.Visible);
    }

    private void ScanNear(
        World world,
        int selfSlot,
        SessionRow session,
        PortScratch scratch,
        int gen,
        bool copyIds)
    {
        var sx = world.Soa.X[selfSlot];
        var sy = world.Soa.Y[selfSlot];
        var window = SpatialGrid.NearWindow(sx, sy);
        var scan = session.VisibleScratch;
        for (var r = window.R0; r <= window.R1; r++)
        {
            for (var c = window.C0; c <= window.C1; c++)
            {
                var cell = r * SpatialGrid.GridSize + c;
                var start = world.Spatial.CellStart[cell];
                var end = start + world.Spatial.CellCounts[cell];
                for (var k = start; k < end; k++)
                {
                    var slot = world.Soa.Items[k];
                    if (slot == selfSlot)
                        continue;
                    var dx = world.Soa.GridX[k] - sx;
                    var dy = world.Soa.GridY[k] - sy;
                    var d2 = dx * dx + dy * dy;
                    if (d2 > InterestView.NearR2)
                        continue;
                    var id = world.Soa.GridId[k];
                    if (scratch.Stamp[id] != gen)
                    {
                        session.PendingInfoIds.Add(id);
                        scratch.Touched.Add(id);
                    }

                    scratch.Stamp[id] = gen + 1;
                    if (copyIds)
                    {
                        scan.Add(id);
                        scratch.Dist2.Add(d2);
                    }

                    AppendState(world, session, id);
                }
            }
        }
    }

    /// <summary>
    /// Stripe tick: full keep radius. Near and far STATE both go out. Far enter and leave
    /// are reconciled here. Called only when <c>(tick &amp; 3) == (playerId &amp; 3)</c>.
    /// </summary>
    internal void BuildInterest(World world, int selfSlot, SessionRow session, PortScratch scratch)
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
        var sx = world.Soa.X[selfSlot];
        var sy = world.Soa.Y[selfSlot];
        var window = SpatialGrid.Window(sx, sy);
        for (var r = window.R0; r <= window.R1; r++)
        {
            var top = r * SpatialGrid.CellSize;
            var bot = top + SpatialGrid.CellSize;
            var rowDy = sy < top ? top - sy : sy > bot ? sy - bot : 0f;
            if (rowDy > ProtocolConstants.KeepRadius)
                continue;
            var half = MathF.Sqrt(MathF.Max(0f, InterestView.KeepR2 - rowDy * rowDy));
            var c0 = Math.Max(window.C0, SpatialGrid.CellOf(sx - half) - 1);
            var c1 = Math.Min(window.C1, SpatialGrid.CellOf(sx + half) + 1);
            for (var c = c0; c <= c1; c++)
            {
                var cell = r * SpatialGrid.GridSize + c;
                var start = world.Spatial.CellStart[cell];
                var end = start + world.Spatial.CellCounts[cell];
                for (var k = start; k < end; k++)
                {
                    var slot = world.Soa.Items[k];
                    if (slot == selfSlot)
                        continue;
                    var id = world.Soa.GridId[k];
                    var dx = world.Soa.GridX[k] - sx;
                    var dy = world.Soa.GridY[k] - sy;
                    var d2 = dx * dx + dy * dy;
                    var wasVisible = scratch.Stamp[id] == gen;
                    if (d2 > (wasVisible ? InterestView.KeepR2 : InterestView.EnterR2))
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
            if (scratch.Dist2[n] > InterestView.NearR2)
                continue;
            AppendState(world, session, scan[n]);
            nearCount++;
        }

        for (var n = 0; n < scan.Count; n++)
        {
            if (scratch.Dist2[n] <= InterestView.NearR2)
                continue;
            AppendState(world, session, scan[n]);
        }

        session.StateNearCount = nearCount;
        if (session.StateCount > session.StateNearCount)
            session.FarOwed = true;

        PartitionBands(scan, scratch.Dist2, out var stampCount, out var coreCount);
        session.HeldStampCount = stampCount;
        session.HeldCoreCount = coreCount;

        scratch.Pairs += scan.Count;

        foreach (var id in scratch.Touched)
            scratch.Stamp[id] = 0;
        scratch.Touched.Clear();

        (session.Visible, session.VisibleScratch) = (scan, session.Visible);
    }

    private static int BeginGen(PortScratch scratch)
    {
        if (scratch.Gen > int.MaxValue - 2)
        {
            Array.Clear(scratch.Stamp);
            scratch.Gen = 2;
        }

        return scratch.Gen += 2;
    }

    private static void EndStamps(PortScratch scratch)
    {
        foreach (var id in scratch.Touched)
            scratch.Stamp[id] = 0;
        scratch.Touched.Clear();
    }

    /// <summary>
    /// Copy a keep band. The hot path is a block copy. A far repay or a dropped id
    /// walks the span once: dropped ids leave, and repay appends STATE for the rest
    /// (stamp band: only ids the near scan did not already emit).
    /// </summary>
    private void KeepBand(
        World world,
        SessionRow session,
        PortScratch scratch,
        int gen,
        ReadOnlySpan<uint> ids,
        List<uint> scan,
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
                AppendState(world, session, id);
        }
    }

    /// <summary>
    /// <paramref name="ids"/> and <paramref name="dist2"/> stay parallel.
    /// Order becomes stamp band, then the unchecked middle, then the keep edge.
    /// </summary>
    private static void PartitionBands(List<uint> ids, List<float> dist2, out int stampCount, out int coreCount)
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

    private static void Swap(Span<uint> ids, Span<float> dist, int a, int b)
    {
        if (a == b)
            return;
        (ids[a], ids[b]) = (ids[b], ids[a]);
        (dist[a], dist[b]) = (dist[b], dist[a]);
    }
}
