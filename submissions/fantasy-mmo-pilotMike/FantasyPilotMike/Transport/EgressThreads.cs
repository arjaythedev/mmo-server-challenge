using System.Diagnostics;
using System.Runtime.InteropServices;
using FantasyPilotMike.Hosting;

namespace FantasyPilotMike.Transport;

/// <summary>
/// Dedicated egress threads. Thread <c>t</c> owns ports <c>p</c> where <c>p % N == t</c> and sends
/// them in port order. The tick thread signals with <see cref="Signal"/>; nothing allocates and no
/// mailbox sits in between. <c>EGRESS_THREADS</c> = N (default 4, four threads fit the four physical
/// cores beside the simulation; 0 keeps the Akka egress actors).
/// <c>EGRESS_STAGGER_US</c> delays thread t's flush by t * that many microseconds after the tick
/// ends, so the ports do not hit the NIC in one burst.
/// </summary>
internal sealed class EgressThreads : IDisposable
{
    public static int ConfiguredThreads { get; } = ReadInt("EGRESS_THREADS", 4);
    private static int StaggerUs { get; } = ReadInt("EGRESS_STAGGER_US", 0);

    /// <summary>
    /// <c>EGRESS_NICE</c> = N (default 0 = normal priority): each egress thread runs at nice +N.
    /// Nice +10 left egress threads with 34-39% run-queue wait at the 14-15k burst while input latency
    /// rose; nice 0 cut input p95 by 60-95 ms and missed ticks roughly in half on the 4-E-core harness.
    /// Linux per-thread nice via setpriority; failure is ignored.
    /// </summary>
    private static int Nice { get; } = ReadInt("EGRESS_NICE", 0);

    [DllImport("libc", EntryPoint = "setpriority")]
    private static extern int SetPriority(int which, int who, int prio);

    [DllImport("libc", EntryPoint = "syscall")]
    private static extern long Syscall(long number);

    /// <summary>The running instance, set by <see cref="Start"/>; null while actors do the sending.</summary>
    public static EgressThreads? Active { get; private set; }

    private readonly EgressPort[] _ports;
    private readonly Worker[] _workers;

    private EgressThreads(TickTelemetry telemetry, PortBatchPool pool, int portCount, int threads)
    {
        _ports = new EgressPort[portCount];
        for (var p = 0; p < portCount; p++)
            _ports[p] = new EgressPort(telemetry, pool, p);

        _workers = new Worker[threads];
        for (var t = 0; t < threads; t++)
        {
            var worker = new Worker(this, t, threads, portCount);
            _workers[t] = worker;
        }
    }

    public static EgressThreads? Start(TickTelemetry telemetry, PortBatchPool pool, int portCount)
    {
        if (ConfiguredThreads <= 0 || !OperatingSystem.IsLinux())
            return null;

        var threads = Math.Min(ConfiguredThreads, portCount);
        var instance = new EgressThreads(telemetry, pool, portCount, threads);
        Active = instance;
        foreach (var worker in instance._workers)
            worker.Begin();
        Console.WriteLine($"egress threads={threads} stagger_us={StaggerUs} nice={Nice}");
        return instance;
    }

    public EgressPort Port(int port) => _ports[port];

    /// <summary>Tick thread. The port's flush is armed; wake its owner.</summary>
    public void Signal(int port) => _workers[port % _workers.Length].Wake(port);

    public void Dispose()
    {
        foreach (var worker in _workers)
            worker.Stop();
    }

    private static int ReadInt(string name, int fallback) =>
        int.TryParse(Environment.GetEnvironmentVariable(name), out var v) && v >= 0 ? v : fallback;

    private sealed class Worker
    {
        private readonly EgressThreads _owner;
        private readonly int _index;
        private readonly int _stride;
        private readonly int _portCount;
        private readonly SemaphoreSlim _wake = new(0);
        private readonly Thread _thread;
        private readonly PortBatch?[] _taken = new PortBatch?[32];
        private readonly int[] _takenPort = new int[32];
        private int _mask; // bit p set: port p has a flush armed (port count <= 31)
        private volatile bool _stop;

        public Worker(EgressThreads owner, int index, int stride, int portCount)
        {
            _owner = owner;
            _index = index;
            _stride = stride;
            _portCount = portCount;
            _thread = new Thread(Run) { IsBackground = true, Name = $"egress-{index}" };
        }

        public void Begin() => _thread.Start();

        public void Wake(int port)
        {
            var bit = 1 << port;
            var before = Interlocked.Or(ref _mask, bit);
            if (before == 0)
                _wake.Release();
        }

        public void Stop()
        {
            _stop = true;
            _wake.Release();
        }

        private void Run()
        {
            if (Nice > 0 && OperatingSystem.IsLinux())
            {
                try
                {
                    SetPriority(0, (int)Syscall(186), Nice); // PRIO_PROCESS, gettid
                }
                catch (Exception)
                {
                }
            }

            while (true)
            {
                _wake.Wait();
                if (_stop)
                    return;

                var mask = Interlocked.Exchange(ref _mask, 0);
                if (mask == 0)
                    continue;

                if (StaggerUs > 0 && _index > 0)
                    SpinUntil(Stopwatch.GetTimestamp() + _index * StaggerUs * Stopwatch.Frequency / 1_000_000);

                // Take and claim every signaled port first, then send. A tick's batch is
                // claimed before the next step's ApplyClaims even while this thread is still
                // sending another port, so far STATE is never repaid for a batch about to go out.
                var taken = 0;
                for (var p = _index; p < _portCount; p += _stride)
                {
                    if ((mask & (1 << p)) == 0)
                        continue;
                    var port = _owner._ports[p];
                    port.BeginFlush();
                    if (port.TryTakeForSend() is { } batch)
                    {
                        _takenPort[taken] = p;
                        _taken[taken] = batch;
                        taken++;
                    }
                }

                for (var k = 0; k < taken; k++)
                {
                    var batch = _taken[k];
                    _taken[k] = null;
                    if (batch is not null)
                        _owner._ports[_takenPort[k]].Send(batch);
                }
            }
        }

        private static void SpinUntil(long deadline)
        {
            var spin = new SpinWait();
            while (Stopwatch.GetTimestamp() < deadline)
                spin.SpinOnce(sleep1Threshold: -1);
        }
    }
}
