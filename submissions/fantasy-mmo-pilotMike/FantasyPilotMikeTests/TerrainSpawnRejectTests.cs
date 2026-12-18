using FantasyPilotMike.Contracts;
using FantasyPilotMike.Simulation;
using FantasyPilotMike.Terrain;

namespace FantasyPilotMikeTests;

/// <summary>F-SpawnReject: precomputed legal-spawn mask and 525-unit reject in DrawUniformSpawn.</summary>
public sealed class TerrainSpawnRejectTests
{
    private const double SpawnRejectRadius = 525;

    [Test]
    public void LayeredValley_LegalSpawnMaskIsTownFloorAndOutsideHotspotReject()
    {
        var (map, _) = TerrainMap.CreateLayeredValley();
        var legal = new List<(int Column, int Row)>();
        var hotspots = new List<(int Column, int Row)>();
        for (var i = 0; i < TerrainMap.CellCount; i++)
        {
            var mask = map.CellAt(i);
            var r = i / TerrainMap.GridSize;
            var c = i % TerrainMap.GridSize;
            var allowsLayer0 = (mask & 1) != 0;
            using (Assert.EnterMultipleScope())
            {
                Assert.That(map.AllowsSpawnCell(c, r), Is.EqualTo(allowsLayer0));
            }

            if (allowsLayer0)
            {
                legal.Add((c, r));
                var centerX = (float)((c + 0.5) * TerrainMap.CellUnits);
                var centerY = (float)((r + 0.5) * TerrainMap.CellUnits);
                Assert.That(map.AllowsSpawn(centerX, centerY), Is.True);
            }

            if ((mask & map.HotspotMask) != 0)
                hotspots.Add((c, r));
        }

        var minimumSquared = MinimumSquareDistanceSquared(legal, hotspots);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(map.HasLegalSpawn, Is.True);
            Assert.That(map.LegalSpawnCellCount, Is.EqualTo(1_468));
            Assert.That(legal, Has.Count.EqualTo(map.LegalSpawnCellCount));
            Assert.That(hotspots, Is.Not.Empty);
            Assert.That(Math.Sqrt(minimumSquared), Is.GreaterThan(SpawnRejectRadius));
            Assert.That(Math.Sqrt(minimumSquared), Is.EqualTo(25 * Math.Sqrt(442)).Within(1e-9));
        }
    }

    [Test]
    public void ParsedLayeredValley_HasSameMaskAndRejectsMatches()
    {
        var (original, _) = TerrainMap.CreateLayeredValley();
        var parsed = TerrainMap.Parse(original.ToFileText());
        var firstMismatch = -1;
        for (var i = 0; i < TerrainMap.CellCount; i++)
        {
            var r = i / TerrainMap.GridSize;
            var c = i % TerrainMap.GridSize;
            if (parsed.AllowsSpawnCell(c, r) != original.AllowsSpawnCell(c, r))
            {
                firstMismatch = i;
                break;
            }
        }

        using (Assert.EnterMultipleScope())
        {
            Assert.That(firstMismatch, Is.EqualTo(-1));
            Assert.That(parsed.HasLegalSpawn, Is.True);
            Assert.That(parsed.LegalSpawnCellCount, Is.EqualTo(1_468));
            Assert.That(parsed.LegalSpawnCellCount, Is.EqualTo(original.LegalSpawnCellCount));
            Assert.That(parsed.FreeMask, Is.EqualTo(original.FreeMask));
            Assert.That(parsed.HotspotMask, Is.EqualTo(original.HotspotMask));
        }
    }

    [Test]
    public void SpawnReject_Exact525Rejects_AndBeyondAccepts()
    {
        var cells = new byte[TerrainMap.CellCount];
        Array.Fill(cells, (byte)2);
        cells[150 * TerrainMap.GridSize + 150] = 6; // hotspot cell (column 150, row 150)
        cells[150 * TerrainMap.GridSize + 172] = 3; // 22 columns away -> cell-square gap 525
        cells[150 * TerrainMap.GridSize + 173] = 3; // 23 columns away -> cell-square gap 550
        cells[172 * TerrainMap.GridSize + 150] = 3; // 22 rows away -> cell-square gap 525
        cells[166 * TerrainMap.GridSize + 165] = 3; // gx=14, gy=15 -> 421 <= 441
        cells[166 * TerrainMap.GridSize + 166] = 3; // gx=15, gy=15 -> 450 > 441
        var map = TerrainMap.FromCells(cells, freeMask: 7, hotspotMask: 4);
        var acceptedX = (float)((173 + 0.5) * TerrainMap.CellUnits);
        var acceptedY = (float)((150 + 0.5) * TerrainMap.CellUnits);
        var rejectedX = (float)((172 + 0.5) * TerrainMap.CellUnits);
        var rejectedY = (float)((150 + 0.5) * TerrainMap.CellUnits);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(map.HasLegalSpawn, Is.True);
            Assert.That(map.LegalSpawnCellCount, Is.EqualTo(2));
            Assert.That(map.AllowsSpawnCell(150, 150), Is.False);
            Assert.That(map.AllowsSpawnCell(172, 150), Is.False);
            Assert.That(map.AllowsSpawnCell(173, 150), Is.True);
            Assert.That(map.AllowsSpawnCell(150, 172), Is.False);
            Assert.That(map.AllowsSpawnCell(165, 166), Is.False);
            Assert.That(map.AllowsSpawnCell(166, 166), Is.True);
            Assert.That(map.AllowsSpawn(rejectedX, rejectedY), Is.False);
            Assert.That(map.AllowsSpawn(acceptedX, acceptedY), Is.True);
        }
    }

    [Test]
    public void LayeredValley_WelcomeLandsOnLegalSpawnCellAfterRedraw()
    {
        var (map, _) = TerrainMap.CreateLayeredValley();
        var first = FirstDraw(seed: 1);
        Assert.That(
            map.AllowsSpawn(first.X, first.Y),
            Is.False,
            "seed 1 first draw should be rejected so the welcome proves redraw.");

        var ctx = new WorldTestContext(seed: 1, map);
        ctx.Welcome(sessionId: 1);

        SessionSnapshot snap;
        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.TryGetSession(1, out snap), Is.True);
            Assert.That(map.AllowsSpawn(snap.X, snap.Y), Is.True);
            Assert.That(map.Allows(snap.X, snap.Y, 0), Is.True);
            Assert.That(snap.X != first.X || snap.Y != first.Y, Is.True);
        }

        Assert.That(DistanceToNearestHotspotCellSquared(map, snap.X, snap.Y), Is.GreaterThan(SpawnRejectRadius * SpawnRejectRadius));
    }

    [Test]
    public void LayeredValley_ManyWelcomesAllLandOnLegalSpawnCells()
    {
        var (map, _) = TerrainMap.CreateLayeredValley();
        var ctx = new WorldTestContext(seed: 1, map);
        const uint sessions = 24;
        for (uint id = 1; id <= sessions; id++)
            ctx.Connect(id);
        ctx.Step(0);
        for (uint id = 1; id <= sessions; id++)
            ctx.GameHello(id, $"P{id}");
        ctx.Step(1);

        for (uint id = 1; id <= sessions; id++)
        {
            SessionSnapshot snap;
            using (Assert.EnterMultipleScope())
            {
                Assert.That(ctx.World.TryGetSession(id, out snap), Is.True);
                Assert.That(map.AllowsSpawn(snap.X, snap.Y), Is.True);
                Assert.That(
                    DistanceToNearestHotspotCellSquared(map, snap.X, snap.Y),
                    Is.GreaterThan(SpawnRejectRadius * SpawnRejectRadius));
            }
        }
    }

    [Test]
    public void LegacyMaps_HaveEmptyLegalSpawnMask_AndFallBackToLayer0()
    {
        var (valley, _) = TerrainMap.CreateValley();
        var density = TerrainMap.CreateDensity();
        using (Assert.EnterMultipleScope())
        {
            Assert.That(valley.HasLegalSpawn, Is.False);
            Assert.That(valley.LegalSpawnCellCount, Is.Zero);
            Assert.That(density.HasLegalSpawn, Is.False);
            Assert.That(density.LegalSpawnCellCount, Is.Zero);
        }

        var ctx = new WorldTestContext(seed: 1, valley);
        ctx.Welcome(sessionId: 1);
        SessionSnapshot snap;
        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.TryGetSession(1, out snap), Is.True);
            Assert.That(valley.Allows(snap.X, snap.Y, 0), Is.True);
        }
    }

    private static double MinimumSquareDistanceSquared(
        List<(int Column, int Row)> from,
        List<(int Column, int Row)> to)
    {
        var min = double.MaxValue;
        foreach (var a in from)
        {
            foreach (var b in to)
            {
                var dx = Math.Max(0, Math.Abs(a.Column - b.Column) - 1) * TerrainMap.CellUnits;
                var dy = Math.Max(0, Math.Abs(a.Row - b.Row) - 1) * TerrainMap.CellUnits;
                var distanceSquared = (double)dx * dx + (double)dy * dy;
                if (distanceSquared < min)
                    min = distanceSquared;
            }
        }

        return min;
    }

    private static double DistanceToNearestHotspotCellSquared(TerrainMap map, float x, float y)
    {
        var column = TerrainMap.ColumnF32(x);
        var row = TerrainMap.RowF32(y);
        var min = double.MaxValue;
        for (var i = 0; i < TerrainMap.CellCount; i++)
        {
            if ((map.CellAt(i) & map.HotspotMask) == 0)
                continue;
            var hc = i % TerrainMap.GridSize;
            var hr = i / TerrainMap.GridSize;
            var dx = Math.Max(0, Math.Abs(column - hc) - 1) * TerrainMap.CellUnits;
            var dy = Math.Max(0, Math.Abs(row - hr) - 1) * TerrainMap.CellUnits;
            var distanceSquared = (double)dx * dx + (double)dy * dy;
            if (distanceSquared < min)
                min = distanceSquared;
        }

        return min;
    }

    private static (float X, float Y) FirstDraw(ulong seed)
    {
        var rng = new SplitMix64(seed ^ World.SpawnSeedXor);
        var size = (float)ProtocolConstants.WorldSize;
        var u = rng.NextF64();
        var v = rng.NextF64();
        return (
            Math.Clamp((float)(u * size), 0f, size),
            Math.Clamp((float)(v * size), 0f, size));
    }
}
