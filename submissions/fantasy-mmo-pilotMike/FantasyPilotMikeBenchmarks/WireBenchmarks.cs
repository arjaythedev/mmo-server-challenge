using BenchmarkDotNet.Attributes;
using BenchmarkDotNet.Configs;
using BenchmarkDotNet.Diagnosers;
using BenchmarkDotNet.Jobs;
using BenchmarkDotNet.Toolchains.InProcess.Emit;
using FantasyPilotMike.Net;

namespace FantasyPilotMikeBenchmarks;

/// <summary>
/// Hot path for every welcomed session every tick. Tracks allocs so Wire stays
/// on the no-alloc path as packing grows.
/// In-process: BenchmarkDotNet 0.15.8 has no net11.0 RuntimeMoniker yet.
/// </summary>
[Config(typeof(Config))]
[MemoryDiagnoser]
[HideColumns("Job", "Error", "StdDev", "Median", "RatioSD")]
public class WireBenchmarks
{
    private sealed class Config : ManualConfig
    {
        public Config()
        {
            AddJob(Job.Default.WithToolchain(InProcessEmitToolchain.Instance));
            AddDiagnoser(MemoryDiagnoser.Default);
        }
    }

    private List<byte> _frames = null!;
    private byte[] _unreliable = null!;

    [GlobalSetup]
    public void Setup()
    {
        _frames = new List<byte>(256);
        var tmp = new List<byte>(32);
        Wire.AppendTickEnd(tmp, tick: 1, lastMoveSeq: 0, x: 5000f, y: 5000f, flags: 0, layer: 0);
        _unreliable = tmp.ToArray();
    }

    [Benchmark]
    public int AppendWelcomeHotspotTickEnd()
    {
        _frames.Clear();
        Wire.AppendWelcome(_frames, playerId: 42, tick: 100, x: 5000f, y: 5000f, name: "Ada_Lovelace");
        Wire.AppendHotspot(_frames, tick: 100, x: 1234.5f, y: 6789.25f, radius: 200f);
        Wire.AppendTickEnd(_frames, tick: 100, lastMoveSeq: 0, x: 5000f, y: 5000f, flags: 0, layer: 0);
        return _frames.Count;
    }

    [Benchmark]
    public int PackDataTickEndOnly()
    {
        // PackData still allocates the outbound datagram byte[] — expected until
        // batches own rented buffers. MemoryDiagnoser is the reminder.
        var d = Wire.PackData(
            session: 11,
            ack: 1,
            tick: 100,
            relNext: 1,
            seg: 0,
            nseg: 1,
            reliableSeq: null,
            reliableBody: ReadOnlySpan<byte>.Empty,
            unreliableFrames: _unreliable);
        return d.Length;
    }

    [Benchmark]
    public int WriteStrSixteenAscii()
    {
        _frames.Clear();
        Wire.WriteStr(_frames, "0123456789abcdef");
        return _frames.Count;
    }
}
