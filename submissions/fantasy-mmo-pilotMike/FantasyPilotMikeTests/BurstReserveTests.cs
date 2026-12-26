using FantasyPilotMike.Contracts;
using FantasyPilotMike.Net;
using FantasyPilotMike.Simulation;
using FantasyPilotMike.Transport;

namespace FantasyPilotMikeTests;

/// <summary>
/// The 13 500 join allocates full-chunk reliable bodies and then pays the same pinned
/// slots again on the next batch. Healthy ticks fill the 2 048-byte bucket and catch
/// the other batches up to the high water already paid. They do not share a slab and
/// they do not keep a multiple of that high water.
/// </summary>
public sealed class BurstReserveTests
{
    private const string LongName = "abcdefghijklmnop";

    [Test]
    public void InfoFrame_SixteenCharName_IsTheReserveFrame()
    {
        var buf = new List<byte>();
        Wire.AppendInfo(buf, 1, LongName);

        Assert.That(buf, Has.Count.EqualTo(SessionRow.InfoFrameMaxBytes));
    }

    [Test]
    public void ReserveChunkCount_IsTwoWavesOfARampStep()
    {
        var oneWave = SessionRow.ChunksPerWave(SessionRow.RampJoinPlayers, SessionRow.InfoFrameMaxBytes);

        Assert.That(oneWave, Is.EqualTo(10));
        Assert.That(SessionRow.ReliableReserveWaves * oneWave, Is.EqualTo(SessionRow.ReliableReserveChunksPerSession));
    }

    [Test]
    public void TopUp_StopsAtTarget()
    {
        var packer = new SnapshotPacker();
        var budget = SessionRow.JoinSlackBudgetBytes;

        var fit = packer.TopUpReliableReserve(0, 3, ref budget);

        var bucket = packer.Scratch[0].Buckets[PortScratch.FullChunkClass];
        using (Assert.EnterMultipleScope())
        {
            Assert.That(fit, Is.True);
            Assert.That(bucket, Has.Count.EqualTo(3));
            Assert.That(bucket[0], Has.Length.EqualTo(PortScratch.FullChunkCapacity));
            Assert.That(budget, Is.EqualTo(SessionRow.JoinSlackBudgetBytes - 3 * PortScratch.FullChunkCapacity));
        }

        var again = budget;
        Assert.That(packer.TopUpReliableReserve(0, 3, ref again), Is.True);
        Assert.That(again, Is.EqualTo(budget));
        Assert.That(bucket, Has.Count.EqualTo(3));
    }

    [Test]
    public void TopUp_BudgetShortOfOneBuffer_AddsNothing()
    {
        var packer = new SnapshotPacker();
        var budget = PortScratch.FullChunkCapacity - 1;

        var fit = packer.TopUpReliableReserve(1, 4, ref budget);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(fit, Is.False);
            Assert.That(packer.Scratch[1].Buckets[PortScratch.FullChunkClass], Is.Empty);
            Assert.That(budget, Is.EqualTo(PortScratch.FullChunkCapacity - 1));
        }
    }

    [Test]
    public void TopUp_BudgetForOneBuffer_LeavesTheTargetShort()
    {
        var packer = new SnapshotPacker();
        var budget = PortScratch.FullChunkCapacity;

        var fit = packer.TopUpReliableReserve(0, 2, ref budget);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(fit, Is.False);
            Assert.That(packer.Scratch[0].Buckets[PortScratch.FullChunkClass], Has.Count.EqualTo(1));
            Assert.That(budget, Is.Zero);
        }
    }

    [Test]
    public void ShortChunk_DoesNotTakeTheFullChunkReserve()
    {
        var packer = new SnapshotPacker();
        var budget = SessionRow.JoinSlackBudgetBytes;
        Assert.That(packer.TopUpReliableReserve(0, 2, ref budget), Is.True);
        var scratch = packer.Scratch[0];

        var small = SnapshotPacker.RentReliableBody(scratch, 40);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(small, Has.Length.EqualTo(PortScratch.CapacityFor(40)));
            Assert.That(scratch.Buckets[PortScratch.FullChunkClass], Has.Count.EqualTo(2));
            Assert.That(scratch.ReliableRentMisses, Is.Zero);
        }
    }

    [Test]
    public void FullChunk_RentsTheReserve()
    {
        var packer = new SnapshotPacker();
        var budget = SessionRow.JoinSlackBudgetBytes;
        Assert.That(packer.TopUpReliableReserve(0, 2, ref budget), Is.True);
        var scratch = packer.Scratch[0];
        scratch.ReliableRentMisses = 0;

        var first = SnapshotPacker.RentReliableBody(scratch, ProtocolConstants.ReliableGroupMaxBytes);
        var second = SnapshotPacker.RentReliableBody(scratch, ProtocolConstants.ReliableGroupMaxBytes);
        var third = SnapshotPacker.RentReliableBody(scratch, ProtocolConstants.ReliableGroupMaxBytes);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(first, Has.Length.EqualTo(PortScratch.FullChunkCapacity));
            Assert.That(second, Has.Length.EqualTo(PortScratch.FullChunkCapacity));
            Assert.That(third, Has.Length.EqualTo(PortScratch.FullChunkCapacity));
            Assert.That(scratch.Buckets[PortScratch.FullChunkClass], Is.Empty);
            Assert.That(scratch.ReliableRentMisses, Is.EqualTo(1));
        }
    }

    [Test]
    public void GrowSlots_DoesNotMoveTheTakeCursor()
    {
        var batch = new PortBatch(0);
        var budget = ProtocolConstants.DatagramMaxBytes * 4;

        Assert.That(batch.GrowSlots(4, ref budget), Is.True);

        var (first, _) = batch.TakeSlot();
        Assert.That(batch.SlotCount, Is.EqualTo(4));
        batch.Clear();
        var (again, _) = batch.TakeSlot();
        Assert.That(again, Is.SameAs(first));

        batch.Clear();
        for (var i = 0; i < 4; i++)
            batch.TakeSlot();
        batch.TakeSlot();
        Assert.That(batch.SlotCount, Is.EqualTo(5));
        Assert.That(budget, Is.Zero);
    }

    [Test]
    public void Equalize_StopsAtExistingHighWater()
    {
        var pool = new PortBatchPool();
        var acquired = pool.Acquire(0);
        for (var i = 0; i < 4; i++)
            acquired.TakeSlot();
        Assert.That(pool.BatchSlotCount(0, 2), Is.EqualTo(4));

        var budget = 10_000_000;
        var cursor = 0;
        pool.EqualizeSlots(ref budget, ref cursor);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(pool.BatchCount(0), Is.EqualTo(PortBatchPool.PreallocatedPerPort));
            for (var i = 0; i < PortBatchPool.PreallocatedPerPort; i++)
                Assert.That(pool.BatchSlotCount(0, i), Is.EqualTo(4));
            Assert.That(budget, Is.EqualTo(10_000_000 - 8 * ProtocolConstants.DatagramMaxBytes));
            Assert.That(cursor, Is.Zero);
        }

        var again = budget;
        pool.EqualizeSlots(ref again, ref cursor);
        Assert.That(again, Is.EqualTo(budget));
    }

    [Test]
    public void Equalize_ShortBudget_GrowsOneSlot()
    {
        var pool = new PortBatchPool();
        var acquired = pool.Acquire(0);
        for (var i = 0; i < 4; i++)
            acquired.TakeSlot();

        var budget = ProtocolConstants.DatagramMaxBytes;
        var cursor = 0;
        pool.EqualizeSlots(ref budget, ref cursor);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(pool.BatchSlotCount(0, 0), Is.EqualTo(1));
            Assert.That(pool.BatchSlotCount(0, 1), Is.EqualTo(0));
            Assert.That(pool.BatchSlotCount(0, 2), Is.EqualTo(4));
            Assert.That(budget, Is.Zero);
            Assert.That(cursor, Is.Zero);
        }
    }

    [Test]
    public void BelowJoinThreshold_DoesNotFillReliableReserve()
    {
        const int players = 40;
        var ctx = new WorldTestContext();
        uint tick = 0;
        WelcomeCluster(ctx, players, ref tick);
        for (var n = 0; n < 8; n++)
            ctx.Step(tick++);

        Assert.That(FullChunkBuffers(ctx.World, 0), Is.Zero);
    }

    [Test]
    public void JoinedCrowd_FillsBodiesThenRentsTheInfoWave()
    {
        // This fixture covers the legacy pinned-slot equalisation path. The production train
        // path uses one contiguous buffer per port and allocates no slots.
        var previousTrainSend = SnapshotPacker.TrainSend;
        var previousJoinReserve = World.JoinReserveEnabled;
        SnapshotPacker.TrainSend = false;
        World.JoinReserveEnabled = true;
        try
        {
            const int players = 280;
            const int wave = 43;
            var ctx = new WorldTestContext();
            uint tick = 0;
            WelcomeCluster(ctx, players, ref tick);

            var target = players * SessionRow.ReliableReserveChunksPerSession;
            var filled = false;
            for (var n = 0; n < 80 && !filled; n++)
            {
                ctx.Step(tick++);
                filled = FullChunkBuffers(ctx.World, 0) >= target;
            }

            Assert.That(filled, Is.True);
            var equal = false;
            for (var n = 0; n < 24 && !equal; n++)
            {
                ctx.Step(tick++);
                equal = SlotsEqual(ctx.World, 0);
            }

            Assert.That(equal, Is.True);
            var fullBodies = CountFullBodies(ctx.World);

            var misses = 0;
            var reliable = 0;
            for (var i = 0; i < wave; i++)
                ctx.Connect((uint)(players + i));
            Note(ctx, ref tick, ref misses, ref reliable);
            for (var i = 0; i < wave; i++)
                ctx.GameHello((uint)(players + i), LongName);
            Note(ctx, ref tick, ref misses, ref reliable);
            for (var i = 0; i < wave; i++)
                Assert.That(ctx.World.TrySetPosition((uint)(players + i), 5000f, 5000f), Is.True);
            Note(ctx, ref tick, ref misses, ref reliable);

            using (Assert.EnterMultipleScope())
            {
                Assert.That(misses, Is.Zero);
                Assert.That(reliable, Is.GreaterThan(200_000));
                Assert.That(CountFullBodies(ctx.World), Is.GreaterThan(fullBodies));
                Assert.That(FullChunkBuffers(ctx.World, 1), Is.Zero);
            }
        }
        finally
        {
            SnapshotPacker.TrainSend = previousTrainSend;
            World.JoinReserveEnabled = previousJoinReserve;
        }
    }

    private static void WelcomeCluster(WorldTestContext ctx, int players, ref uint tick)
    {
        for (var i = 0; i < players; i++)
            ctx.Connect((uint)i);
        ctx.Step(tick++);
        for (var i = 0; i < players; i++)
            ctx.GameHello((uint)i, LongName);
        ctx.Step(tick++);
        for (var i = 0; i < players; i++)
            ctx.Ack((uint)i, ack: 2);
        ctx.Step(tick++);
        for (var i = 0; i < players; i++)
            Assert.That(ctx.World.TrySetPosition((uint)i, 5000f, 5000f), Is.True);
    }

    private static void Note(WorldTestContext ctx, ref uint tick, ref int misses, ref int reliable)
    {
        ctx.Step(tick++);
        for (var port = 0; port < ProtocolConstants.PortCount; port++)
            misses += ctx.World.Packer.Scratch[port].ReliableRentMisses;
        reliable += ctx.World.Stats.ReliableBytes;
    }

    private static int FullChunkBuffers(World world, int port) =>
        world.Packer.Scratch[port].Buckets[PortScratch.FullChunkClass].Count;

    private static int CountFullBodies(World world)
    {
        var n = 0;
        for (var i = 0; i < world.Sessions.Count; i++)
        {
            var row = world.Sessions[i];
            for (var j = row.OutboundHead; j < row.Outbound.Count; j++)
            {
                if (row.Outbound[j].Body is { Length: var len } && len == PortScratch.FullChunkCapacity)
                    n++;
            }
        }

        return n;
    }

    private static bool SlotsEqual(World world, int port)
    {
        var pool = world.Pool;
        if (pool.BatchCount(port) != PortBatchPool.PreallocatedPerPort)
            return false;
        var slots = pool.BatchSlotCount(port, 0);
        if (slots <= 0)
            return false;
        for (var i = 1; i < PortBatchPool.PreallocatedPerPort; i++)
        {
            if (pool.BatchSlotCount(port, i) != slots)
                return false;
        }

        return true;
    }
}
