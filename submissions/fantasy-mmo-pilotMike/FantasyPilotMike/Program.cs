using System.Threading.Channels;
using Akka.Actor;
using Akka.Hosting;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Hosting;
using FantasyPilotMike.Transport;
using TickTelemetry = FantasyPilotMike.Hosting.TickTelemetry;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using OpenTelemetry.Metrics;
using SimWorld = FantasyPilotMike.Simulation.World;

var port = int.TryParse(Environment.GetEnvironmentVariable("PORT"), out var parsedPort) ? parsedPort : 7000;
var seed = ulong.TryParse(Environment.GetEnvironmentVariable("HOTSPOT_SEED"), out var parsedSeed) ? parsedSeed : 1UL;

Console.WriteLine(
    $"FantasyPilotMike .NET {Environment.Version} UDP {port}-{port + ProtocolConstants.PortCount - 1} seed {seed}");

var moveLanes = PortChannels.CreateMoveLanes();
var reliableLanes = PortChannels.CreateReliableLanes();
var laneStats = new LaneStats();
var telemetry = new TickTelemetry();
var world = new SimWorld(seed, moveLanes, reliableLanes);
var cookies = new CookieJar();

var builder = Host.CreateApplicationBuilder(args);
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
    akka.WithActors((system, _) =>
    {
        var ingress = new IActorRef[ProtocolConstants.PortCount];
        var egress = new IActorRef[ProtocolConstants.PortCount];

        for (var i = 0; i < ProtocolConstants.PortCount; i++)
        {
            egress[i] = system.ActorOf(EgressActor.Props(telemetry), $"egress-{i}");
            ingress[i] = system.ActorOf(
                IngressActor.Props(i, port + i, cookies, moveLanes[i], reliableLanes[i], laneStats, egress[i]),
                $"ingress-{i}");
        }

        runtime = new ServerRuntime(world, ingress, egress, telemetry, laneStats);
        runtime.StartClock();
    });
});

using var host = builder.Build();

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
