using BenchmarkDotNet.Running;

// WorldStepBenchmarks / RebuildGridBenchmarks — Plan.md §6 disc (MemoryDiagnoser).
// PackDataBenchmarks — pooled DATA packing (MemoryDiagnoser).
// WireBenchmarks — frame append / WriteStr.
BenchmarkSwitcher.FromAssembly(typeof(Program).Assembly).Run(args);
