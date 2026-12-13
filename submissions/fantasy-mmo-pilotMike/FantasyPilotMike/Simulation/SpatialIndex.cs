using FantasyPilotMike.World;

namespace FantasyPilotMike.Simulation;

/// <summary>Plan §7.1 spatial grid bookkeeping. Column buffers live on <see cref="HotSoA"/>.</summary>
internal sealed class SpatialIndex
{
    private readonly int[] _cellCounts = new int[SpatialGrid.CellCount];
    private readonly int[] _cellStart = new int[SpatialGrid.CellCount];
    private readonly int[] _cursor = new int[SpatialGrid.CellCount];

    internal int[] CellCounts => _cellCounts;
    internal int[] CellStart => _cellStart;
    internal int[] Cursor => _cursor;

    /// <summary>Plan §7.1. Internal for benchmarks.</summary>
    internal void RebuildGrid(World world)
    {
        Array.Clear(CellCounts);
        var live = 0;
        for (var i = 0; i < world._sessions.Count; i++)
        {
            if (world._sessions[i].Phase != SessionPhase.Welcomed)
                continue;
            world._soa.CellOf[i] = SpatialGrid.CellOf(world._soa.Y[i]) * SpatialGrid.GridSize
                         + SpatialGrid.CellOf(world._soa.X[i]);
            CellCounts[world._soa.CellOf[i]]++;
            live++;
        }

        var acc = 0;
        for (var c = 0; c < SpatialGrid.CellCount; c++)
        {
            CellStart[c] = acc;
            acc += CellCounts[c];
            Cursor[c] = 0;
        }

        world._soa.EnsureGridCapacity(live);

        for (var i = 0; i < world._sessions.Count; i++)
        {
            if (world._sessions[i].Phase != SessionPhase.Welcomed)
                continue;
            var cell = world._soa.CellOf[i];
            var at = CellStart[cell] + Cursor[cell]++;
            world._soa.Items[at] = i;
            world._soa.GridX[at] = world._soa.X[i];
            world._soa.GridY[at] = world._soa.Y[i];
            world._soa.GridId[at] = world._soa.PlayerId[i];
        }
    }
}
