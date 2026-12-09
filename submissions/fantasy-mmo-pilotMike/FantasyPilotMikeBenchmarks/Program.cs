using BenchmarkDotNet.Running;
using FantasyPilotMikeBenchmarks;

// WorldStepBenchmarks / RebuildGridBenchmarks — Plan.md §6 disc (MemoryDiagnoser).
// PackDataBenchmarks — pooled DATA packing (MemoryDiagnoser).
// WireBenchmarks — frame append / WriteStr.
// --alloc-probe — GC.GetAllocatedBytes attribution helper.
if (args is ["--alloc-probe", ..])
{
    AllocProbe.Run();
    return;
}

BenchmarkSwitcher.FromAssembly(typeof(WorldStepBenchmarks).Assembly).Run(args);
