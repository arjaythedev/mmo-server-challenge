using System.Diagnostics;
using System.Net.Sockets;
using FantasyPilotMike.Hosting;

namespace FantasyPilotMike.Transport;

/// <summary>
/// One port's send step: take the published batch, claim it, send it, release it.
/// Shared by <see cref="EgressActor"/> and <see cref="EgressThreads"/>; it owns no thread.
/// </summary>
internal sealed class EgressPort
{
    private readonly TickTelemetry _telemetry;
    private readonly PortBatchPool _pool;
    private readonly int _port;
    private readonly SendVectors _vectors = new();

    public EgressPort(TickTelemetry telemetry, PortBatchPool pool, int port)
    {
        _telemetry = telemetry;
        _pool = pool;
        _port = port;
    }

    /// <summary>
    /// Diagnostic only. <c>SEND_COST_NS</c> burns this many ns of CPU per datagram sent, to stand in for the
    /// NIC and virtualization cost a real ENA send has and loopback does not. 0 (default) is off.
    /// </summary>
    internal static readonly long SyntheticCostNs =
        long.TryParse(Environment.GetEnvironmentVariable("SEND_COST_NS"), out var ns) && ns > 0 ? ns : 0;

    private static void SpinFor(long ns)
    {
        var end = Stopwatch.GetTimestamp() + ns * Stopwatch.Frequency / 1_000_000_000;
        while (Stopwatch.GetTimestamp() < end)
            Thread.SpinWait(4);
    }

    public Socket? Socket { get; set; }

    /// <summary>Clears the pending flush, then sends every batch the slot yields.</summary>
    public void Flush()
    {
        BeginFlush();
        while (TryTakeForSend() is { } batch)
            Send(batch);
    }

    /// <summary>Clears the port's pending flush flag. Called once when a signaled port is polled.</summary>
    internal void BeginFlush()
    {
        var enqueued = _pool.BeginFlush(_port);
        if (enqueued != 0)
            _telemetry.NoteMailbox(Stopwatch.GetTimestamp() - enqueued);
    }

    /// <summary>
    /// Takes the published batch and claims its generation immediately. Egress threads take every
    /// signaled port before sending any of them, so a later step never repays far STATE for a batch
    /// that is only waiting in this thread's own send loop.
    /// </summary>
    internal PortBatch? TryTakeForSend()
    {
        var batch = _pool.TryTake(_port);
        if (batch is not null)
            _pool.Claim(batch);
        return batch;
    }

    internal void Send(PortBatch batch)
    {
        try
        {
            var socket = Socket;
            if (socket is null)
            {
                GameMetrics.NoteUdpSendFailed(batch.Datagrams.Count);
                return;
            }

            var rejectFrames = batch.LayerRejectFrames;
            var sendStart = Stopwatch.GetTimestamp();
            var report = PortIo.Send(socket, batch, _vectors);
            if (SyntheticCostNs > 0)
                SpinFor(report.Datagrams * SyntheticCostNs);
            _telemetry.NoteSend(Stopwatch.GetTimestamp() - sendStart, report.Syscalls, report.Datagrams);
            GameMetrics.NoteRejectHandedOff(rejectFrames);
        }
        finally
        {
            batch.Release();
        }
    }
}
