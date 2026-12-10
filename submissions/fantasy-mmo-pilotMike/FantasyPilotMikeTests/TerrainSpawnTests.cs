using FantasyPilotMike.Contracts;
using FantasyPilotMike.Simulation;
using FantasyPilotMike.Terrain;

namespace FantasyPilotMikeTests;

/// <summary>F-SpawnCell: welcome stands on layer 0. The open map keeps one uniform draw.</summary>
public sealed class TerrainSpawnTests
{
    [Test]
    public void OpenMap_FirstDrawStands()
    {
        var ctx = new WorldTestContext(seed: 1);
        ctx.Welcome(sessionId: 1);
        var expected = FirstDraw(seed: 1);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.TryGetSession(1, out var snap), Is.True);
            Assert.That(snap.X, Is.EqualTo(expected.X));
            Assert.That(snap.Y, Is.EqualTo(expected.Y));
        }

    }

    [Test]
    public void DensityMap_WelcomeAllowsLayer0()
    {
        var map = TerrainMap.CreateDensity();
        var ctx = new WorldTestContext(seed: 3, map);
        for (uint id = 1; id <= 8; id++)
            ctx.Connect(id);
        ctx.Step(0);
        for (uint id = 1; id <= 8; id++)
            ctx.GameHello(id, $"P{id}");
        ctx.Step(1);

        for (uint id = 1; id <= 8; id++)
        {
            SessionSnapshot snap;
            using (Assert.EnterMultipleScope())
            {
                Assert.That(ctx.World.TryGetSession(id, out snap), Is.True);
                Assert.That(map.Allows(snap.X, snap.Y, 0), Is.True);
            }

        }
    }

    [Test]
    public void FirstCellBlocked_Redraws()
    {
        var first = FirstDraw(seed: 1);
        var column = TerrainMap.ColumnF32(first.X);
        var row = TerrainMap.RowF32(first.Y);
        var cells = new byte[TerrainMap.CellCount];
        Array.Fill(cells, (byte)1);
        cells[row * TerrainMap.GridSize + column] = 2;
        var map = TerrainMap.FromCells(cells, freeMask: 1, hotspotMask: 1);

        var ctx = new WorldTestContext(seed: 1, map);
        ctx.Welcome(sessionId: 1);

        SessionSnapshot snap;
        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.TryGetSession(1, out snap), Is.True);
            Assert.That(map.Allows(snap.X, snap.Y, 0), Is.True);
        }

        var landed = TerrainMap.RowF32(snap.Y) * TerrainMap.GridSize + TerrainMap.ColumnF32(snap.X);
        var blocked = row * TerrainMap.GridSize + column;
        Assert.That(landed, Is.Not.EqualTo(blocked));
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
