using BenchmarkDotNet.Attributes;
using BenchmarkDotNet.Configs;
using BenchmarkDotNet.Diagnosers;
using BenchmarkDotNet.Jobs;
using BenchmarkDotNet.Toolchains.InProcess.Emit;
using FantasyPilotMike.Simulation;

namespace FantasyPilotMikeBenchmarks;

/// <summary>
/// Plan.md §6 disc: full <see cref="World.Step"/> after settle.
/// Reports visible pairs; MemoryDiagnoser watches the M2 no-alloc gate.
/// </summary>
[Config(typeof(Config))]
[MemoryDiagnoser]
[HideColumns("Job", "Error", "StdDev", "Median", "RatioSD")]
public class WorldStepBenchmarks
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

    [Params(500, 2_000, 5_000)]
    public int Swarmers { get; set; }

    [GlobalSetup]
    public void Setup()
    {
        _world = DiscWorldSetup.CreateSettled(Swarmers);
        _tick = 10_000;
    }

    [Benchmark]
    public int Step()
    {
        _world.TouchAll(_tick);
        _world.Step(_tick++);
        return _world.LastStep.VisiblePairs;
    }
}
