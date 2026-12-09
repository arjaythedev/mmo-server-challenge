using System.Net;
using System.Threading.Channels;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Simulation;
using FantasyPilotMike.Transport;

namespace FantasyPilotMikeBenchmarks;

/// <summary>
/// Plan.md §6 disc: center observer, 40% of entities inside radius 300, rest scattered.
/// </summary>
internal static class DiscWorldSetup
{
    public static World CreateSettled(int swarmerCount, ulong seed = 42, int rngSeed = 99)
    {
        var move = PortChannels.CreateMoveLanes();
        var reliable = PortChannels.CreateReliableLanes();
        var world = new World(seed, move, reliable);
        uint tick = 0;

        const uint observer = 1;
        WriteConnect(reliable, observer, 0);
        for (var i = 0; i < swarmerCount; i++)
        {
            var session = (uint)(i + 2);
            WriteConnect(reliable, session, (int)(session % ProtocolConstants.PortCount));
        }

        world.Step(tick++);

        WriteHello(reliable, observer, "Center", 0);
        for (var i = 0; i < swarmerCount; i++)
        {
            var session = (uint)(i + 2);
            WriteHello(reliable, session, $"S{i}", (int)(session % ProtocolConstants.PortCount));
        }

        world.Step(tick++);
        world.TrySetPosition(observer, 5000f, 5000f);

        var clustered = (int)(swarmerCount * 0.4);
        var rng = new Random(rngSeed);
        for (var i = 0; i < swarmerCount; i++)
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

            world.TrySetPosition(session, x, y);
        }

        world.TouchAll(tick);
        world.Step(tick++);
        world.TouchAll(tick);
        world.Step(tick++);

        // Pay first post-join HOTSPOT body retention here. Later jumps coalesce
        // in place so World.Step steady-state stays at 0 B (M2 gate).
        world.TriggerHotspotJumpForBench();
        world.TouchAll(tick);
        world.Step(tick++);
        world.TriggerHotspotJumpForBench();
        world.TouchAll(tick);
        world.Step(tick);
        world.AckAllForBench(tick);
        return world;
    }

    /// <summary>
    /// Dense near-tier crowd (all ≤50 of center) so one observer's STATE exceeds a single datagram.
    /// </summary>
    public static World CreateNearCrowd(int nearCount, ulong seed = 7)
    {
        var world = CreateSettled(nearCount, seed, rngSeed: 7);
        const uint observer = 1;
        world.TrySetPosition(observer, 5000f, 5000f);
        var rng = new Random(7);
        for (var i = 0; i < nearCount; i++)
        {
            var session = (uint)(i + 2);
            var angle = rng.NextDouble() * Math.PI * 2;
            var radius = rng.NextDouble() * 45.0; // stay inside NearRadius (50)
            world.TrySetPosition(
                session,
                5000f + (float)(Math.Cos(angle) * radius),
                5000f + (float)(Math.Sin(angle) * radius));
        }

        uint tick = 100;
        world.TouchAll(tick);
        world.Step(tick++);
        world.TouchAll(tick);
        world.Step(tick);
        world.AckAllForBench(tick);
        return world;
    }

    /// <summary>
    /// Observer plus <paramref name="burstCount"/> targets co-located for INFO fan-out / REL_MAX chunking.
    /// </summary>
    public static World CreateInfoBurstCrowd(int burstCount, ulong seed = 11)
    {
        var world = CreateSettled(burstCount, seed, rngSeed: 11);
        const uint observer = 1;
        world.TrySetPosition(observer, 5000f, 5000f);
        for (var i = 0; i < burstCount; i++)
        {
            var session = (uint)(i + 2);
            // Slight offset so ids differ but all enter ≤50.
            world.TrySetPosition(session, 5000f + (i % 7), 5000f + (i % 5));
        }

        uint tick = 100;
        world.TouchAll(tick);
        world.Step(tick++);
        world.TouchAll(tick);
        world.Step(tick);
        world.AckAllForBench(tick);
        return world;
    }

    private static void WriteConnect(Channel<ReliableInput>[] lanes, uint session, int port)
    {
        var ep = new IPEndPoint(IPAddress.Loopback, 40_000 + (int)session);
        if (!lanes[port].Writer.TryWrite(
                new ReliableInput(session, ReliableKind.Connect, 0, 0, 0, ep, null)))
            throw new InvalidOperationException($"Connect failed for {session}");
    }

    private static void WriteHello(Channel<ReliableInput>[] lanes, uint session, string name, int port)
    {
        if (!lanes[port].Writer.TryWrite(
                new ReliableInput(session, ReliableKind.GameHello, 1, 0, 0, null, name))
            || !lanes[port].Writer.TryWrite(
                new ReliableInput(session, ReliableKind.ChunkCommit, 1, 0, 0, null, null)))
            throw new InvalidOperationException($"Hello failed for {session}");
    }
}
