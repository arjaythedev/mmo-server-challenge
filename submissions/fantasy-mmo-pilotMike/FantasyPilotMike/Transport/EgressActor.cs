using System.Diagnostics;
using System.Net.Sockets;
using Akka.Actor;
using FantasyPilotMike.Hosting;

namespace FantasyPilotMike.Transport;

/// <summary>
/// Owns outbound sends for one UDP port. One batch Tell per tick, then
/// sendmmsg on Linux or sendto on macOS. Does not decide visibility or build frames.
/// </summary>
public sealed class EgressActor : UntypedActor
{
    private readonly TickTelemetry _telemetry;
    private readonly SendVectors _vectors = new();
    private Socket? _socket;

    public EgressActor(TickTelemetry telemetry) => _telemetry = telemetry;

    public static Props Props(TickTelemetry telemetry) =>
        Akka.Actor.Props.Create(() => new EgressActor(telemetry))
            .WithDispatcher("akka.actor.egress-dispatcher");

    protected override void OnReceive(object message)
    {
        switch (message)
        {
            case SocketReady ready:
                _socket = ready.Socket;
                break;
            case PortBatch batch:
                try
                {
                    if (batch.EnqueuedTimestamp != 0)
                        _telemetry.NoteMailbox(Stopwatch.GetTimestamp() - batch.EnqueuedTimestamp);
                    if (_socket is null)
                    {
                        GameMetrics.NoteUdpSendFailed(batch.Datagrams.Count);
                        break;
                    }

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

                break;
        }
    }
}
