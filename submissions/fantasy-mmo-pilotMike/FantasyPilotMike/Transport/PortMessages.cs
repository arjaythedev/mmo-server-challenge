using System.Net;
using Akka.Actor;
using FantasyPilotMike.Net;

namespace FantasyPilotMike.Transport;

public sealed record SocketReady(IActorRef Udp);

public sealed class DrainCredit
{
    public static readonly DrainCredit Instance = new();
    private DrainCredit()
    {
    }
}

/// <summary>One finished datagram for a remote endpoint. Buffer may be ArrayPool-rented.</summary>
public readonly struct OutboundDatagram
{
    public OutboundDatagram(IPEndPoint endpoint, byte[] buffer, int length, bool pooled = true)
    {
        Endpoint = endpoint;
        Buffer = buffer;
        Length = length;
        Pooled = pooled;
    }

    public IPEndPoint Endpoint { get; }
    public byte[] Buffer { get; }
    public int Length { get; }
    public bool Pooled { get; }

    public ReadOnlySpan<byte> Span => Buffer.AsSpan(0, Length);
}

/// <summary>One port's finished snapshot for this tick.</summary>
public sealed class PortBatch
{
    public PortBatch(int portIndex) => PortIndex = portIndex;

    public int PortIndex { get; }

    public List<OutboundDatagram> Datagrams { get; } = new(64);

    public void Clear()
    {
        foreach (var d in Datagrams)
        {
            if (d.Pooled)
                Wire.ReturnPackData(d.Buffer);
        }

        Datagrams.Clear();
    }
}
