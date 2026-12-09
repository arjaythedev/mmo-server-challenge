using BenchmarkDotNet.Running;

// WireBenchmarks: packing / str encode with MemoryDiagnoser (M0).
// Settled-disc snapshot from Plan.md section 6 lands at M2.
BenchmarkSwitcher.FromAssembly(typeof(Program).Assembly).Run(args);
