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

if (args is ["--stripe-probe", ..])
{
    var counts = args.Length > 1
        ? args.Skip(1).Select(int.Parse).ToArray()
        : [8_000, 12_000, 16_000, 20_000];
    StripeWalkProbe.Run(counts);
    return;
}

if (args is ["--history-probe", ..])
{
    var counts = args.Length > 1
        ? args.Skip(1).Select(int.Parse).ToArray()
        : [12_000, 16_000, 20_000];
    HistoryAoiProbe.Run(counts);
    return;
}

if (args is ["--history-transit", ..])
{
    foreach (var n in args.Length > 1 ? args.Skip(1).Select(int.Parse) : [16_000])
        HistoryTransitProbe.Run(n);
    return;
}

if (args is ["--near-probe", ..])
{
    var counts = args.Length > 1
        ? args.Skip(1).Select(int.Parse).ToArray()
        : [12_000, 16_000, 20_000];
    NearWalkProbe.Run(counts);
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
