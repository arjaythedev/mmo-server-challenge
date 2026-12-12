using System.Diagnostics;
using System.Net.Sockets;
using Akka.Actor;
using FantasyPilotMike.Hosting;

namespace FantasyPilotMike.Transport;

/// <summary>
/// Owns outbound sends for one UDP port. A flush tell wakes it to take the
/// published slot. It sends that batch to completion and does not decide visibility.
/// </summary>
public sealed class EgressActor : UntypedActor
{
    private readonly TickTelemetry _telemetry;
    private readonly PortBatchPool _pool;
    private readonly int _port;
    private readonly SendVectors _vectors = new();
    private Socket? _socket;

    public EgressActor(TickTelemetry telemetry, PortBatchPool pool, int port)
    {
        _telemetry = telemetry;
        _pool = pool;
        _port = port;
    }

    public static Props Props(TickTelemetry telemetry, PortBatchPool pool, int port) =>
        Akka.Actor.Props.Create(() => new EgressActor(telemetry, pool, port))
            .WithDispatcher("akka.actor.egress-dispatcher");

    protected override void OnReceive(object message)
    {
        switch (message)
        {
            case SocketReady ready:
                _socket = ready.Socket;
                break;
            case FlushSignal:
                var enqueued = _pool.BeginFlush(_port);
                if (enqueued != 0)
                    _telemetry.NoteMailbox(Stopwatch.GetTimestamp() - enqueued);
                Drain();
                break;
        }
    }

    private void Drain()
    {
        while (_pool.TryTake(_port) is { } batch)
        {
            try
            {
                if (_socket is null)
                {
                    GameMetrics.NoteUdpSendFailed(batch.Datagrams.Count);
                    continue;
                }

                // A tick already taken has to finish. Claim before the first syscall
                // so a later step does not put these reliable bytes in the next snapshot.
                _pool.Claim(batch);
                var rejectFrames = batch.LayerRejectFrames;
                var sendStart = Stopwatch.GetTimestamp();
                var report = PortIo.Send(_socket, batch, _vectors);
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
