using BenchmarkDotNet.Attributes;
using BenchmarkDotNet.Configs;
using BenchmarkDotNet.Diagnosers;
using BenchmarkDotNet.Jobs;
using BenchmarkDotNet.Toolchains.InProcess.Emit;
using FantasyPilotMike.Net;

namespace FantasyPilotMikeBenchmarks;

/// <summary>
/// DATA datagram packing (pooled). MemoryDiagnoser tracks rent/return steady state.
/// </summary>
[Config(typeof(Config))]
[MemoryDiagnoser]
[HideColumns("Job", "Error", "StdDev", "Median", "RatioSD")]
public class PackDataBenchmarks
{
    private sealed class Config : ManualConfig
    {
        public Config()
        {
            AddJob(Job.Default.WithToolchain(InProcessEmitToolchain.Instance));
            AddDiagnoser(MemoryDiagnoser.Default);
        }
    }

    private byte[] _tickEnd = null!;
    private byte[] _stateAndTickEnd = null!;
    private byte[] _reliableInfo = null!;

    [GlobalSetup]
    public void Setup()
    {
        var tickEnd = new List<byte>(32);
        Wire.AppendTickEnd(tickEnd, tick: 100, lastMoveSeq: 0, x: 5000f, y: 5000f, flags: 0, layer: 0);
        _tickEnd = tickEnd.ToArray();

        var state = new List<byte>(512);
        const int records = 32;
        var ids = new ushort[records];
        var xs = new float[records];
        var ys = new float[records];
        var flags = new byte[records];
        for (var i = 0; i < records; i++)
        {
            ids[i] = (ushort)(i + 1);
            xs[i] = 5000f + i;
            ys[i] = 5000f;
        }

        Wire.AppendState(state, tick: 100, ids, xs, ys, flags, offset: 0, count: records);
        Wire.AppendTickEnd(state, tick: 100, lastMoveSeq: 0, x: 5000f, y: 5000f, flags: 0, layer: 0);
        _stateAndTickEnd = state.ToArray();

        var reliable = new List<byte>(64);
        Wire.AppendInfo(reliable, id: 7, name: "Ada_Lovelace");
        _reliableInfo = reliable.ToArray();
    }

    [Benchmark]
    public int PackData_TickEndOnly()
    {
        var d = Wire.PackData(
            session: 11,
            ack: 1,
            tick: 100,
            relNext: 1,
            seg: 0,
            nseg: 1,
            reliableSeq: null,
            reliableBody: ReadOnlySpan<byte>.Empty,
            unreliableFrames: _tickEnd,
            out var length);
        Wire.ReturnPackData(d);
        return length;
    }

    [Benchmark]
    public int PackData_State32PlusTickEnd()
    {
        var d = Wire.PackData(
            session: 11,
            ack: 1,
            tick: 100,
            relNext: 1,
            seg: 0,
            nseg: 1,
            reliableSeq: null,
            reliableBody: ReadOnlySpan<byte>.Empty,
            unreliableFrames: _stateAndTickEnd,
            out var length);
        Wire.ReturnPackData(d);
        return length;
    }

    [Benchmark]
    public int PackData_InfoThenState()
    {
        var d = Wire.PackData(
            session: 11,
            ack: 1,
            tick: 100,
            relNext: 2,
            seg: 0,
            nseg: 1,
            reliableSeq: 1u,
            reliableBody: _reliableInfo,
            unreliableFrames: _stateAndTickEnd,
            out var length);
        Wire.ReturnPackData(d);
        return length;
    }
}
