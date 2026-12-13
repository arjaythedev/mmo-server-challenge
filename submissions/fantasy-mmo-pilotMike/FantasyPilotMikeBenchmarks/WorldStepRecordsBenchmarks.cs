using BenchmarkDotNet.Attributes;
using BenchmarkDotNet.Configs;
using BenchmarkDotNet.Diagnosers;
using BenchmarkDotNet.Jobs;
using BenchmarkDotNet.Toolchains.InProcess.Emit;
using FantasyPilotMike.Simulation;

namespace FantasyPilotMikeBenchmarks;

/// <summary>
/// Plan.md §6: settled disc — report STATE records/tick (Mean / records ⇒ ns per emitted record).
/// </summary>
[Config(typeof(Config))]
[MemoryDiagnoser]
[HideColumns("Job", "Error", "StdDev", "Median", "RatioSD")]
public class WorldStepRecordsBenchmarks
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

    [Params(500, 2_000)]
    public int Swarmers { get; set; }

    /// <summary>Captured after setup; BDN Mean / this value ≈ ns per STATE record.</summary>
    public int RecordsPerTick { get; private set; }

    [GlobalSetup]
    public void Setup()
    {
        _world = DiscWorldSetup.CreateSettled(Swarmers);
        _tick = 10_000;
        _world.TouchAll(_tick);
        _world.Step(_tick++);
        RecordsPerTick = _world.LastStep.StateRecords;
        Console.WriteLine(
            $"WorldStepRecords setup swarmers={Swarmers} " +
            $"stateRecords={RecordsPerTick} visiblePairs={_world.LastStep.VisiblePairs} " +
            $"(ns/record ≈ Mean/{RecordsPerTick})");
    }

    [Benchmark]
    public int Step_StateRecords()
    {
        _world.TouchAll(_tick);
        _world.Step(_tick++);
        return _world.LastStep.StateRecords;
    }
}
