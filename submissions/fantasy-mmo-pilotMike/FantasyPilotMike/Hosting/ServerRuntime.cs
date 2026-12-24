using System.Diagnostics;
using Akka.Actor;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Hosting.TickSchedule;
using FantasyPilotMike.Transport;
using SimWorld = FantasyPilotMike.Simulation.World;

namespace FantasyPilotMike.Hosting;

/// <summary>Shared lanes, world, egress refs, and the dedicated tick thread.</summary>
public sealed class ServerRuntime
{
    private readonly CancellationTokenSource _clockStop = new();
    private readonly TickTelemetry _telemetry;
    private readonly LaneStats _laneStats;
    private Thread? _clockThread;
    // mac OS needed specific thread priority on the timer to keep the callbacks from getting delayed and bunched up.
    // I may need one for linux as well, but I'll test that later.
    private readonly IOsTickSchedule? _osTickSchedule;

    public ServerRuntime(SimWorld world,
        IActorRef[] ingress,
        IActorRef[] egress,
        TickTelemetry telemetry,
        LaneStats laneStats, 
        IOsTickSchedule? osTickSchedule)
    {
        World = world;
        Ingress = ingress;
        Egress = egress;
        _telemetry = telemetry;
        _laneStats = laneStats;
        _osTickSchedule = osTickSchedule;
        if (SimWorld.EarlyPublish)
        {
            world.PortReady = port => SignalEgress(port, Stopwatch.GetTimestamp());
            Console.WriteLine("early publish on");
        }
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

    /// <summary>
    /// TICK_CATCHUP=K (default 1; 0 = off, the tick index never skips): when the clock is more than K
    /// whole 50 ms intervals past the next tick's deadline, jump to the elapsed tick instead of
    /// running ticks back to back. Skipped indices show up as missed ticks on the client, so K trades
    /// a few missed ticks for no snowball. K=1 matches the top entries (skip once more than one tick late).
    /// </summary>
    private static readonly int CatchupTicks =
        int.TryParse(Environment.GetEnvironmentVariable("TICK_CATCHUP"), out var k) && k >= 0 ? k : 1;

    private long _skippedTicks;

    private void SignalEgress(int port, long enqueuedAt)
    {
        if (!World.Pool.TryArmFlush(port, enqueuedAt))
            return;
        if (EgressThreads.Active is { } threads)
            threads.Signal(port);
        else
            Egress[port].Tell(FlushSignal.Instance);
    }

    private void ClockLoop()
    {
        var token = _clockStop.Token;
        var origin = Stopwatch.GetTimestamp();
        uint tick = 0;
        
        if (_osTickSchedule is { TickScheduleApplied: false })
        {
            _osTickSchedule.ApplyTickScheduling();
        }

        while (!token.IsCancellationRequested)
        {
            var deadline = Simulation.TickSchedule.StartTimestamp(origin, tick);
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

            var stepStart = Stopwatch.GetTimestamp();
            var lateness = Math.Max(0, stepStart - deadline);
            var batches = World.Step(tick);
            var stepEnd = Stopwatch.GetTimestamp();

            var datagrams = 0;
            long bytes = 0;
            var early = SimWorld.EarlyPublish;
            for (var i = 0; i < batches.Length; i++)
            {
                if (early)
                {
                    // Already published (and signalled) by the pack task; egress may own the batch now.
                    datagrams += World.PortDatagrams[i];
                    bytes += World.PortBytes[i];
                    continue;
                }

                var batch = batches[i];
                datagrams += batch.Datagrams.Count;
                for (var d = 0; d < batch.Datagrams.Count; d++)
                    bytes += batch.Datagrams[d].Length;

                batch.Publish();
                SignalEgress(i, stepEnd);
            }

            IngressResume.Advance();

            StdoutStats.NoteStep(stepEnd - stepStart, lateness);
            _telemetry.NoteStep(
                stepEnd - stepStart,
                lateness,
                World.LastStep.DrainTicks,
                World.LastStep.GridTicks,
                World.LastStep.InterestTicks,
                World.LastStep.PackTicks,
                World.LastStep.VisiblePairs,
                World.LastStep.StateRecords,
                datagrams,
                bytes,
                World.LastStep);
            var pauses = _laneStats.ExchangeReliablePauseCount();
            _telemetry.NoteIngressPressure(
                _laneStats.ExchangeHeldPeak(),
                pauses > 0,
                _laneStats.ExchangeDroppedMove());

            tick = Simulation.TickSchedule.NextIndexAfter(
                origin,
                tick,
                Stopwatch.GetTimestamp(),
                CatchupTicks,
                out var skipped);
            if (skipped > 0)
            {
                _skippedTicks += skipped;
                StdoutStats.NoteSkipped((int)skipped);
                Console.WriteLine($"tick catch-up: skipped {skipped} ticks (total {_skippedTicks})");
            }
        }
    }
}
