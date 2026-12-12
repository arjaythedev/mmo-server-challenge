using System.Diagnostics;
using System.Runtime.InteropServices;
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
    private readonly TickTelemetry _telemetry;
    private readonly LaneStats _laneStats;
    private Thread? _clockThread;

    public ServerRuntime(
        SimWorld world,
        IActorRef[] ingress,
        IActorRef[] egress,
        TickTelemetry telemetry,
        LaneStats laneStats)
    {
        World = world;
        Ingress = ingress;
        Egress = egress;
        _telemetry = telemetry;
        _laneStats = laneStats;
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

    private int _tickSchedulingApplied;
    private int _tickSchedulingLogged;

    private void ClockLoop()
    {
        var token = _clockStop.Token;
        var origin = Stopwatch.GetTimestamp();
        uint tick = 0;

        while (!token.IsCancellationRequested)
        {
            if (OperatingSystem.IsMacOS() && _tickSchedulingApplied == 0)
                ApplyTickScheduling();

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

            var stepStart = Stopwatch.GetTimestamp();
            var lateness = Math.Max(0, stepStart - deadline);
            var batches = World.Step(tick);
            var stepEnd = Stopwatch.GetTimestamp();

            var datagrams = 0;
            long bytes = 0;
            for (var i = 0; i < batches.Length; i++)
            {
                var batch = batches[i];
                datagrams += batch.Datagrams.Count;
                for (var d = 0; d < batch.Datagrams.Count; d++)
                    bytes += batch.Datagrams[d].Length;
                batch.Publish();
                if (World.Pool.TryArmFlush(i, stepEnd))
                    Egress[i].Tell(FlushSignal.Instance);
            }

            for (var i = 0; i < Ingress.Length; i++)
                Ingress[i].Tell(DrainCredit.Instance);

            _telemetry.NoteStep(
                stepEnd - stepStart,
                lateness,
                World.LastDrainTicks,
                World.LastGridTicks,
                World.LastInterestTicks,
                World.LastPackTicks,
                World.VisiblePairsThisTick,
                World.StateRecordsThisTick,
                datagrams,
                bytes);
            var pauses = _laneStats.ExchangeReliablePauseCount();
            _telemetry.NoteIngressPressure(
                _laneStats.ExchangeHeldPeak(),
                pauses > 0,
                _laneStats.ExchangeDroppedMove());

            tick = TickSchedule.NextIndex(tick);
        }
    }

    private const int QosClassUserInteractive = 0x21;
    private const int ThreadTimeConstraintPolicy = 2;
    private const uint ThreadTimeConstraintPolicyCount = 4;

    /// <summary>
    /// Interactive QoS does not stop timer coalescing for a background launch:
    /// <c>Sleep(50)</c> returns about 125 ms, the clock catch-up publishes two
    /// snapshots back to back, and the slot drops the one egress has not taken.
    /// A preemptible time constraint keeps that sleep on the 50 ms grid.
    /// </summary>
    private void ApplyTickScheduling()
    {
        var qos = pthread_set_qos_class_self_np(QosClassUserInteractive, 0);
        var constraint = TryApplyTimeConstraint();
        if (constraint == 0)
            _tickSchedulingApplied = 1;

        if (constraint == 0 || _tickSchedulingLogged == 0)
        {
            _tickSchedulingLogged = 1;
            Console.WriteLine($"tick scheduling qos={qos} time_constraint={constraint}");
        }
    }

    private static int TryApplyTimeConstraint()
    {
        if (mach_timebase_info(out var scale) != 0 || scale.Denom == 0)
            return -1;

        var policy = new TimeConstraintPolicy
        {
            Period = MillisecondsToAbsolute(ProtocolConstants.TickIntervalMs, scale),
            Computation = MillisecondsToAbsolute(40, scale),
            Constraint = MillisecondsToAbsolute(48, scale),
            Preemptible = 1,
        };
        return thread_policy_set(
            pthread_mach_thread_np(pthread_self()),
            ThreadTimeConstraintPolicy,
            ref policy,
            ThreadTimeConstraintPolicyCount);
    }

    private static uint MillisecondsToAbsolute(int milliseconds, MachTimebase scale) =>
        (uint)((ulong)milliseconds * 1_000_000UL * scale.Denom / scale.Numer);

    [StructLayout(LayoutKind.Sequential)]
    private struct MachTimebase
    {
        public uint Numer;
        public uint Denom;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct TimeConstraintPolicy
    {
        public uint Period;
        public uint Computation;
        public uint Constraint;
        public int Preemptible;
    }

    [DllImport("/usr/lib/libSystem.dylib", EntryPoint = "pthread_set_qos_class_self_np")]
    private static extern int pthread_set_qos_class_self_np(int qosClass, int relativePriority);

    [DllImport("/usr/lib/libSystem.dylib")]
    private static extern IntPtr pthread_self();

    [DllImport("/usr/lib/libSystem.dylib")]
    private static extern uint pthread_mach_thread_np(IntPtr thread);

    [DllImport("/usr/lib/libSystem.dylib")]
    private static extern int mach_timebase_info(out MachTimebase scale);

    [DllImport("/usr/lib/libSystem.dylib")]
    private static extern int thread_policy_set(
        uint thread,
        int flavor,
        ref TimeConstraintPolicy policy,
        uint count);
}
