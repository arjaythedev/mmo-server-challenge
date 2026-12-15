using BenchmarkDotNet.Attributes;
using BenchmarkDotNet.Configs;
using BenchmarkDotNet.Diagnosers;
using BenchmarkDotNet.Filters;
using BenchmarkDotNet.Jobs;
using BenchmarkDotNet.Running;
using BenchmarkDotNet.Toolchains.InProcess.Emit;
using FantasyPilotMike.Simulation;

namespace FantasyPilotMikeBenchmarks;

/// <summary>
/// Cell distance walk used by the 3×3 and 9×9 scans. Compares the scalar tail with each
/// wider kernel this CPU can run. AVX-512 is omitted when the process cannot execute it.
/// One invoke is eight observers, each walking 81 cells of 47 entities (a tail on every width).
/// Run: <c>dotnet run -c Release -- --filter '*DistanceWalk*'</c>
/// </summary>
[Config(typeof(Config))]
[MemoryDiagnoser]
[HideColumns("Job", "Error", "StdDev", "Median", "RatioSD")]
public class DistanceWalkBenchmarks
{
    private const int CellCount = 81;
    private const int CellLen = 47;
    private const int Observers = 8;
    private const int EntityCount = CellCount * CellLen;

    private sealed class Config : ManualConfig
    {
        public Config()
        {
            AddJob(Job.ShortRun.WithToolchain(InProcessEmitToolchain.Instance));
            AddDiagnoser(MemoryDiagnoser.Default);
            AddFilter(new IsaFilter());
        }
    }

    private sealed class IsaFilter : IFilter
    {
        public bool Predicate(BenchmarkCase benchmarkCase)
        {
            var name = benchmarkCase.Descriptor.WorkloadMethod.Name;
            if (name.StartsWith("Sse", StringComparison.Ordinal))
                return SseDistance.IsSupported;
            if (name.StartsWith("Avx2", StringComparison.Ordinal))
                return Avx2Distance.IsSupported;
            if (name.StartsWith("Avx512", StringComparison.Ordinal))
                return Avx512Distance.IsSupported;
            return true;
        }
    }

    public enum LimitKind
    {
        Near,
        Keep,
    }

    private float[] _xs = null!;
    private float[] _ys = null!;
    private List<int> _hits = null!;
    private List<float> _distances = null!;
    private DistanceScanner _scalar = null!;
    private DistanceScanner? _sse;
    private DistanceScanner? _avx2;
    private DistanceScanner? _avx512;

    /// <summary>Near is the 50-unit test. Keep is the 155-unit test.</summary>
    [Params(LimitKind.Near, LimitKind.Keep)]
    public LimitKind Limit { get; set; }

    [GlobalSetup]
    public void Setup()
    {
        _xs = new float[EntityCount];
        _ys = new float[EntityCount];
        var at = 0;
        for (var cell = 0; cell < CellCount; cell++)
        {
            for (var k = 0; k < CellLen; k++)
            {
                _xs[at] = ((cell * 3 + k * 17) % 401) - 200f;
                _ys[at] = ((cell * 11 + k * 5) % 401) - 200f;
                at++;
            }
        }

        _hits = new List<int>(EntityCount);
        _distances = new List<float>(EntityCount);
        _scalar = new DistanceScanner<ScalarDistance>();
        if (SseDistance.IsSupported)
            _sse = new DistanceScanner<SseDistance>();
        if (Avx2Distance.IsSupported)
            _avx2 = new DistanceScanner<Avx2Distance>();
        if (Avx512Distance.IsSupported)
            _avx512 = new DistanceScanner<Avx512Distance>();

        var scalarHits = Scan(_scalar);
        if (_sse is not null && Scan(_sse) != scalarHits)
            throw new InvalidOperationException("SSE distance walk diverged from scalar.");
        if (_avx2 is not null && Scan(_avx2) != scalarHits)
            throw new InvalidOperationException("AVX2 distance walk diverged from scalar.");
        if (_avx512 is not null && Scan(_avx512) != scalarHits)
            throw new InvalidOperationException("AVX-512 distance walk diverged from scalar.");
    }

    [Benchmark(Baseline = true)]
    public int Scalar() => Scan(_scalar);

    [Benchmark]
    public int Sse() => Scan(_sse!);

    [Benchmark]
    public int Avx2() => Scan(_avx2!);

    [Benchmark]
    public int Avx512() => Scan(_avx512!);

    private int Scan(DistanceScanner scanner)
    {
        var limit = Limit == LimitKind.Near ? InterestView.NearR2 : InterestView.KeepR2;
        var n = 0;
        for (var observer = 0; observer < Observers; observer++)
        {
            _hits.Clear();
            _distances.Clear();
            for (var cell = 0; cell < CellCount; cell++)
            {
                var start = cell * CellLen;
                scanner.Collect(_xs, _ys, start, start + CellLen, sx: 0f, sy: 0f, limit, _hits, _distances);
            }

            n += _hits.Count;
        }

        return n;
    }
}
