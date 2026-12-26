using System.Threading.Channels;
using Akka.Actor;
using Akka.Hosting;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Hosting;
using FantasyPilotMike.Hosting.OsTickSchedule;
using FantasyPilotMike.Hosting.TickSchedule;
using FantasyPilotMike.Simulation;
using FantasyPilotMike.Terrain;
using FantasyPilotMike.Transport;
using TickTelemetry = FantasyPilotMike.Hosting.TickTelemetry;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using OpenTelemetry.Metrics;
using SimWorld = FantasyPilotMike.Simulation.World;
using Microsoft.Extensions.Configuration;


var builder = Host.CreateApplicationBuilder(args);

var configuration = new ConfigurationBuilder()
    .AddJsonFile("appsettings.json");
if (builder.Environment.IsDevelopment())
{
    configuration.AddJsonFile("appsettings.Development.json");
}
configuration.AddEnvironmentVariables();

builder.Configuration.AddConfiguration(configuration.Build());

var port = builder.Configuration.GetSection("PORT")?.Get<int>() ?? 7000;
var seed = builder.Configuration.GetSection("HOTSPOT_SEED")?.Get<ulong>() ?? 1U;
var logTickTelemetry = builder.Configuration.GetValue("Features:LogTickTelemetry", false);
if (logTickTelemetry)
    Console.SetOut(new StreamWriter(Console.OpenStandardOutput()) { AutoFlush = true });

Console.WriteLine(
    $"FantasyPilotMike .NET {Environment.Version} UDP {port}-{port + ProtocolConstants.PortCount - 1} seed {seed}");

var terrain = LoadTerrain();
var moveLanes = PortChannels.CreateMoveLanes();
var reliableLanes = PortChannels.CreateReliableLanes();
var laneStats = new LaneStats();
var telemetry = new TickTelemetry(logTickTelemetry);
var world = new SimWorld(seed, moveLanes, reliableLanes, terrain);
// Production runs do not need the per-observer histogram probes or a materialized
// OutboundDatagram view per train segment: egress sends from OutboundTrain directly and
// StdoutStats uses process counters. A telemetry-enabled diagnostic run keeps the probes.
world.CollectObserverProbes = logTickTelemetry;
world.MaterializeDatagrams = false;
TickWarmup.Run(terrain);
var cookies = new CookieJar();



builder.Services.AddSingleton(world);
builder.Services.AddSingleton(cookies);

var otlpEndpoint = Environment.GetEnvironmentVariable("OTEL_EXPORTER_OTLP_ENDPOINT");
if (!string.IsNullOrWhiteSpace(otlpEndpoint))
{
    builder.Services.AddOpenTelemetry()
        .WithMetrics(metrics => metrics
            .AddMeter(GameMetrics.MeterName)
            .AddMeter("System.Runtime")
            .AddOtlpExporter());
    Console.WriteLine($"metrics OTLP {otlpEndpoint}");
}

ServerRuntime? runtime = null;

builder.Services.AddAkka("FantasyPilotMike", (akka, _) =>
{
    akka.AddHocon(
        """
        akka.actor.egress-dispatcher {
          type = Dispatcher
          executor = fork-join-executor
          fork-join-executor {
            parallelism-min = 2
            parallelism-factor = 1.0
            parallelism-max = 8
          }
          throughput = 3
        }
        """,
        HoconAddMode.Prepend);
    akka.WithActors((system, _) =>
    {
        EgressThreads.Start(telemetry, world.Pool, ProtocolConstants.PortCount);
        StdoutStats.Start(() => world.Sessions.Count);
        var ingress = new IActorRef[ProtocolConstants.PortCount];
        var egress = new IActorRef[ProtocolConstants.PortCount];

        for (var i = 0; i < ProtocolConstants.PortCount; i++)
        {
            egress[i] = system.ActorOf(EgressActor.Props(telemetry, world.Pool, i), $"egress-{i}");
            ingress[i] = system.ActorOf(
                IngressActor.Props(i, port + i, cookies, moveLanes[i], reliableLanes[i], laneStats, egress[i]),
                $"ingress-{i}");
        }

        var tickSchedule = OperatingSystem.IsMacOS() ? new MacOsTickSchedule() : null; // may need one for linux during later stages of testing.
        if (OperatingSystem.IsLinux())
            Console.WriteLine("tick scheduling os=linux applied=false");

        runtime = new ServerRuntime(world, ingress, egress, telemetry, laneStats, tickSchedule);
        runtime.StartClock();
    });
});

using var host = builder.Build();

static TerrainMap? LoadTerrain()
{
    var terrainEnv = Environment.GetEnvironmentVariable("TERRAIN");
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
    Console.WriteLine($"terrain {terrainPath} free 0x{map.FreeMask:X} hotspot 0x{map.HotspotMask:X}");
    return map;
}

Console.CancelKeyPress += (_, eventArgs) =>
{
    eventArgs.Cancel = true;
    runtime?.StopClock();
    _ = host.StopAsync();
};

try
{
    await host.RunAsync();
}
finally
{
    runtime?.StopClock();
    telemetry.Dispose();
}
