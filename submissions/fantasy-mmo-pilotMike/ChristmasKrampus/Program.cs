using System.Runtime;
using System.Runtime.InteropServices;
using ChristmasKrampus.Runtime;
using ChristmasKrampus.Simulation;
using ChristmasKrampus.Terrain;
using ChristmasKrampus.Transport;

namespace ChristmasKrampus;

/// <summary>
/// Process entry. Plain <c>Main</c>: parse the environment, load terrain, bind the 16 UDP sockets,
/// start the workers, block until SIGTERM (or SIGINT), stop the workers, exit 0. No Akka, no hosting.
/// </summary>
public static class KrampusAssembly
{
    public static int Main(string[] args)
    {
        GCSettings.LatencyMode = GCLatencyMode.SustainedLowLatency;
        var config = KrampusConfig.FromEnvironment();
        var terrain = LoadTerrain(config.TerrainPath);
        using var ports = UdpPorts.Bind(config.Port, config.RecvBufferBytes, config.SendBufferBytes);
        var (rcv, snd) = ports.BufferSizes;
        Console.WriteLine(
            $"ChristmasKrampus .NET {Environment.Version} {config} procs {Environment.ProcessorCount} "
            + $"servergc {(GCSettings.IsServerGC ? 1 : 0)} rcvbuf {rcv} sndbuf {snd}");

        using var stop = new ManualResetEventSlim(false);
        using var onTerm = PosixSignalRegistration.Create(PosixSignal.SIGTERM, ctx =>
        {
            ctx.Cancel = true;
            stop.Set();
        });
        using var onInt = PosixSignalRegistration.Create(PosixSignal.SIGINT, ctx =>
        {
            ctx.Cancel = true;
            stop.Set();
        });

        var world = new World(config, terrain, new SocketIo(ports));
        var team = new Team(world, config.Workers);
        Console.WriteLine(team.TopologyLine());
        team.Start();
        if (config.Stats)
            StatsPrinter.Start(team, stop);
        stop.Wait();
        Console.WriteLine("ChristmasKrampus stopping");
        team.Stop(TimeSpan.FromSeconds(2));
        Console.WriteLine($"ChristmasKrampus stopped after {team.TicksRun} ticks, skipped {team.Clock.Skipped}");
        return 0;
    }

    /// <summary><c>TERRAIN</c> env path, else <c>terrain.txt</c> next to the binary, else the open map.</summary>
    internal static TerrainMap? LoadTerrain(string? terrainEnv)
    {
        var terrainPath = string.IsNullOrWhiteSpace(terrainEnv)
            ? Path.Combine(AppContext.BaseDirectory, "terrain.txt")
            : terrainEnv;
        if (!File.Exists(terrainPath))
        {
            if (!string.IsNullOrWhiteSpace(terrainEnv))
                throw new FileNotFoundException($"TERRAIN file not found: {terrainPath}", terrainPath);
            Console.WriteLine("terrain open map");
            return null;
        }

        var map = TerrainMap.Parse(File.ReadAllText(terrainPath));
        var errors = TerrainValidator.Validate(map);
        if (errors.Count > 0)
            throw new InvalidOperationException(
                $"Terrain map {terrainPath} is invalid: {string.Join("; ", errors)}");
        Console.WriteLine($"terrain {terrainPath} free 0x{map.FreeMask:X} hotspot 0x{map.HotspotMask:X} legal_spawn {map.LegalSpawnCellCount}");
        return map;
    }
}
