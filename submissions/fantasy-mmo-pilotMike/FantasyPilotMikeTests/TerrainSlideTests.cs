using FantasyPilotMike.Contracts;
using FantasyPilotMike.Simulation;
using FantasyPilotMike.Terrain;

namespace FantasyPilotMikeTests;

/// <summary>F-Slide: disallowed cell slides on x, then y, then stays.</summary>
public sealed class TerrainSlideTests
{
    [Test]
    public void FullStepBlocked_SlidesOnX()
    {
        var map = Blocked((0, 1));
        var (dx, dy) = Movement.UnitDir(1f, 1f);
        const float x = 20f;
        const float y = 22f;
        var (tx, ty) = Movement.StepPos(x, y, dx, dy);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(map.Allows(tx, ty, 0), Is.False);
            Assert.That(map.Allows(tx, y, 0), Is.True);
        }


        var (actualX, actualY) = Movement.StepTerrain(x, y, dx, dy, 0, map);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(actualX, Is.EqualTo(tx));
            Assert.That(actualY, Is.EqualTo(y));
        }

    }

    [Test]
    public void XSlideBlocked_SlidesOnY()
    {
        var map = Blocked((1, 0));
        var (dx, dy) = Movement.UnitDir(1f, 1f);
        const float x = 22f;
        const float y = 20f;
        var (tx, ty) = Movement.StepPos(x, y, dx, dy);
        var size = (float)ProtocolConstants.WorldSize;
        var sy = Math.Clamp(y + dy * ProtocolConstants.StepUnits, 0f, size);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(map.Allows(tx, ty, 0), Is.False);
            Assert.That(map.Allows(tx, y, 0), Is.False);
            Assert.That(map.Allows(x, sy, 0), Is.True);
        }


        var (actualX, actualY) = Movement.StepTerrain(x, y, dx, dy, 0, map);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(actualX, Is.EqualTo(x));
            Assert.That(actualY, Is.EqualTo(sy));
        }

    }

    [Test]
    public void BothSlidesBlocked_Stays()
    {
        var map = Blocked((1, 1), (1, 0), (0, 1));
        var (dx, dy) = Movement.UnitDir(1f, 1f);
        const float x = 22f;
        const float y = 22f;
        var (tx, ty) = Movement.StepPos(x, y, dx, dy);
        var size = (float)ProtocolConstants.WorldSize;
        var sy = Math.Clamp(y + dy * ProtocolConstants.StepUnits, 0f, size);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(map.Allows(tx, ty, 0), Is.False);
            Assert.That(map.Allows(tx, y, 0), Is.False);
            Assert.That(map.Allows(x, sy, 0), Is.False);
        }


        var (actualX, actualY) = Movement.StepTerrain(x, y, dx, dy, 0, map);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(actualX, Is.EqualTo(x));
            Assert.That(actualY, Is.EqualTo(y));
        }

    }

    [Test]
    public void WorldStep_SlidesOnX()
    {
        var map = Blocked((0, 1));
        var ctx = new WorldTestContext(seed: 1, map);
        ctx.Welcome(sessionId: 1);
        Assert.That(ctx.World.TrySetPosition(1, 20f, 22f), Is.True);

        var (dx, dy) = Movement.UnitDir(1f, 1f);
        ctx.Move(sessionId: 1, moveSeq: 1, dx: 1f, dy: 1f);
        ctx.Step(2);

        Assert.That(ctx.World.TryGetSession(1, out var snap), Is.True);
        var (expectedX, expectedY) = Movement.StepTerrain(20f, 22f, dx, dy, 0, map);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(snap.X, Is.EqualTo(expectedX));
            Assert.That(snap.Y, Is.EqualTo(expectedY));
        }

        Assert.That(snap.Y, Is.EqualTo(22f));
    }

    private static TerrainMap Blocked(params (int C, int R)[] cells)
    {
        var grid = new byte[TerrainMap.CellCount];
        Array.Fill(grid, (byte)1);
        foreach (var (c, r) in cells)
            grid[r * TerrainMap.GridSize + c] = 0;
        return TerrainMap.FromCells(grid, TerrainMap.OpenFreeMask, TerrainMap.OpenFreeMask);
    }
}
