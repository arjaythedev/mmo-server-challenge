using System.Reflection;
using BenchmarkDotNet.Attributes;
using BenchmarkDotNet.Configs;
using BenchmarkDotNet.Diagnosers;
using BenchmarkDotNet.Jobs;
using BenchmarkDotNet.Toolchains.InProcess.Emit;
using ChristmasKrampus.Visibility;
using ChristmasKrampusTests;
using K = ChristmasKrampus;
using Old = FantasyPilotMike;

namespace FantasyPilotMikeBenchmarks;

/// <summary>
/// K3: interest CPU per viewer-tick on a 15k world shaped like K0's 15k measurement
/// (ChristmasKrampus/docs/visibility-findings.md §1): 2,650 players in the 200-unit hotspot disk, ~1,700 chasers in
/// the 200–1,500 annulus, the rest uniform. Same positions in three engines:
/// K3 = <see cref="GridVisibility"/>, v0 = K1's engine (<c>GridVisibilityV0</c>, linked from the tests), and Old =
/// the shipping server's <c>InterestView</c> (BuildNearInterest / BuildInterest, one interest worker scratch).
/// <para>Near = every viewer on an off-stripe tick, Stripe = every viewer on its stripe tick (keep 155). "Hot" runs
/// only the 2,650 disk players. The world is static between invocations, so this is steady state: no INFO/LEAVE
/// churn and no grid rebuild in the measurement. Single thread.</para>
/// <c>dotnet run -c Release --project FantasyPilotMikeBenchmarks -- --filter '*VisibilityBenchmarks*'</c>
/// (ShortRun, in-process like the project's other benchmarks: BDN 0.15.8's out-of-process toolchain does not
/// recognise net11.0.)
/// </summary>
[Config(typeof(Config))]
[MemoryDiagnoser]
[GroupBenchmarksBy(BenchmarkLogicalGroupRule.ByCategory)]
public class VisibilityBenchmarks
{
    private sealed class Config : ManualConfig
    {
        public Config()
        {
            AddJob(Job.ShortRun.WithToolchain(InProcessEmitToolchain.Instance));
            AddDiagnoser(MemoryDiagnoser.Default);
        }
    }

    private const int Players = 15_000;
    private const int Hot = 2_650;
    private const float Hx = 5_000f, Hy = 5_000f, HotR = 200f;
    private const int Cap = 40_000;
    private const int Width = K.Contracts.ProtocolConstants.StateRecordBytes;

    private float[] _x = [], _y = [];
    private int[] _hot = [];

    private K.Simulation.World _kw = null!;
    private GridVisibility _k3 = null!;
    private GridVisibilityV0 _v0 = null!;
    private ulong[][] _knownK3 = [], _knownV0 = [];
    private byte[] _dst = [];
    private int[] _info = [];
    private uint[] _leave = [];

    private Old.Simulation.World _ow = null!;
    private Old.Simulation.InterestView _oldView = null!;
    private Old.Simulation.PortScratch _oldScratch = null!;
    private int[] _oldSlots = [];
    private int[] _oldHotSlots = [];

    [GlobalSetup]
    public void Setup()
    {
        // Positions: index 0..Players-1. Hot = every 5th index below 13,250 (2,650), chasers = index % 7 == 3.
        var rng = new Random(4242);
        _x = new float[Players];
        _y = new float[Players];
        var hot = new List<int>();
        for (var s = 0; s < Players; s++)
        {
            if (s % 5 == 0 && s / 5 < Hot)
            {
                var a = rng.NextSingle() * MathF.PI * 2;
                var r = HotR * MathF.Sqrt(rng.NextSingle());
                (_x[s], _y[s]) = (Hx + r * MathF.Cos(a), Hy + r * MathF.Sin(a));
                hot.Add(s);
            }
            else if (s % 7 == 3)
            {
                var a = rng.NextSingle() * MathF.PI * 2;
                var r = HotR + 1_300f * rng.NextSingle();
                (_x[s], _y[s]) = (Hx + r * MathF.Cos(a), Hy + r * MathF.Sin(a));
            }
            else
            {
                (_x[s], _y[s]) = (rng.NextSingle() * 10_000f, rng.NextSingle() * 10_000f);
            }
        }

        _hot = hot.ToArray();
        SetupKrampus();
        SetupOld();
    }

    private void SetupKrampus()
    {
        var config = new K.Runtime.KrampusConfig { SlotCap = Cap, KeepRadius = 155f, Workers = 1, Pin = false };
        _kw = new K.Simulation.World(config, null, null);
        var p = _kw.Players;
        for (var s = 0; s < Players; s++)
        {
            p.State[s] = K.Simulation.SlotState.Welcomed;
            p.Id[s] = _kw.NextPlayerId++;
            p.X[s] = _x[s];
            p.Y[s] = _y[s];
        }

        _kw.HighWater = Players;
        _kw.Grid.Build(p, Players);
        _k3 = new GridVisibility(_kw);
        _v0 = new GridVisibilityV0(_kw);
        _knownK3 = NewKnown();
        _knownV0 = NewKnown();
        _dst = new byte[Cap * Width];
        _info = new int[Cap];
        _leave = new uint[Cap];
        // Settle: every viewer gets its stripe (INFO for everyone in view), then one more round.
        long vis = 0, near = 0, visHot = 0, nearHot = 0;
        for (var round = 0; round < 2; round++)
        {
            for (var v = 0; v < Players; v++)
            {
                var vs = State(_knownK3, v);
                var n = _k3.Build(v, StripeTick(v), _dst, ref vs) / Width;
                var vs0 = State(_knownV0, v);
                var n0 = _v0.Build(v, StripeTick(v), _dst, ref vs0) / Width;
                if (n != n0)
                    throw new InvalidOperationException($"K3 and v0 disagree for viewer {v}: {n} vs {n0}");
                if (round == 1)
                {
                    vis += n;
                    near += vs.NearCount;
                }
            }
        }

        foreach (var v in _hot)
        {
            var vs = State(_knownK3, v);
            visHot += _k3.Build(v, StripeTick(v), _dst, ref vs) / Width;
            nearHot += vs.NearCount;
        }

        Console.WriteLine($"// K3 world: {Players} players, visible mean all {vis / (double)Players:F1}, near mean all {near / (double)Players:F1}, " +
                          $"hot {_hot.Length}: visible mean {visHot / (double)_hot.Length:F1}, near mean {nearHot / (double)_hot.Length:F1}");
    }

    private void SetupOld()
    {
        // Old server world through its bench seams: observer session 1 plus sessions 2.. (DiscWorldSetup), then
        // every session moved to the same positions as the Krampus world and settled for 12 ticks.
        _ow = DiscWorldSetup.CreateSettled(Players - 1);
        for (var i = 0; i < Players; i++)
        {
            if (!_ow.TrySetPosition((uint)(i + 1), _x[i], _y[i]))
                throw new InvalidOperationException($"old world: no session {i + 1}");
        }

        var tick = 20_000u;
        for (var i = 0; i < 12; i++)
        {
            _ow.TouchAll(tick);
            _ow.Step(tick++);
        }

        _ow.AckAllForBench(tick - 1);
        _oldView = (Old.Simulation.InterestView)typeof(Old.Simulation.World)
            .GetField("_interest", BindingFlags.NonPublic | BindingFlags.Instance)!.GetValue(_ow)!;
        _oldScratch = _ow.Packer.InterestWorkers[0];
        var slots = new List<int>();
        var hotSet = new HashSet<int>(_hot);
        var hotSlots = new List<int>();
        for (var slot = 0; slot < _ow.Sessions.Count; slot++)
        {
            var row = _ow.Sessions[slot];
            if (row.Phase != Old.Simulation.SessionPhase.Welcomed)
                continue;
            slots.Add(slot);
            if (hotSet.Contains((int)row.SessionId - 1))
                hotSlots.Add(slot);
        }

        _oldSlots = slots.ToArray();
        _oldHotSlots = hotSlots.ToArray();
        long vis = 0;
        foreach (var slot in _oldSlots)
            vis += _ow.Sessions[slot].Visible.Count;
        Console.WriteLine($"// Old world: {_oldSlots.Length} welcomed, hot {_oldHotSlots.Length}, visible mean all {vis / (double)_oldSlots.Length:F1}");
        if (_oldSlots.Length != Players || _oldHotSlots.Length != Hot)
            throw new InvalidOperationException("old world does not match the Krampus world");
    }

    private ulong[][] NewKnown() =>
        Enumerable.Range(0, Players).Select(_ => new ulong[GridVisibility.Words(Cap)]).ToArray();

    private ViewerState State(ulong[][] known, int v) =>
        new() { Known = known[v], InfoSlots = _info, LeaveIds = _leave };

    private uint StripeTick(int v) => 1_000 + (_kw.Players.Id[v] & 3);

    private uint NearTick(int v) => 1_000 + ((_kw.Players.Id[v] + 1) & 3);

    private int RunK(IVisibility e, ulong[][] known, bool stripe, int[]? only)
    {
        var total = 0;
        var n = only?.Length ?? Players;
        for (var i = 0; i < n; i++)
        {
            var v = only is null ? i : only[i];
            var vs = State(known, v);
            total += e.Build(v, stripe ? StripeTick(v) : NearTick(v), _dst, ref vs);
        }

        return total;
    }

    private int RunOld(bool stripe, int[] slots)
    {
        var total = 0;
        foreach (var slot in slots)
        {
            var row = _ow.Sessions[slot];
            if (stripe)
                _oldView.BuildInterest(_ow, slot, row, _oldScratch);
            else
                _oldView.BuildNearInterest(_ow, slot, row, _oldScratch, steadyWorld: true);
            total += row.StateCount;
        }

        return total;
    }

    [Benchmark(OperationsPerInvoke = Players), BenchmarkCategory("near")]
    public int K3_Near() => RunK(_k3, _knownK3, false, null);

    [Benchmark(OperationsPerInvoke = Players), BenchmarkCategory("near")]
    public int V0_Near() => RunK(_v0, _knownV0, false, null);

    [Benchmark(OperationsPerInvoke = Players), BenchmarkCategory("near")]
    public int Old_Near() => RunOld(false, _oldSlots);

    [Benchmark(OperationsPerInvoke = Players), BenchmarkCategory("stripe")]
    public int K3_Stripe() => RunK(_k3, _knownK3, true, null);

    [Benchmark(OperationsPerInvoke = Players), BenchmarkCategory("stripe")]
    public int V0_Stripe() => RunK(_v0, _knownV0, true, null);

    [Benchmark(OperationsPerInvoke = Players), BenchmarkCategory("stripe")]
    public int Old_Stripe() => RunOld(true, _oldSlots);

    [Benchmark(OperationsPerInvoke = Hot), BenchmarkCategory("hot-near")]
    public int K3_HotNear() => RunK(_k3, _knownK3, false, _hot);

    [Benchmark(OperationsPerInvoke = Hot), BenchmarkCategory("hot-near")]
    public int V0_HotNear() => RunK(_v0, _knownV0, false, _hot);

    [Benchmark(OperationsPerInvoke = Hot), BenchmarkCategory("hot-near")]
    public int Old_HotNear() => RunOld(false, _oldHotSlots);

    [Benchmark(OperationsPerInvoke = Hot), BenchmarkCategory("hot-stripe")]
    public int K3_HotStripe() => RunK(_k3, _knownK3, true, _hot);

    [Benchmark(OperationsPerInvoke = Hot), BenchmarkCategory("hot-stripe")]
    public int V0_HotStripe() => RunK(_v0, _knownV0, true, _hot);

    [Benchmark(OperationsPerInvoke = Hot), BenchmarkCategory("hot-stripe")]
    public int Old_HotStripe() => RunOld(true, _oldHotSlots);
}
