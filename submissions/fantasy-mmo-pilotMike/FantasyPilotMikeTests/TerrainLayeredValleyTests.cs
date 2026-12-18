using FantasyPilotMike.Terrain;

namespace FantasyPilotMikeTests;

/// <summary>F-SpawnFloor: ADR-016 layered valley masks, counts, gap, and trailhead reachability.</summary>
public sealed class TerrainLayeredValleyTests
{
    private const double TownX = 4600;
    private const double TownY = 5400;
    private const double TownFloorRadius = 540;
    private const double SpawnRejectRadius = 525;
    private const int ExpectedBasinCells = 6_352;
    private const int ExpectedSpawnCells = 1_468;
    private const int ExpectedHotspotCells = 2_315;
    private const int ExpectedTrailheadColumn = 183;
    private const int ExpectedTrailheadRow = 239;

    [Test]
    public void LayeredValley_ValidatesWithLayeredHeaders()
    {
        var (map, _) = TerrainMap.CreateLayeredValley();
        using (Assert.EnterMultipleScope())
        {
            Assert.That(TerrainValidator.Validate(map), Is.Empty);
            Assert.That(map.FreeMask, Is.EqualTo((byte)7));
            Assert.That(map.HotspotMask, Is.EqualTo((byte)4));
            Assert.That(map.ToFileText(), Does.StartWith("free 7\nhotspot 4\n"));
        }
    }

    [Test]
    public void LayeredValley_ClassifiesTownFloorHotspotFieldBufferCragAndTrailhead()
    {
        var (map, _) = TerrainMap.CreateLayeredValley();
        var expected = BuildExpectedMasks(out var trailheadIndex);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(
                trailheadIndex,
                Is.EqualTo(ExpectedTrailheadRow * TerrainMap.GridSize + ExpectedTrailheadColumn));
            Assert.That(map.CellAt(trailheadIndex), Is.EqualTo((byte)10));
        }

        var mismatches = new List<string>();
        for (var i = 0; i < TerrainMap.CellCount; i++)
        {
            if (map.CellAt(i) == expected[i])
                continue;
            var r = i / TerrainMap.GridSize;
            var c = i % TerrainMap.GridSize;
            mismatches.Add($"cell ({c},{r}) expected mask {expected[i]} got {map.CellAt(i)}");
            if (mismatches.Count >= 8)
                break;
        }

        Assert.That(mismatches, Is.Empty);
    }

    [Test]
    public void LayeredValley_CountsMatchPaperConstruction()
    {
        var (map, _) = TerrainMap.CreateLayeredValley();
        var spawn = 0;
        var hotspot = 0;
        var basin = 0;
        var crag = 0;
        for (var i = 0; i < TerrainMap.CellCount; i++)
        {
            var mask = map.CellAt(i);
            if ((mask & 1) != 0)
                spawn++;
            if ((mask & 4) != 0)
                hotspot++;
            if (mask == 8)
                crag++;
            else
                basin++;
        }

        using (Assert.EnterMultipleScope())
        {
            Assert.That(spawn, Is.EqualTo(ExpectedSpawnCells));
            Assert.That(hotspot, Is.EqualTo(ExpectedHotspotCells));
            Assert.That(basin, Is.EqualTo(ExpectedBasinCells));
            Assert.That(spawn, Is.Not.EqualTo(crag));
            Assert.That(spawn, Is.Not.EqualTo(basin));
            Assert.That(hotspot, Is.LessThan(basin));
        }
    }

    [Test]
    public void LayeredValley_EverySpawnCellSquareIsMoreThan525FromEveryHotspotCellSquare()
    {
        var (map, _) = TerrainMap.CreateLayeredValley();
        var spawn = new List<(int Column, int Row)>();
        var hotspot = new List<(int Column, int Row)>();
        for (var i = 0; i < TerrainMap.CellCount; i++)
        {
            var mask = map.CellAt(i);
            var r = i / TerrainMap.GridSize;
            var c = i % TerrainMap.GridSize;
            if ((mask & 1) != 0)
                spawn.Add((c, r));
            if ((mask & 4) != 0)
                hotspot.Add((c, r));
        }

        Assert.That(spawn, Is.Not.Empty);
        Assert.That(hotspot, Is.Not.Empty);

        var minSquared = double.MaxValue;
        foreach (var s in spawn)
        {
            foreach (var h in hotspot)
            {
                var dx = Math.Max(0, Math.Abs(h.Column - s.Column) - 1) * TerrainMap.CellUnits;
                var dy = Math.Max(0, Math.Abs(h.Row - s.Row) - 1) * TerrainMap.CellUnits;
                var distanceSquared = (double)dx * dx + (double)dy * dy;
                if (distanceSquared < minSquared)
                    minSquared = distanceSquared;
            }
        }

        var minimum = Math.Sqrt(minSquared);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(minimum, Is.GreaterThan(SpawnRejectRadius));
            Assert.That(minimum, Is.EqualTo(25 * Math.Sqrt(442)).Within(1e-9));
        }
    }

    [Test]
    public void LayeredValley_HasNoBlockedCellsAndNoDeadWindow()
    {
        var (map, _) = TerrainMap.CreateLayeredValley();
        var blocked = 0;
        for (var i = 0; i < TerrainMap.CellCount; i++)
        {
            if (map.CellAt(i) == 0)
                blocked++;
        }

        const int window = 10;
        var deadWindows = new List<string>();
        for (var wr = 0; wr < TerrainMap.GridSize; wr += window)
        {
            for (var wc = 0; wc < TerrainMap.GridSize; wc += window)
            {
                var open = false;
                for (var r = wr; r < wr + window && !open; r++)
                {
                    var row = r * TerrainMap.GridSize;
                    for (var c = wc; c < wc + window; c++)
                    {
                        if (map.CellAt(row + c) != 0)
                        {
                            open = true;
                            break;
                        }
                    }
                }

                if (!open)
                    deadWindows.Add($"({wc},{wr})");
            }
        }

        using (Assert.EnterMultipleScope())
        {
            Assert.That(blocked, Is.Zero);
            Assert.That(deadWindows, Is.Empty);
        }
    }

    [Test]
    public void LayeredValley_TrailheadIsReachableOnFreeLayer1AndLayer3RemainsLocked()
    {
        var (map, _) = TerrainMap.CreateLayeredValley();
        var trailhead = -1;
        var trailheadCount = 0;
        var firstTownFloor = -1;
        var firstCrag = -1;
        for (var i = 0; i < TerrainMap.CellCount; i++)
        {
            var mask = map.CellAt(i);
            if (mask == 10)
            {
                trailhead = i;
                trailheadCount++;
            }

            if (firstTownFloor < 0 && (mask & 1) != 0)
                firstTownFloor = i;
            if (firstCrag < 0 && mask == 8)
                firstCrag = i;
        }

        Assert.That(trailhead, Is.GreaterThanOrEqualTo(0));
        var trailheadColumn = trailhead % TerrainMap.GridSize;
        var trailheadRow = trailhead / TerrainMap.GridSize;
        var trailheadMask = map.CellAt(trailhead);
        var north = (trailheadRow + 1) * TerrainMap.GridSize + trailheadColumn;
        var trailheadX = (float)((trailheadColumn + 0.5) * TerrainMap.CellUnits);
        var trailheadY = (float)((trailheadRow + 0.5) * TerrainMap.CellUnits);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(trailheadCount, Is.EqualTo(1));
            Assert.That(trailheadColumn, Is.EqualTo(ExpectedTrailheadColumn));
            Assert.That(trailheadRow, Is.EqualTo(ExpectedTrailheadRow));
            Assert.That(map.CellAt(north), Is.EqualTo((byte)8));
            Assert.That(trailheadMask, Is.EqualTo((byte)10));
            Assert.That(trailheadMask & 1, Is.Zero);
            Assert.That(trailheadMask & 4, Is.Zero);
            Assert.That(map.FreeMask, Is.EqualTo((byte)7));
            Assert.That(map.FreeMask & 8, Is.Zero);
            Assert.That(map.Allows(trailheadX, trailheadY, 0), Is.False);
            Assert.That(map.Allows(trailheadX, trailheadY, 1), Is.True);
            Assert.That(map.Allows(trailheadX, trailheadY, 2), Is.False);
            Assert.That(map.Allows(trailheadX, trailheadY, 3), Is.True);
            Assert.That(map.Allows(1f, 1f, 3), Is.True);
        }

        // Walk the basin on free layer 1 from the town floor.
        var visited = new bool[TerrainMap.CellCount];
        var queue = new Queue<int>();
        visited[firstTownFloor] = true;
        queue.Enqueue(firstTownFloor);
        var reached = 0;
        while (queue.Count > 0)
        {
            var cell = queue.Dequeue();
            reached++;
            var r = cell / TerrainMap.GridSize;
            var c = cell % TerrainMap.GridSize;
            if (c > 0)
                VisitNeighbor(cell - 1);
            if (c + 1 < TerrainMap.GridSize)
                VisitNeighbor(cell + 1);
            if (r > 0)
                VisitNeighbor(cell - TerrainMap.GridSize);
            if (r + 1 < TerrainMap.GridSize)
                VisitNeighbor(cell + TerrainMap.GridSize);
        }

        var unreachedTown = 0;
        for (var i = 0; i < TerrainMap.CellCount; i++)
        {
            if ((map.CellAt(i) & 1) != 0 && !visited[i])
                unreachedTown++;
        }

        using (Assert.EnterMultipleScope())
        {
            Assert.That(visited[trailhead], Is.True);
            Assert.That(visited[firstCrag], Is.False);
            Assert.That(reached, Is.EqualTo(ExpectedBasinCells));
            Assert.That(unreachedTown, Is.Zero);
        }

        return;

        void VisitNeighbor(int neighbor)
        {
            if (visited[neighbor] || (map.CellAt(neighbor) & 2) == 0)
                return;
            visited[neighbor] = true;
            queue.Enqueue(neighbor);
        }
    }

    private static byte[] BuildExpectedMasks(out int trailheadIndex)
    {
        var expected = new byte[TerrainMap.CellCount];
        Array.Fill(expected, (byte)8);
        var basin = new bool[TerrainMap.CellCount];
        var layer0 = new List<(int Column, int Row)>();

        for (var r = 0; r < TerrainMap.GridSize; r++)
        {
            var row = r * TerrainMap.GridSize;
            for (var c = 0; c < TerrainMap.GridSize; c++)
            {
                if (!IsBasin(c, r))
                    continue;
                var index = row + c;
                basin[index] = true;
                var x = (c + 0.5) * TerrainMap.CellUnits;
                var y = (r + 0.5) * TerrainMap.CellUnits;
                if (Distance(x, y, TownX, TownY) <= TownFloorRadius)
                {
                    expected[index] = 3;
                    layer0.Add((c, r));
                }
                else
                {
                    expected[index] = 2;
                }
            }
        }

        for (var r = 0; r < TerrainMap.GridSize; r++)
        {
            var row = r * TerrainMap.GridSize;
            for (var c = 0; c < TerrainMap.GridSize; c++)
            {
                var index = row + c;
                if (expected[index] != 2)
                    continue;
                var far = true;
                foreach (var cell in layer0)
                {
                    if (SquareDistance(c, r, cell.Column, cell.Row) <= SpawnRejectRadius)
                    {
                        far = false;
                        break;
                    }
                }

                if (far)
                    expected[index] = 6;
            }
        }

        trailheadIndex = -1;
        var bestDistance = double.MaxValue;
        for (var r = 0; r < TerrainMap.GridSize; r++)
        {
            var row = r * TerrainMap.GridSize;
            for (var c = 0; c < TerrainMap.GridSize; c++)
            {
                var index = row + c;
                if (expected[index] != 2)
                    continue;
                var northCrag = r + 1 >= TerrainMap.GridSize || !basin[(r + 1) * TerrainMap.GridSize + c];
                if (!northCrag)
                    continue;
                var x = (c + 0.5) * TerrainMap.CellUnits;
                var y = (r + 0.5) * TerrainMap.CellUnits;
                var distance = Distance(x, y, TownX, TownY);
                if (distance < bestDistance
                    || (distance == bestDistance && (trailheadIndex < 0 || index < trailheadIndex)))
                {
                    bestDistance = distance;
                    trailheadIndex = index;
                }
            }
        }

        if (trailheadIndex >= 0)
            expected[trailheadIndex] = 10;
        return expected;
    }

    private static bool IsBasin(int c, int r)
    {
        var x = (c + 0.5) * TerrainMap.CellUnits;
        var y = (r + 0.5) * TerrainMap.CellUnits;
        return SdRoundedBox(x, y, 5000, 5000, 1000, 1000, 200) <= 0;
    }

    private static double SdRoundedBox(
        double x,
        double y,
        double cx,
        double cy,
        double bx,
        double by,
        double radius)
    {
        var qx = Math.Abs(x - cx) - bx + radius;
        var qy = Math.Abs(y - cy) - by + radius;
        var maxQ = Math.Max(qx, qy);
        var outside = Math.Sqrt(Math.Max(qx, 0) * Math.Max(qx, 0) + Math.Max(qy, 0) * Math.Max(qy, 0));
        return Math.Min(maxQ, 0) + outside - radius;
    }

    private static double Distance(double x1, double y1, double x2, double y2)
    {
        var dx = x1 - x2;
        var dy = y1 - y2;
        return Math.Sqrt(dx * dx + dy * dy);
    }

    private static double SquareDistance(int c1, int r1, int c2, int r2)
    {
        var dx = Math.Max(0, Math.Abs(c1 - c2) - 1) * TerrainMap.CellUnits;
        var dy = Math.Max(0, Math.Abs(r1 - r2) - 1) * TerrainMap.CellUnits;
        return Math.Sqrt((double)dx * dx + (double)dy * dy);
    }
}
