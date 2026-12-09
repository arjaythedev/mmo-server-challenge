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
        world.Step(tick++);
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
                new ReliableInput(session, ReliableKind.GameHello, 1, 0, 0, null, name)))
            throw new InvalidOperationException($"Hello failed for {session}");
    }
}
