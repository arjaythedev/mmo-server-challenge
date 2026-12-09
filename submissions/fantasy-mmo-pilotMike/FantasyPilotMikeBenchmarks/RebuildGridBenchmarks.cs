using BenchmarkDotNet.Attributes;
using BenchmarkDotNet.Configs;
using BenchmarkDotNet.Diagnosers;
using BenchmarkDotNet.Jobs;
using BenchmarkDotNet.Toolchains.InProcess.Emit;
using FantasyPilotMike.Simulation;

namespace FantasyPilotMikeBenchmarks;

/// <summary>
/// Plan.md §7.1 counting-sort grid rebuild in isolation (settled §6 disc).
/// </summary>
[Config(typeof(Config))]
[MemoryDiagnoser]
[HideColumns("Job", "Error", "StdDev", "Median", "RatioSD")]
public class RebuildGridBenchmarks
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

    [Params(500, 2_000)]
    public int Swarmers { get; set; }

    [GlobalSetup]
    public void Setup()
    {
        _world = DiscWorldSetup.CreateSettled(Swarmers);
    }

    [Benchmark]
    public int RebuildGrid()
    {
        _world.RebuildGrid();
        return _world.WelcomedCount;
    }
}
