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

    public Socket? Socket { get; set; }

    /// <summary>Clears the pending flush, then sends every batch the slot yields.</summary>
    public void Flush()
    {
        var enqueued = _pool.BeginFlush(_port);
        if (enqueued != 0)
            _telemetry.NoteMailbox(Stopwatch.GetTimestamp() - enqueued);
        Drain();
    }

    private void Drain()
    {
        while (_pool.TryTake(_port) is { } batch)
        {
            try
            {
                var socket = Socket;
                if (socket is null)
                {
                    GameMetrics.NoteUdpSendFailed(batch.Datagrams.Count);
                    continue;
                }

                // A tick already taken has to finish. Claim before the first syscall
                // so a later step does not put these reliable bytes in the next snapshot.
                _pool.Claim(batch);
                var rejectFrames = batch.LayerRejectFrames;
                var sendStart = Stopwatch.GetTimestamp();
                var report = PortIo.Send(socket, batch, _vectors);
                _telemetry.NoteSend(Stopwatch.GetTimestamp() - sendStart, report.Syscalls, report.Datagrams);
                GameMetrics.NoteRejectHandedOff(rejectFrames);
            }
            finally
            {
                batch.Release();
            }
        }
    }
}
