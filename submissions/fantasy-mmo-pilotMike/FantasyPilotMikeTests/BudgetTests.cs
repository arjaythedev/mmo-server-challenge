using FantasyPilotMike.Contracts;
using FantasyPilotMike.Net;
using FantasyPilotMike.Transport;

namespace FantasyPilotMikeTests;

/// <summary>F-Budget: center observer + 2,000 swarmers stays under 100 KB/s (§6 distribution).</summary>
public sealed class BudgetTests
{
    private const int SwarmerCount = 2_000;
    private const int MeasureTicks = 20;
    private const int MaxBytesPerTick = 5_000; // 100 KB/s at 20 Hz

    [Test]
    public void F_Budget_CenterObserverUnderCap()
    {
        var ctx = new WorldTestContext(seed: 42);
        uint tick = 0;

        const uint observerSession = 1;
        ctx.Connect(observerSession);
        for (var i = 0; i < SwarmerCount; i++)
        {
            var session = (uint)(i + 2);
            ctx.Connect(session, portIndex: (int)(session % ProtocolConstants.PortCount));
        }

        ctx.Step(tick++);
        ctx.GameHello(observerSession, "Center");
        for (var i = 0; i < SwarmerCount; i++)
        {
            var session = (uint)(i + 2);
            ctx.GameHello(
                session,
                $"S{i}",
                seq: 1,
                portIndex: (int)(session % ProtocolConstants.PortCount));
        }

        ctx.Step(tick++);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.WelcomedCount, Is.EqualTo(SwarmerCount + 1));
            Assert.That(ctx.World.TrySetPosition(observerSession, 5000f, 5000f), Is.True);
        }


        // 40% clustered within radius 300 of center; rest scattered on the map.
        var clustered = (int)(SwarmerCount * 0.4);
        var rng = new Random(99);
        for (var i = 0; i < SwarmerCount; i++)
        {
            var session = (uint)(i + 2);
            float x, y;
            if (i < clustered)
            {
                var angle = rng.NextDouble() * Math.PI * 2;
                var radius = rng.NextDouble() * 300.0;
                x = 5000f + (float)(Math.Cos(angle) * radius);
                y = 5000f + (float)(Math.Sin(angle) * radius);
            }
            else
            {
                x = (float)(rng.NextDouble() * ProtocolConstants.WorldSize);
                y = (float)(rng.NextDouble() * ProtocolConstants.WorldSize);
            }

            Assert.That(ctx.World.TrySetPosition(session, x, y), Is.True);
        }

        ctx.World.TouchAll(tick);
        // Settle: INFO/visible sets stabilize after positions are applied.
        ctx.Step(tick++);
        ctx.World.TouchAll(tick);
        ctx.Step(tick++);

        long totalBytes = 0;
        for (var i = 0; i < MeasureTicks; i++)
        {
            ctx.World.TouchAll(tick);
            var batches = ctx.Step(tick++);
            totalBytes += BytesForSession(batches, observerSession);
        }

        var avgPerTick = totalBytes / (double)MeasureTicks;
        Assert.That(
            avgPerTick,
            Is.LessThanOrEqualTo(MaxBytesPerTick),
            $"avg {avgPerTick:F0} B/tick exceeds {MaxBytesPerTick}; visiblePairs={ctx.World.LastStep.VisiblePairs}");
    }

    private static long BytesForSession(PortBatch[] batches, uint sessionId)
    {
        long n = 0;
        foreach (var batch in batches)
        {
            foreach (var d in batch.Datagrams)
            {
                if (!Wire.TryParseDataHeader(d.Span, out var session, out _, out _, out _, out _, out _, out _, out _))
                    continue;
                if (session == sessionId)
                    n += d.Length;
            }
        }

        return n;
    }
}
