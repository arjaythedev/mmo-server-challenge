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
        for (var i = 0; i < world.Sessions.Count; i++)
        {
            if (world.Sessions[i].Phase != SessionPhase.Welcomed)
                continue;
            world.Soa.CellOf[i] = SpatialGrid.CellOf(world.Soa.Y[i]) * SpatialGrid.GridSize
                         + SpatialGrid.CellOf(world.Soa.X[i]);
            CellCounts[world.Soa.CellOf[i]]++;
            live++;
        }

        var acc = 0;
        for (var c = 0; c < SpatialGrid.CellCount; c++)
        {
            CellStart[c] = acc;
            acc += CellCounts[c];
            Cursor[c] = 0;
        }

        world.Soa.EnsureGridCapacity(live);

        for (var i = 0; i < world.Sessions.Count; i++)
        {
            if (world.Sessions[i].Phase != SessionPhase.Welcomed)
                continue;
            var cell = world.Soa.CellOf[i];
            var at = CellStart[cell] + Cursor[cell]++;
            world.Soa.Items[at] = i;
            world.Soa.GridX[at] = world.Soa.X[i];
            world.Soa.GridY[at] = world.Soa.Y[i];
            world.Soa.GridId[at] = world.Soa.PlayerId[i];
        }
    }
}
