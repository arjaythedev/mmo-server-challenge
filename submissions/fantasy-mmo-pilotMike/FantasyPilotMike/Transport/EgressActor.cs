using System.Diagnostics;
using Akka.Actor;
using Akka.IO;
using FantasyPilotMike.Hosting;

namespace FantasyPilotMike.Transport;

/// <summary>
/// Owns outbound sends for one UDP port. Copies finished batches to the socket.
/// Does not decide visibility or build frames.
/// </summary>
public sealed class EgressActor : UntypedActor
{
    private readonly TickTelemetry _telemetry;
    private IActorRef? _udp;

    public EgressActor(TickTelemetry telemetry) => _telemetry = telemetry;

    public static Props Props(TickTelemetry telemetry) =>
        Akka.Actor.Props.Create(() => new EgressActor(telemetry));

    protected override void OnReceive(object message)
    {
        switch (message)
        {
            case SocketReady ready:
                _udp = ready.Udp;
                break;
            case PortBatch batch:
                if (batch.EnqueuedTimestamp != 0)
                    _telemetry.NoteMailbox(Stopwatch.GetTimestamp() - batch.EnqueuedTimestamp);
                if (_udp is null)
                    return;
                var rejectFrames = batch.LayerRejectFrames;
                var tellStart = Stopwatch.GetTimestamp();
                foreach (var datagram in batch.Datagrams)
                {
                    _udp.Tell(Udp.Send.Create(
                        ByteString.FromBytes(datagram.Buffer, 0, datagram.Length),
                        datagram.Endpoint));
                }

                _telemetry.NoteTellLoop(Stopwatch.GetTimestamp() - tellStart);
                GameMetrics.NoteRejectHandedOff(rejectFrames);
                break;
            case Udp.CommandFailed:
                GameMetrics.NoteUdpSendFailed();
                break;
        }
    }
}
