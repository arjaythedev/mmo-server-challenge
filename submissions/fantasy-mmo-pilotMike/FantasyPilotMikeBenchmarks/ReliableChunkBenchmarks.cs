using BenchmarkDotNet.Attributes;
using BenchmarkDotNet.Configs;
using BenchmarkDotNet.Diagnosers;
using BenchmarkDotNet.Jobs;
using BenchmarkDotNet.Toolchains.InProcess.Emit;
using FantasyPilotMike.Simulation;

namespace FantasyPilotMikeBenchmarks;

/// <summary>
/// INFO fan-out that exceeds REL_MAX (1,300) so PackSession splits reliable groups.
/// Each iteration clears the observer visible set so INFO re-fires.
/// </summary>
[Config(typeof(Config))]
[MemoryDiagnoser]
[HideColumns("Job", "Error", "StdDev", "Median", "RatioSD")]
public class ReliableChunkBenchmarks
{
    private sealed class Config : ManualConfig
    {
        public Config()
        {
            AddJob(Job.Default.WithToolchain(InProcessEmitToolchain.Instance));
            AddDiagnoser(MemoryDiagnoser.Default);
        }
    }

    private const uint Observer = 1;
    private World _world = null!;
    private uint _tick;

    // Short "S{n}" INFO frames are ~14 B; REL_MAX is 1300 ⇒ need ≳100 enters to split.
    [Params(160, 240)]
    public int BurstCount { get; set; }

    [GlobalSetup]
    public void Setup()
    {
        _world = DiscWorldSetup.CreateInfoBurstCrowd(BurstCount);
        _tick = 10_000;
        // Prove the chunk path once before timed iterations.
        // Admission keeps a fresh burst between 2 and 16 reliable chunks.
        _world.AckAllForBench(_tick);
        if (!_world.TryClearVisible(Observer))
            throw new InvalidOperationException("observer missing");
        _world.TouchAll(_tick);
        _world.Step(_tick++);
        var chunks = _world.LastStep.MaxReliableChunks;
        if (chunks < 2 || chunks > 16)
        {
            throw new InvalidOperationException(
                $"Expected MaxReliableChunks in 2..16; got {chunks} (burst={BurstCount}).");
        }

        Console.WriteLine(
            $"ReliableChunk setup burst={BurstCount} maxReliableChunks={_world.LastStep.MaxReliableChunks}");
    }

    [Benchmark]
    public int Step_ReliableChunks()
    {
        _world.AckAllForBench(_tick);
        _world.TryClearVisible(Observer);
        _world.TouchAll(_tick);
        _world.Step(_tick++);
        return _world.LastStep.MaxReliableChunks;
    }
}
