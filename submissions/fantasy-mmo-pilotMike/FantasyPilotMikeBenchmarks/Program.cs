using BenchmarkDotNet.Running;
using FantasyPilotMikeBenchmarks;

// WorldStep / RebuildGrid / PackData / Wire — MemoryDiagnoser benches.
// WorldStepRecords — STATE records/tick (ns/record ≈ Mean/records).
// SnapshotSegmentation — multi-nseg STATE path.
// ReliableChunk — REL_MAX INFO splits.
// ClosingList — full-scan RemoveClosing vs closing-id list.
// DistanceWalk — scalar vs SSE vs AVX2 vs AVX-512 cell distance.
//   dotnet run -c Release -- --filter '*DistanceWalk*'
// --alloc-probe — GC.GetAllocatedBytes + records/ns smoke.
// --counters-probe — settled Step under dotnet-counters (M2 gate wording).
if (args is ["--alloc-probe", ..])
{
    AllocProbe.Run();
    return;
}

if (args is ["--phase-probe", ..])
{
    PhaseProbe.Run();
    return;
}

if (args is ["--counters-probe", ..])
{
    var seconds = 30;
    if (args.Length > 1 && int.TryParse(args[1], out var s) && s > 0)
        seconds = s;
    CountersProbe.Run(TimeSpan.FromSeconds(seconds));
    return;
}

BenchmarkSwitcher.FromAssembly(typeof(WorldStepBenchmarks).Assembly).Run(args);
