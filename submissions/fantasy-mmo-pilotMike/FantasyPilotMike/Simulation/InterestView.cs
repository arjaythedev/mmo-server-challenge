using System.Diagnostics;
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
    {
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
        return dx * dx + dy * dy > InterestView.KeepR2;
    }

    /// <summary>
    /// Non-stripe tick: 50-unit walk only. Far ids already visible stay, with no STATE and no
    /// LEAVE, unless the session is gone, past 155, or a stripe's far STATE is still unclaimed.
    /// </summary>
    internal void BuildNearInterest(World world, int selfSlot, SessionRow session, PortScratch scratch)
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
        var heldStart = Stopwatch.GetTimestamp();
        foreach (var id in session.Visible)
        {
            scratch.Stamp[id] = gen;
            scratch.Touched.Add(id);
        }

        scratch.NearHeldTicks += Stopwatch.GetTimestamp() - heldStart;

        var scan = session.VisibleScratch;
        scan.Clear();
        var sx = world.Soa.X[selfSlot];
        var sy = world.Soa.Y[selfSlot];
        var window = SpatialGrid.NearWindow(sx, sy);
        var cellStart = Stopwatch.GetTimestamp();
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
                        session.PendingInfoIds.Add(id);
                    scratch.Stamp[id] = gen + 1;
                    scratch.Touched.Add(id);
                    scan.Add(id);
                    AppendState(world, session, id);
                }
            }
        }

        scratch.NearCellTicks += Stopwatch.GetTimestamp() - cellStart;

        session.StateNearCount = session.StateCount;
        heldStart = Stopwatch.GetTimestamp();
        foreach (var id in session.Visible)
        {
            if (scratch.Stamp[id] != gen)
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

        scratch.NearHeldTicks += Stopwatch.GetTimestamp() - heldStart;

        scratch.Pairs += scan.Count;

        foreach (var id in scratch.Touched)
            scratch.Stamp[id] = 0;
        scratch.Touched.Clear();

        (session.Visible, session.VisibleScratch) = (scan, session.Visible);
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

        scratch.Pairs += scan.Count;

        foreach (var id in scratch.Touched)
            scratch.Stamp[id] = 0;
        scratch.Touched.Clear();

        (session.Visible, session.VisibleScratch) = (scan, session.Visible);
    }
}
