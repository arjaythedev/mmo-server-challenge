using FantasyPilotMike.Contracts;
using FantasyPilotMike.Simulation;
using FantasyPilotMike.Terrain;

namespace FantasyPilotMikeTests;

/// <summary>F-HotspotSnap: a miss redraws; 1,000 misses snap, ties to the lower cell index.</summary>
public sealed class TerrainHotspotTests
{
    [Test]
    public void Miss_RedrawsUntilTheCellAllowsHotspot()
    {
        ulong seedUsed = 0;
        (double X, double Y) second = default;
        TerrainMap? map = null;
        for (ulong seed = 1; seed < 40; seed++)
        {
            var rng = new SplitMix64(seed);
            var first = DrawPeriod0(ref rng);
            var next = DrawPeriod0(ref rng);
            var firstCell = Cell(first);
            var nextCell = Cell(next);
            if (firstCell == nextCell)
                continue;

            var cells = new byte[TerrainMap.CellCount];
            Array.Fill(cells, (byte)2);
            cells[nextCell] = 1;
            map = TerrainMap.FromCells(cells, freeMask: 1, hotspotMask: 1);
            second = next;
            seedUsed = seed;
            break;
        }

        Assert.That(map, Is.Not.Null, "expected a seed whose first two draws land in different cells");
        var path = new HotspotPath(seedUsed, map);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(path.X, Is.EqualTo(second.X));
            Assert.That(path.Y, Is.EqualTo(second.Y));
            Assert.That(path.Period, Is.Zero);
        }

    }

    [Test]
    public void Advance_Miss_UsesTheNextAngle()
    {
        ulong seedUsed = 0;
        (double X, double Y) period0 = default;
        (double X, double Y) secondJump = default;
        TerrainMap? map = null;
        for (ulong seed = 1; seed < 40; seed++)
        {
            var rng = new SplitMix64(seed);
            var origin = DrawPeriod0(ref rng);
            var firstJump = Jump(origin, ref rng);
            var nextJump = Jump(origin, ref rng);
            var originCell = Cell(origin);
            var firstCell = Cell(firstJump);
            var nextCell = Cell(nextJump);
            if (firstCell == originCell || firstCell == nextCell)
                continue;

            var cells = new byte[TerrainMap.CellCount];
            Array.Fill(cells, (byte)1);
            cells[firstCell] = 2;
            map = TerrainMap.FromCells(cells, freeMask: 1, hotspotMask: 1);
            period0 = origin;
            secondJump = nextJump;
            seedUsed = seed;
            break;
        }

        Assert.That(map, Is.Not.Null, "expected a seed whose first jump misses a different cell");
        var path = new HotspotPath(seedUsed, map);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(path.X, Is.EqualTo(period0.X));
            Assert.That(path.Y, Is.EqualTo(period0.Y));
        }


        path.Advance();
        using (Assert.EnterMultipleScope())
        {
            Assert.That(path.Period, Is.EqualTo(1ul));
            Assert.That(path.X, Is.EqualTo(secondJump.X));
            Assert.That(path.Y, Is.EqualTo(secondJump.Y));
        }

    }

    [Test]
    public void ThousandMisses_SnapsToTheOnlyHotspotCell()
    {
        var cells = new byte[TerrainMap.CellCount];
        Array.Fill(cells, (byte)2);
        cells[0] = 1;
        var map = TerrainMap.FromCells(cells, freeMask: 1, hotspotMask: 1);

        var path = new HotspotPath(seed: 1, map);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(path.Period, Is.Zero);
            Assert.That(path.X, Is.EqualTo(12.5));
            Assert.That(path.Y, Is.EqualTo(12.5));
        }

    }

    [Test]
    public void SnapTie_PrefersLowerCellIndex()
    {
        var cells = new byte[TerrainMap.CellCount];
        cells[0] = 1;
        cells[TerrainMap.GridSize] = 1;
        var map = TerrainMap.FromCells(cells, freeMask: 1, hotspotMask: 1);

        var (x, y) = HotspotPath.SnapToNearest(12.5, 25.0, map);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(x, Is.EqualTo(12.5));
            Assert.That(y, Is.EqualTo(12.5));
        }

    }

    [Test]
    public void Snap_PicksTheNearerCell()
    {
        var cells = new byte[TerrainMap.CellCount];
        cells[0] = 1;
        cells[TerrainMap.GridSize] = 1;
        var map = TerrainMap.FromCells(cells, freeMask: 1, hotspotMask: 1);

        var (x, y) = HotspotPath.SnapToNearest(12.5, 30.0, map);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(x, Is.EqualTo(12.5));
            Assert.That(y, Is.EqualTo(37.5));
        }

    }

    private static int Cell((double X, double Y) point) =>
        TerrainMap.RowF64(point.Y) * TerrainMap.GridSize + TerrainMap.ColumnF64(point.X);

    private static (double X, double Y) DrawPeriod0(ref SplitMix64 rng)
    {
        const double lo = ProtocolConstants.HotspotMargin;
        const double span = ProtocolConstants.WorldSize - 2 * ProtocolConstants.HotspotMargin;
        var u = rng.NextF64();
        var v = rng.NextF64();
        return (lo + span * u, lo + span * v);
    }

    private static (double X, double Y) Jump((double X, double Y) origin, ref SplitMix64 rng)
    {
        const double lo = ProtocolConstants.HotspotMargin;
        const double hi = ProtocolConstants.WorldSize - ProtocolConstants.HotspotMargin;
        var angle = Math.Tau * rng.NextF64();
        return (
            Reflect(origin.X + Math.Cos(angle) * ProtocolConstants.HotspotJump, lo, hi),
            Reflect(origin.Y + Math.Sin(angle) * ProtocolConstants.HotspotJump, lo, hi));
    }

    private static double Reflect(double v, double lo, double hi)
    {
        var span = hi - lo;
        var t = (v - lo) % (2.0 * span);
        if (t < 0)
            t += 2.0 * span;
        if (t > span)
            t = 2.0 * span - t;
        return lo + t;
    }
}
