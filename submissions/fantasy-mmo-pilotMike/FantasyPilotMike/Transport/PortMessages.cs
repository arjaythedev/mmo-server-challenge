using System.Net;
using Akka.Actor;
using FantasyPilotMike.Contracts;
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

/// <summary>One finished datagram for a remote endpoint. Buffer may be batch-retained or ArrayPool-rented.</summary>
public readonly struct OutboundDatagram
{
    public OutboundDatagram(IPEndPoint endpoint, byte[] buffer, int length, bool pooled = false)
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

/// <summary>
/// One port's finished snapshot for this tick.
/// Datagram bodies are retained MTU slots (high-water); <see cref="Clear"/> resets
/// the cursor without returning to <see cref="System.Buffers.ArrayPool{T}"/>.
/// </summary>
public sealed class PortBatch
{
    private readonly List<byte[]> _slots = new(64);
    private int _slotCursor;

    public PortBatch(int portIndex) => PortIndex = portIndex;

    public int PortIndex { get; }

    /// <summary>Stopwatch timestamp when the tick thread <c>Tell</c>s this batch (egress mailbox lag).</summary>
    public long EnqueuedTimestamp { get; set; }

    /// <summary>Datagrams in this batch whose reliable body contains a LAYER REJECT.</summary>
    public int LayerRejectDatagrams { get; set; }

    /// <summary>LAYER REJECT frames handed to egress in this batch, including resends.</summary>
    public int LayerRejectFrames { get; set; }

    public List<OutboundDatagram> Datagrams { get; } = new(64);

    /// <summary>Next retained MTU buffer for packing. Grows once to high-water, then 0 alloc.</summary>
    public byte[] TakeSlot()
    {
        if (_slotCursor < _slots.Count)
            return _slots[_slotCursor++];

        var buf = new byte[ProtocolConstants.DatagramMaxBytes];
        _slots.Add(buf);
        _slotCursor++;
        return buf;
    }

    public void Clear()
    {
        foreach (var d in Datagrams)
        {
            if (d.Pooled)
                Wire.ReturnPackData(d.Buffer);
        }

        Datagrams.Clear();
        _slotCursor = 0;
        LayerRejectDatagrams = 0;
        LayerRejectFrames = 0;
    }
}
