using FantasyPilotMike.Simulation;

namespace FantasyPilotMikeTests;

/// <summary>
/// Join slack is reserved before a cohort arrives. Sparse views stay small, a full
/// buffer waits for budget, and a real step pays the slack without changing who is visible.
/// </summary>
public sealed class SessionHeadroomTests
{
    [Test]
    public void SparseCount_DoesNotReserve()
    {
        var ids = new List<ushort>(SessionRow.JoinSlackMinCount);
        for (var i = 0; i < SessionRow.JoinSlackMinCount - 1; i++)
            ids.Add((ushort)i);
        var budget = SessionRow.JoinSlackBudgetBytes;

        var fit = SessionRow.TryReserve(ids, ids.Count, ref budget);

        Assert.That(fit, Is.True);
        Assert.That(ids.Capacity, Is.EqualTo(SessionRow.JoinSlackMinCount));
        Assert.That(budget, Is.EqualTo(SessionRow.JoinSlackBudgetBytes));
    }

    [Test]
    public void WithinOneJoinOfCapacity_DoublesAndSpendsTheNewBuffer()
    {
        const int capacity = 4096;
        var ids = new List<ushort>(capacity);
        var count = capacity - SessionRow.JoinSlack + 1;
        for (var i = 0; i < count; i++)
            ids.Add((ushort)i);
        var budget = SessionRow.JoinSlackBudgetBytes;

        var fit = SessionRow.TryReserve(ids, count, ref budget);

        Assert.That(fit, Is.True);
        Assert.That(ids.Capacity, Is.EqualTo(capacity * 2));
        Assert.That(ids.Count, Is.EqualTo(count));
        Assert.That(budget, Is.EqualTo(SessionRow.JoinSlackBudgetBytes - capacity * 2 * sizeof(ushort)));
    }

    [Test]
    public void SlackAlreadyPresent_LeavesTheBuffer()
    {
        const int capacity = 4096;
        var count = capacity - SessionRow.JoinSlack;
        var ids = new List<ushort>(capacity);
        var budget = 64;

        var fit = SessionRow.TryReserve(ids, count, ref budget);

        Assert.That(fit, Is.True);
        Assert.That(ids.Capacity, Is.EqualTo(capacity));
        Assert.That(budget, Is.EqualTo(64));
    }

    [Test]
    public void BudgetShorterThanTheNewBuffer_DoesNotGrow()
    {
        const int capacity = 4096;
        var ids = new List<ushort>(capacity);
        var count = capacity - SessionRow.JoinSlack + 1;
        var budget = 64;

        var fit = SessionRow.TryReserve(ids, count, ref budget);

        Assert.That(fit, Is.False);
        Assert.That(ids.Capacity, Is.EqualTo(capacity));
        Assert.That(budget, Is.EqualTo(64));
    }

    [Test]
    public void StateIds_UseTheSameSlack()
    {
        var ids = new ushort[4096];
        var count = ids.Length - SessionRow.JoinSlack + 1;
        var budget = SessionRow.JoinSlackBudgetBytes;

        var fit = SessionRow.TryReserveState(ref ids, count, ref budget);

        Assert.That(fit, Is.True);
        Assert.That(ids.Length, Is.EqualTo(8192));
        Assert.That(budget, Is.EqualTo(SessionRow.JoinSlackBudgetBytes - 8192 * sizeof(ushort)));
    }

    [Test]
    public void ClusteredStep_ReservesSlackWithoutDroppingNeighbors()
    {
        var previous = World.JoinReserveEnabled;
        World.JoinReserveEnabled = true;
        try
        {
            const int players = 280;
            var ctx = new WorldTestContext();
            uint tick = 0;
            for (var i = 0; i < players; i++)
                ctx.Connect((uint)i);
            ctx.Step(tick++);
            for (var i = 0; i < players; i++)
                ctx.GameHello((uint)i, "P" + i);
            ctx.Step(tick++);
            for (var i = 0; i < players; i++)
                ctx.Ack((uint)i, ack: 2);
            ctx.Step(tick++);

            for (var i = 0; i < players; i++)
                Assert.That(ctx.World.TrySetPosition((uint)i, 5000f, 5000f), Is.True);

            var reserved = false;
            for (var n = 0; n < 40 && !reserved; n++)
            {
                ctx.Step(tick++);
                reserved = true;
                for (var i = 0; i < ctx.World.Sessions.Count; i++)
                {
                    var row = ctx.World.Sessions[i];
                    if (row.Phase != SessionPhase.Welcomed || row.Visible.Count < SessionRow.JoinSlackMinCount)
                        continue;
                    var need = row.Visible.Count + SessionRow.JoinSlack;
                    if (row.Visible.Capacity < need
                        || row.VisibleScratch.Capacity < need
                        || row.StateGrid.Length < need)
                        reserved = false;
                }
            }

            Assert.That(reserved, Is.True);
            Assert.That(ctx.World.TryGetVisible(0, out var visible), Is.True);
            Assert.That(visible, Has.Count.EqualTo(players - 1));
        }
        finally
        {
            World.JoinReserveEnabled = previous;
        }
    }

    [Test]
    public void Pair_DoesNotReserveJoinSlack()
    {
        var ctx = new WorldTestContext();
        uint tick = 0;
        ctx.Connect(1);
        ctx.Connect(2);
        ctx.Step(tick++);
        ctx.GameHello(1, "A");
        ctx.GameHello(2, "B");
        ctx.Step(tick++);
        ctx.Ack(1, ack: 2);
        ctx.Ack(2, ack: 2);
        ctx.Step(tick++);
        Assert.That(ctx.World.TrySetPosition(1, 5000f, 5000f), Is.True);
        Assert.That(ctx.World.TrySetPosition(2, 5010f, 5000f), Is.True);

        for (var n = 0; n < 5; n++)
            ctx.Step(tick++);

        var row = ctx.World.Sessions[0];
        Assert.That(row.Visible.Count, Is.LessThan(SessionRow.JoinSlackMinCount));
        Assert.That(row.Visible.Capacity, Is.LessThan(SessionRow.JoinSlack));
        Assert.That(row.StateGrid.Length, Is.LessThan(SessionRow.JoinSlack));
    }
}
