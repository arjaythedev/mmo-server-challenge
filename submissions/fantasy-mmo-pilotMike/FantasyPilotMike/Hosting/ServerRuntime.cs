using System.Diagnostics;
using Akka.Actor;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Simulation;
using FantasyPilotMike.Transport;
using SimWorld = FantasyPilotMike.Simulation.World;

namespace FantasyPilotMike.Hosting;

/// <summary>Shared lanes, world, egress refs, and the dedicated tick thread.</summary>
public sealed class ServerRuntime
{
    private readonly CancellationTokenSource _clockStop = new();
    private Thread? _clockThread;

    public ServerRuntime(SimWorld world, IActorRef[] ingress, IActorRef[] egress)
    {
        World = world;
        Ingress = ingress;
        Egress = egress;
    }

    public SimWorld World { get; }
    public IActorRef[] Ingress { get; }
    public IActorRef[] Egress { get; }

    public void StartClock()
    {
        if (_clockThread is not null)
            return;

        _clockThread = new Thread(ClockLoop)
        {
            IsBackground = true,
            Name = "fantasy-tick",
        };
        _clockThread.Start();
    }

    public void StopClock()
    {
        _clockStop.Cancel();
        _clockThread?.Join(TimeSpan.FromSeconds(2));
    }

    private void ClockLoop()
    {
        var token = _clockStop.Token;
        var origin = Stopwatch.GetTimestamp();
        uint tick = 0;

        while (!token.IsCancellationRequested)
        {
            var deadline = TickSchedule.StartTimestamp(origin, tick);
            var now = Stopwatch.GetTimestamp();
            if (now < deadline)
            {
                var delayMs = (deadline - now) * 1000.0 / Stopwatch.Frequency;
                if (delayMs > 0)
                {
                    try
                    {
                        Thread.Sleep(TimeSpan.FromMilliseconds(Math.Min(delayMs, ProtocolConstants.TickIntervalMs)));
                    }
                    catch (ThreadInterruptedException)
                    {
                        break;
                    }

                    if (token.IsCancellationRequested)
                        break;
                    if (Stopwatch.GetTimestamp() < deadline)
                        continue;
                }
            }

            var batches = World.Step(tick);
            for (var i = 0; i < Egress.Length; i++)
                Egress[i].Tell(batches[i]);
            for (var i = 0; i < Ingress.Length; i++)
                Ingress[i].Tell(DrainCredit.Instance);

            tick = TickSchedule.NextIndex(tick);
        }
    }
}
