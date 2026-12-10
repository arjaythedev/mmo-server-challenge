using System.Diagnostics;
using System.Net;
using System.Threading.Channels;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Hosting;
using FantasyPilotMike.Terrain;
using FantasyPilotMike.Transport;

namespace FantasyPilotMike.Simulation;

/// <summary>
/// JIT the tick path before sockets accept play. The world is thrown away,
/// so the live world's player ids stay empty.
/// </summary>
public static class TickWarmup
{
    public const int Players = 400;
    public const int Ticks = 100;

    public static void Run(TerrainMap? terrain)
    {
        var started = Stopwatch.GetTimestamp();
        var move = PortChannels.CreateMoveLanes();
        var reliable = PortChannels.CreateReliableLanes();
        var world = new World(1, move, reliable, terrain);

        const uint observer = 1;
        WriteConnect(reliable, observer, 0);
        for (var i = 0; i < Players; i++)
        {
            var session = (uint)(i + 2);
            WriteConnect(reliable, session, (int)(session % ProtocolConstants.PortCount));
        }

        uint tick = 0;
        world.Step(tick++);

        WriteHello(reliable, observer, "Center", 0);
        for (var i = 0; i < Players; i++)
        {
            var session = (uint)(i + 2);
            WriteHello(reliable, session, $"W{i}", (int)(session % ProtocolConstants.PortCount));
        }

        world.Step(tick++);
        for (; tick < Ticks; tick++)
            world.Step(tick);

        var elapsedMs = (Stopwatch.GetTimestamp() - started) * 1000.0 / Stopwatch.Frequency;
        Console.WriteLine($"warmup {Players} players {Ticks} ticks in {elapsedMs:0} ms");
        // The throwaway world's resends share the process counters. Baseline them
        // before the live clock, so the first report is the empty world.
        GameMetrics.ResetForTests();
    }

    private static void WriteConnect(Channel<ReliableInput>[] lanes, uint session, int port)
    {
        var ep = new IPEndPoint(IPAddress.Loopback, 40_000 + (int)session);
        if (!lanes[port].Writer.TryWrite(
                new ReliableInput(session, ReliableKind.Connect, 0, 0, 0, ep, null)))
            throw new InvalidOperationException($"Warmup connect failed for {session}.");
    }

    private static void WriteHello(Channel<ReliableInput>[] lanes, uint session, string name, int port)
    {
        if (!lanes[port].Writer.TryWrite(
                new ReliableInput(session, ReliableKind.GameHello, 1, 0, 0, null, name))
            || !lanes[port].Writer.TryWrite(
                new ReliableInput(session, ReliableKind.ChunkCommit, 1, 0, 0, null, null)))
            throw new InvalidOperationException($"Warmup hello failed for {session}.");
    }
}
