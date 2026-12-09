using BenchmarkDotNet.Running;

// First benchmark is the settled-disc snapshot from Plan.md section 6.
// A uniform grid of 13,000 entities does not predict the hotspot.
BenchmarkSwitcher.FromAssembly(typeof(Program).Assembly).Run(args);
