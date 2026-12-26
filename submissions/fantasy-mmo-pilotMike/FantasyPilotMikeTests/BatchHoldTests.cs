using FantasyPilotMike.Transport;

namespace FantasyPilotMikeTests;

/// <summary>
/// F-BatchHold: a handed-off batch stays intact across later steps. Unpublished acquires allocate nothing; Step reuses the same batch and slot.
/// </summary>
public sealed class BatchHoldTests
{
    [Test]
    public void F_BatchHold_InFlightBatch_SurvivesLaterSteps()
    {
        var ctx = new WorldTestContext();
        ctx.Welcome(sessionId: 1);
        uint tick = 2;

        var held = ctx.Step(tick++)[0];
        Assert.That(held.Datagrams, Is.Not.Empty);
        var count = held.Datagrams.Count;
        var copy = new byte[count][];
        for (var i = 0; i < count; i++)
            copy[i] = held.Datagrams[i].Span.ToArray();
        var slot = held.Datagrams[0].Buffer;

        held.HandOff();
        for (var i = 0; i < 3; i++)
            ctx.Step(tick++);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(held.Datagrams, Has.Count.EqualTo(count));
            Assert.That(held.Datagrams[0].Buffer, Is.SameAs(slot));
            for (var i = 0; i < count; i++)
                Assert.That(held.Datagrams[i].Span.ToArray(), Is.EqualTo(copy[i]));
        }

        held.Release();
        held.Release();
        var reused = ctx.Step(tick++)[0];
        Assert.That(reused, Is.SameAs(held));
        reused.HandOff();
        var other = ctx.Step(tick++)[0];
        Assert.That(other, Is.Not.SameAs(reused));
        reused.Release();

        for (var i = 0; i < 8; i++)
            ctx.Step(tick++);

        // Parallel.For allocates on each Step. The checkout must not: the same batch and MTU slot come back.
        PortBatch? steady = null;
        byte[]? steadySlot = null;
        for (var i = 0; i < 16; i++)
        {
            var batch = ctx.Step(tick++)[0];
            Assert.That(batch.Datagrams, Is.Not.Empty);
            if (steady is null)
            {
                steady = batch;
                steadySlot = batch.Datagrams[0].Buffer;
            }
            else
            {
                using (Assert.EnterMultipleScope())
                {
                    Assert.That(batch, Is.SameAs(steady));
                    Assert.That(batch.Datagrams[0].Buffer, Is.SameAs(steadySlot));
                }
            }
        }

        var pool = new PortBatchPool();
        pool.Acquire(0);
        var before = GC.GetAllocatedBytesForCurrentThread();
        for (var i = 0; i < 32; i++)
            pool.Acquire(0);
        Assert.That(GC.GetAllocatedBytesForCurrentThread() - before, Is.Zero);
    }

    [Test]
    public void F_BatchHold_PoolExhausted_GrowsWithoutClearingHeld()
    {
        var ctx = new WorldTestContext();
        ctx.Welcome(sessionId: 1);
        uint tick = 2;

        var seen = new PortBatch[PortBatchPool.PreallocatedPerPort + 1];
        seen[0] = ctx.Step(tick++)[0];
        Assert.That(seen[0].Datagrams, Is.Not.Empty);
        var copy = seen[0].Datagrams[0].Span.ToArray();
        seen[0].HandOff();

        for (var i = 1; i < seen.Length; i++)
        {
            seen[i] = ctx.Step(tick++)[0];
            seen[i].HandOff();
        }

        using (Assert.EnterMultipleScope())
        {
            Assert.That(seen.Distinct().Count(), Is.EqualTo(seen.Length));
            Assert.That(seen[0].Datagrams[0].Span.ToArray(), Is.EqualTo(copy));
        }
    }
}
