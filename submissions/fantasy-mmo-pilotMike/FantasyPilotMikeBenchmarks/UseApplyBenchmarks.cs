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
/// USE → RESULT same-tick path every cooldown window. MemoryDiagnoser watches
/// that RESULT enqueue stays on the rented outbound path.
/// </summary>
[Config(typeof(Config))]
[MemoryDiagnoser]
[HideColumns("Job", "Error", "StdDev", "Median", "RatioSD")]
public class UseApplyBenchmarks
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
    private uint _recvSeq = 2;
    private uint _payloadSeq = 1;
    private const uint Session = 1;

    [GlobalSetup]
    public void Setup()
    {
        var move = PortChannels.CreateMoveLanes();
        _reliable = PortChannels.CreateReliableLanes();
        _world = new World(1, move, _reliable);

        var ep = new IPEndPoint(IPAddress.Loopback, 50_002);
        _reliable[0].Writer.TryWrite(new ReliableInput(Session, ReliableKind.Connect, 0, 0, 0, ep, null));
        _world.Step(0);
        _reliable[0].Writer.TryWrite(new ReliableInput(Session, ReliableKind.GameHello, 1, 0, 0, null, "Use"));
        _reliable[0].Writer.TryWrite(new ReliableInput(Session, ReliableKind.ChunkCommit, 1, 0, 0, null, null));
        _world.Step(1);
        // Ack welcome blob so Outbound stays empty between USE replies.
        _reliable[0].Writer.TryWrite(new ReliableInput(Session, ReliableKind.Ack, 0, 2, 0, null, null));
        _world.Step(2);
        _tick = 3;

        // Warm one USE→RESULT cycle (rents first outbound body).
        var warmSeq = _recvSeq++;
        _reliable[0].Writer.TryWrite(
            new ReliableInput(Session, ReliableKind.Use, warmSeq, 0, 0, null, null, _payloadSeq++));
        _reliable[0].Writer.TryWrite(
            new ReliableInput(Session, ReliableKind.ChunkCommit, warmSeq, 0, 0, null, null));
        _world.TouchAll(_tick);
        _world.Step(_tick++);
        _reliable[0].Writer.TryWrite(new ReliableInput(Session, ReliableKind.Ack, 0, _recvSeq, 0, null, null));
        _world.TouchAll(_tick);
        _world.Step(_tick++);
        _tick += (uint)ProtocolConstants.UseCooldownTicks;
    }

    [Benchmark]
    public ulong Step_UseThenAck()
    {
        var seq = _recvSeq++;
        _reliable[0].Writer.TryWrite(
            new ReliableInput(Session, ReliableKind.Use, seq, 0, 0, null, null, _payloadSeq++));
        _reliable[0].Writer.TryWrite(
            new ReliableInput(Session, ReliableKind.ChunkCommit, seq, 0, 0, null, null));
        _world.TouchAll(_tick);
        _world.Step(_tick++);
        _reliable[0].Writer.TryWrite(new ReliableInput(Session, ReliableKind.Ack, 0, _recvSeq, 0, null, null));
        _world.TouchAll(_tick);
        _world.Step(_tick++);
        _tick += (uint)ProtocolConstants.UseCooldownTicks - 2;

        return _world.TryGetSession(Session, out var snap) ? snap.Balance : 0;
    }
}
