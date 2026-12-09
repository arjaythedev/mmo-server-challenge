using System.Net;
using Akka.Actor;

namespace FantasyPilotMike.Transport;

public sealed record SocketReady(IActorRef Udp);

public sealed class DrainCredit
{
    public static readonly DrainCredit Instance = new();
    private DrainCredit()
    {
    }
}

/// <summary>One finished datagram for a remote endpoint.</summary>
public readonly record struct OutboundDatagram(IPEndPoint Endpoint, byte[] Bytes);

/// <summary>One port's finished snapshot for this tick.</summary>
public sealed class PortBatch
{
    public PortBatch(int portIndex) => PortIndex = portIndex;

    public int PortIndex { get; }

    public List<OutboundDatagram> Datagrams { get; } = new(64);

    public void Clear() => Datagrams.Clear();
}
