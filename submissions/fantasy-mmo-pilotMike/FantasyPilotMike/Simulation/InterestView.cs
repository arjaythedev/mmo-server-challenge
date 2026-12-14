using System.Diagnostics;
using System.Runtime.InteropServices;
using FantasyPilotMike.Contracts;

namespace FantasyPilotMike.Simulation;

/// <summary>
/// Per-observer interest: visible set, INFO/LEAVE intent, and STATE row buffers.
/// Reads SoA + spatial index; does not pack datagrams.
/// The 3×3 and 9×9 distance tests run on <see cref="DistanceScanner"/>, chosen once.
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
    }

    /// <summary>
    /// Record an id whose bytes were encoded once for this tick. Pack copies them.
    /// </summary>
    internal void AppendState(SessionRow session, uint id)
    {
        EnsureStateCapacity(session, session.StateCount + 1);
        session.StateIds[session.StateCount++] = id;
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
                    AppendState(session, id);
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
        for (var index = 0; index < session.Visible.Count; index++)
        {
            var id = session.Visible[index];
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
                    AppendState(session, id);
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
        _distance.ScanNear(this, world, selfSlot, session, scratch, gen, copyIds);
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

        if (scratch.Gen > int.MaxValue - 2)
        {
            Array.Clear(scratch.Stamp);
            scratch.Gen = 2;
        }

        var gen = scratch.Gen += 2;
        var old = session.Visible;
        for (var index = 0; index < old.Count; index++)
        {
            var id = old[index];
            scratch.Stamp[id] = gen;
        }

        var sx = world.Soa.X[selfSlot];
        var sy = world.Soa.Y[selfSlot];
        _distance.CollectKeep(world, selfSlot, sx, sy, scratch, gen, session);

        for (var index = 0; index < old.Count; index++)
        {
            var id = old[index];
            if (scratch.Stamp[id] == gen)
                session.PendingLeaveIds.Add(id);
        }

        var scan = session.VisibleScratch;
        var near = scratch.BandNearCount;
        var stampCount = near + scratch.BandStampCount;
        var coreCount = stampCount + scratch.BandMiddleCount;
        var total = coreCount + scratch.BandEdgeCount;
        FillBands(scan, scratch);

        EnsureStateCapacity(session, total);
        CollectionsMarshal.AsSpan(scan).CopyTo(session.StateIds);
        session.StateCount = total;
        session.StateNearCount = near;
        if (session.StateCount > session.StateNearCount)
            session.FarOwed = true;

        session.HeldStampCount = stampCount;
        session.HeldCoreCount = coreCount;
        scratch.Pairs += total;

        for (var index = 0; index < old.Count; index++)
        {
            var id = old[index];
            scratch.Stamp[id] = 0;
        }

        scratch.ClearBandStamps();

        (session.Visible, session.VisibleScratch) = (scan, old);
    }

    /// <summary>
    /// One contiguous visible list: near, the rest of the stamp band, the middle, the edge.
    /// That is also near-then-far STATE order, because near is a prefix of the stamp band.
    /// </summary>
    private static void FillBands(List<uint> dest, PortScratch scratch)
    {
        var total = scratch.BandNearCount + scratch.BandStampCount
            + scratch.BandMiddleCount + scratch.BandEdgeCount;
        if (dest.Capacity < total)
        {
            var cap = dest.Capacity == 0 ? 16 : dest.Capacity;
            while (cap < total)
                cap *= 2;
            dest.Capacity = cap;
        }

        CollectionsMarshal.SetCount(dest, total);
        var span = CollectionsMarshal.AsSpan(dest);
        var at = 0;
        CopyBand(scratch.BandNear.AsSpan(0, scratch.BandNearCount), span, ref at);
        CopyBand(scratch.BandStamp.AsSpan(0, scratch.BandStampCount), span, ref at);
        CopyBand(scratch.BandMiddle.AsSpan(0, scratch.BandMiddleCount), span, ref at);
        CopyBand(scratch.BandEdge.AsSpan(0, scratch.BandEdgeCount), span, ref at);
    }

    private static void CopyBand(ReadOnlySpan<uint> src, Span<uint> dest, ref int at)
    {
        src.CopyTo(dest[at..]);
        at += src.Length;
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
        for (var index = 0; index < scratch.Touched.Count; index++)
        {
            var id = scratch.Touched[index];
            scratch.Stamp[id] = 0;
        }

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
                AppendState(session, id);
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
