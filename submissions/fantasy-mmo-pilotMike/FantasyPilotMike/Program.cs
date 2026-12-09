using FantasyPilotMike.Contracts;

var port = int.TryParse(Environment.GetEnvironmentVariable("PORT"), out var parsedPort) ? parsedPort : 7000;
var seed = ulong.TryParse(Environment.GetEnvironmentVariable("HOTSPOT_SEED"), out var parsedSeed) ? parsedSeed : 1UL;

Console.WriteLine(
    $"FantasyPilotMike .NET {Environment.Version} UDP {port}-{port + ProtocolConstants.PortCount - 1} seed {seed}");
Console.WriteLine("M0 wires Akka.Hosting, the 16 port actors, and the tick thread here.");

using var stop = new CancellationTokenSource();
Console.CancelKeyPress += (_, eventArgs) =>
{
    eventArgs.Cancel = true;
    stop.Cancel();
};

try
{
    await Task.Delay(Timeout.Infinite, stop.Token);
}
catch (OperationCanceledException)
{
}
