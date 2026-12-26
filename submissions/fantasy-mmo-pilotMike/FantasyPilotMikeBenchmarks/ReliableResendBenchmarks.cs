using System.Net;
using System.Threading.Channels;
using BenchmarkDotNet.Attributes;
using BenchmarkDotNet.Configs;
using BenchmarkDotNet.Diagnosers;
using BenchmarkDotNet.Jobs;
using BenchmarkDotNet.Toolchains.InProcess.Emit;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Simulation;
using FantasyPilotMike.Transport;

namespace FantasyPilotMikeBenchmarks;

/// <summary>
/// Steady-state 5-tick reliable resend of one unacked group. MemoryDiagnoser
/// should show 0 B/op after warmup (pooled body reused).
/// </summary>
[Config(typeof(Config))]
[MemoryDiagnoser]
[HideColumns("Job", "Error", "StdDev", "Median", "RatioSD")]
public class ReliableResendBenchmarks
{
    private sealed class Config : ManualConfig
    {
        public Config()
        {
            AddJob(Job.Default.WithToolchain(InProcessEmitToolchain.Instance));
            AddDiagnoser(MemoryDiagnoser.Default);
        }
    }

    private Channel<ReliableInput>[] _reliable = null!;
    private World _world = null!;
    private uint _tick;
    private const uint Session = 1;

    [GlobalSetup]
    public void Setup()
    {
        var move = PortChannels.CreateMoveLanes();
        _reliable = PortChannels.CreateReliableLanes();
        _world = new World(1, move, _reliable);

        var ep = new IPEndPoint(IPAddress.Loopback, 50_001);
        _reliable[0].Writer.TryWrite(new ReliableInput(Session, ReliableKind.Connect, 0, 0, 0, ep, null));
        _world.Step(0);
        _reliable[0].Writer.TryWrite(new ReliableInput(Session, ReliableKind.GameHello, 1, 0, 0, null, "Bench"));
        _reliable[0].Writer.TryWrite(new ReliableInput(Session, ReliableKind.ChunkCommit, 1, 0, 0, null, null));
        _world.Step(1);
        // Leave unacked. Advance to first resend eligibility.
        _tick = 1 + (uint)ProtocolConstants.ReliableResendTicks;
        _world.TouchAll(_tick);
        _world.Step(_tick++);
        // Warm a second resend interval so FirstSentTick is current.
        _tick += (uint)ProtocolConstants.ReliableResendTicks - 1;
        _world.TouchAll(_tick);
        _world.Step(_tick++);
    }

    [Benchmark]
    public int Step_ResendEveryFiveTicks()
    {
        // Idle ticks until the resend window, then the resend tick.
        for (var i = 0; i < ProtocolConstants.ReliableResendTicks - 1; i++)
        {
            _world.TouchAll(_tick);
            _world.Step(_tick++);
        }

        _world.TouchAll(_tick);
        var batches = _world.Step(_tick++);
        var n = 0;
        foreach (var b in batches)
            n += b.Datagrams.Count;
        return n;
    }
}
