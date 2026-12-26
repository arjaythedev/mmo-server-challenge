using FantasyPilotMike.World;

namespace FantasyPilotMikeTests;

public sealed class SpatialGridTests
{
    [Test]
    public void Window_InteriorObserver_SpansNineCells()
    {
        var window = SpatialGrid.Window(500f, 500f);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(window.C1 - window.C0, Is.EqualTo(8));
            Assert.That(window.R1 - window.R0, Is.EqualTo(8));
        }

    }

    [Test]
    public void Covers_Neighbor155UnitsPastTheFarCellEdge_IsInsideTheWindow()
    {
        const float origin = 549.9f;
        float neighbor = origin + 155f;
        int neighborCell = (int)(neighbor / SpatialGrid.CellSize);

        var window = SpatialGrid.Window(origin, 100f);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(window.C1, Is.GreaterThanOrEqualTo(neighborCell));
            Assert.That(SpatialGrid.Covers(origin, 100f, neighbor, 100f), Is.True);
        }

    }

    [Test]
    public void Covers_Neighbor155UnitsBeforeTheLowCellEdge_IsInsideTheWindow()
    {
        const float origin = 500.1f;
        float neighbor = origin - 155f;
        int neighborCell = (int)(neighbor / SpatialGrid.CellSize);

        var window = SpatialGrid.Window(origin, 100f);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(window.C0, Is.LessThanOrEqualTo(neighborCell));
            Assert.That(SpatialGrid.Covers(origin, 100f, neighbor, 100f), Is.True);
        }

    }

    [Test]
    public void Window_MapCorner_ClampsToTheGrid()
    {
        var window = SpatialGrid.Window(0f, 0f);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(window.C0, Is.Zero);
            Assert.That(window.R0, Is.Zero);
            Assert.That(window.C1, Is.EqualTo(SpatialGrid.CellRing));
            Assert.That(window.R1, Is.EqualTo(SpatialGrid.CellRing));
        }

    }
}
