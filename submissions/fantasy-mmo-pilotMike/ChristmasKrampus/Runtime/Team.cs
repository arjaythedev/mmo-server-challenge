using System.Diagnostics;

namespace ChristmasKrampus.Runtime;

/// <summary>
/// The worker team and the tick loop (PLAN.md §3.2). One dedicated thread per worker, no pool.
/// Per tick: P0 worker 0 sleeps to the absolute deadline and publishes the tick index (start barrier),
/// P1 each worker, barrier A, P2 on worker 0, barrier B, P3 and P4 each worker. With one worker every
/// barrier is a no-op and the loop is a plain sequential tick.
/// </summary>
public sealed class Team
{
    private readonly WorkerBarrier _start;
    private readonly WorkerBarrier _barrierA;
    private readonly WorkerBarrier _barrierB;
    private Thread[]? _threads;
    private bool _stopRequested;
    private bool _publishedStop;
    private uint _publishedTick;
    private uint _nextTick;
    private long _ticksRun;
    private long _lastTickStopwatch;

    /// <summary>A team with no network and the open map (runtime tests).</summary>
    public Team(KrampusConfig config, int workerCount)
        : this(new Simulation.World(config, null, null), workerCount)
    {
    }

    public Team(Simulation.World world, int workerCount)
    {
        World = world;
        var config = world.Config;
        Config = config;
        WorkerCount = workerCount;
        Clock = new TickClock(config.TickCatchup);
        _start = new WorkerBarrier(workerCount);
        _barrierA = new WorkerBarrier(workerCount);
        _barrierB = new WorkerBarrier(workerCount);
        Workers = new Worker[workerCount];
        for (var w = 0; w < workerCount; w++)
            Workers[w] = new Worker(this, w);
    }

    public KrampusConfig Config { get; }

    public Simulation.World World { get; }

    public int WorkerCount { get; }

    public Worker[] Workers { get; }

    public TickClock Clock { get; }

    /// <summary>Ticks executed since start.</summary>
    public long TicksRun => Interlocked.Read(ref _ticksRun);

    /// <summary>Stopwatch duration of the last tick on worker 0 (P1 start to P4 end).</summary>
    public long LastTickStopwatch => Volatile.Read(ref _lastTickStopwatch);

    /// <summary>Extra P2 work after the world's (tests only).</summary>
    public Action<uint>? Phase2 { get; set; }

    /// <summary>
    /// P2, worker 0 only, every other worker parked at barrier A: welcome the joins of every worker (worker
    /// order, then slot order), advance the hotspot, rebuild the cell-ordered grid and record table.
    /// </summary>
    public void RunPhase2(uint tick)
    {
        var highWater = 0;
        foreach (var w in Workers)
        {
            w.SpawnJoins(tick);
            if (w.SlotHighWater > highWater)
                highWater = w.SlotHighWater;
        }

        World.HighWater = highWater;
        World.AdvanceHotspot(tick);
        World.Grid.Build(World.Players, highWater);
        Phase2?.Invoke(tick);
    }

    /// <summary>Start the worker threads. Tick 0 is due now.</summary>
    public void Start()
    {
        if (_threads is not null)
            throw new InvalidOperationException("Team already started.");
        Clock.Start(Stopwatch.GetTimestamp());
        _nextTick = 0;
        var cpus = CpuAffinity.AllowedCpus();
        _threads = new Thread[WorkerCount];
        for (var w = 0; w < WorkerCount; w++)
        {
            var index = w;
            var cpu = Config.CpuMap is { Length: > 0 } map ? map[index % map.Length] : cpus[index % cpus.Length];
            _threads[w] = new Thread(() => Run(index, cpu))
            {
                IsBackground = true,
                Name = $"krampus-w{index}",
                Priority = ThreadPriority.AboveNormal,
            };
        }

        foreach (var t in _threads)
            t.Start();
    }

    /// <summary>Ask the team to stop after the current tick and join the threads.</summary>
    public void Stop(TimeSpan timeout)
    {
        Volatile.Write(ref _stopRequested, true);
        if (_threads is null)
            return;
        foreach (var t in _threads)
            t.Join(timeout);
    }

    /// <summary>Run every phase of one tick on the calling thread, workers in order. Tests and tools only.</summary>
    public void RunTickSerial(uint tick)
    {
        foreach (var w in Workers)
            w.Phase1(tick);
        RunPhase2(tick);
        foreach (var w in Workers)
            w.Phase3(tick);
        foreach (var w in Workers)
            w.Phase4(tick);
        _ticksRun++;
    }

    private void Run(int index, int cpu)
    {
        if (Config.Pin)
        {
            var pinned = CpuAffinity.PinCurrentThread(cpu);
            Console.WriteLine($"worker {index} cpu {cpu} pinned {(pinned ? 1 : 0)}");
        }

        var worker = Workers[index];
        while (true)
        {
            if (index == 0)
            {
                var due = Clock.SleepUntil(_nextTick, ref _stopRequested);
                _publishedStop = !due;
                _publishedTick = _nextTick;
            }

            _start.SignalAndWait();
            if (_publishedStop)
                break;

            var tick = _publishedTick;
            var t0 = index == 0 ? Stopwatch.GetTimestamp() : 0;
            worker.Phase1(tick);
            _barrierA.SignalAndWait();
            if (index == 0)
                RunPhase2(tick);
            _barrierB.SignalAndWait();
            worker.Phase3(tick);
            worker.Phase4(tick);

            if (index == 0)
            {
                var now = Stopwatch.GetTimestamp();
                Volatile.Write(ref _lastTickStopwatch, now - t0);
                Interlocked.Increment(ref _ticksRun);
                _nextTick = Clock.Advance(tick, now);
            }
        }
    }
}
