using Akka.Actor;
using Akka.IO;
using Akka.Util;

namespace FantasyPilotMike.Transport;

/// <summary>
/// Owns outbound sends for one UDP port. Copies finished batches to the socket.
/// Does not decide visibility or build frames.
/// </summary>
public sealed class EgressActor : UntypedActor
{
    private IActorRef? _udp;

    public static Props Props() => Akka.Actor.Props.Create(() => new EgressActor());

    protected override void OnReceive(object message)
    {
        switch (message)
        {
            case SocketReady ready:
                _udp = ready.Udp;
                break;
            case PortBatch batch:
                if (_udp is null)
                    return;
                foreach (var datagram in batch.Datagrams)
                {
                    _udp.Tell(Udp.Send.Create(
                        ByteString.FromBytes(datagram.Buffer, 0, datagram.Length),
                        datagram.Endpoint));
                }
                break;
        }
    }
}
