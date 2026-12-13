using BenchmarkDotNet.Attributes;
using BenchmarkDotNet.Configs;
using BenchmarkDotNet.Diagnosers;
using BenchmarkDotNet.Jobs;
using BenchmarkDotNet.Toolchains.InProcess.Emit;
using FantasyPilotMike.Simulation;

namespace FantasyPilotMikeBenchmarks;

/// <summary>
/// Near-tier crowd large enough that at least one session uses nseg &gt; 1 for STATE.
/// </summary>
[Config(typeof(Config))]
[MemoryDiagnoser]
[HideColumns("Job", "Error", "StdDev", "Median", "RatioSD")]
public class SnapshotSegmentationBenchmarks
{
    private sealed class Config : ManualConfig
    {
        public Config()
        {
            AddJob(Job.Default.WithToolchain(InProcessEmitToolchain.Instance));
            AddDiagnoser(MemoryDiagnoser.Default);
        }
    }

    private World _world = null!;
    private uint _tick;

    /// <summary>~120 near peers ⇒ STATE alone needs multiple datagrams (≈103 records/datagram with TICK_END).</summary>
    [Params(120, 200)]
    public int NearCount { get; set; }

    [GlobalSetup]
    public void Setup()
    {
        _world = DiscWorldSetup.CreateNearCrowd(NearCount);
        _tick = 10_000;
        _world.TouchAll(_tick);
        _world.Step(_tick++);
        if (_world.LastStep.MaxNseg < 2)
        {
            throw new InvalidOperationException(
                $"Expected MaxNseg>=2 after near-crowd settle; got {_world.LastStep.MaxNseg} " +
                $"(stateRecords={_world.LastStep.StateRecords}).");
        }

        Console.WriteLine(
            $"SnapshotSegmentation setup near={NearCount} maxNseg={_world.LastStep.MaxNseg} " +
            $"stateRecords={_world.LastStep.StateRecords}");
    }

    [Benchmark]
    public int Step_MultiSeg()
    {
        _world.TouchAll(_tick);
        _world.Step(_tick++);
        return _world.LastStep.MaxNseg;
    }
}
