using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Net;

namespace FantasyPilotMike.Transport;

public sealed record SocketReady(Socket Socket);

public sealed class DrainCredit
{
    public static readonly DrainCredit Instance = new();
    private DrainCredit()
    {
    }
}

/// <summary>Wake one egress actor to take its published slot. Not a snapshot.</summary>
public sealed class FlushSignal
{
    public static readonly FlushSignal Instance = new();
    private FlushSignal()
    {
    }
}

/// <summary>One finished datagram for a remote endpoint. Buffer may be batch-retained or ArrayPool-rented.</summary>
public readonly struct OutboundDatagram
{
    public OutboundDatagram(IPEndPoint endpoint, byte[] buffer, int length, bool pooled = false, IntPtr pinned = default)
    {
        Endpoint = endpoint;
        Buffer = buffer;
        Length = length;
        Pooled = pooled;
        Pinned = pinned;
    }

    public IPEndPoint Endpoint { get; }
    public byte[] Buffer { get; }
    public int Length { get; }
    public bool Pooled { get; }
    public IntPtr Pinned { get; }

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
    private readonly List<IntPtr> _pinned = new(64);
    private readonly List<GCHandle> _pins = new(64);
    private readonly PortBatchPool? _pool;
    private int _slotCursor;
    private int _armed;

    public PortBatch(int portIndex)
        : this(portIndex, null)
    {
    }

    internal PortBatch(int portIndex, PortBatchPool? pool)
    {
        PortIndex = portIndex;
        _pool = pool;
    }

    public int PortIndex { get; }

    /// <summary>Monotonic per port. Zero until <see cref="PortBatchPool"/> assigns one.</summary>
    public long Generation { get; internal set; }

    /// <summary>Snapshot tick packed into this batch.</summary>
    public uint Tick { get; internal set; }

    /// <summary>Stopwatch timestamp when the tick thread <c>Tell</c>s this batch (egress mailbox lag).</summary>
    public long EnqueuedTimestamp { get; set; }

    /// <summary>Datagrams in this batch whose reliable body contains a LAYER REJECT.</summary>
    public int LayerRejectDatagrams { get; set; }

    /// <summary>LAYER REJECT frames handed to egress in this batch, including resends.</summary>
    public int LayerRejectFrames { get; set; }

    public List<OutboundDatagram> Datagrams { get; } = new(64);

    /// <summary>
    /// Next retained MTU buffer for packing. Grows once to high-water, then 0 alloc.
    /// On Linux the buffer stays pinned so sendmmsg can use its address.
    /// </summary>
    public (byte[] Buffer, IntPtr Pinned) TakeSlot()
    {
        if (_slotCursor < _slots.Count)
        {
            var existing = _slotCursor++;
            return (_slots[existing], _pinned[existing]);
        }

        var buf = new byte[ProtocolConstants.DatagramMaxBytes];
        var pinned = IntPtr.Zero;
        if (OperatingSystem.IsLinux())
        {
            var handle = GCHandle.Alloc(buf, GCHandleType.Pinned);
            _pins.Add(handle);
            pinned = handle.AddrOfPinnedObject();
        }

        _slots.Add(buf);
        _pinned.Add(pinned);
        _slotCursor++;
        return (buf, pinned);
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

    /// <summary>
    /// Clock thread, after the batch is packed. Publishes it as the port's one unsent snapshot.
    /// </summary>
    public bool Publish() => _pool?.Publish(this) ?? false;

    /// <summary>
    /// Test seam. Claims this batch when it is still the published slot.
    /// A newer publish wins, and this call leaves that newer batch in the slot.
    /// </summary>
    public bool TryTake() => _pool?.TryTake(this) ?? false;

    /// <summary>
    /// Fixture stand-in for egress take. The batch stays intact across later steps and its generation is claimed.
    /// </summary>
    public void HandOff() => _pool?.MarkHandedOff(this);

    /// <summary>Egress thread, after send returns. A second call is a no-op.</summary>
    public void Release()
    {
        if (_pool is null)
            return;
        if (Interlocked.Exchange(ref _armed, 0) != 1)
            return;
        _pool.PushReleased(this);
    }

    internal void Arm() => Volatile.Write(ref _armed, 1);

    internal void EnsureReusable()
    {
        if (Volatile.Read(ref _armed) != 0)
            throw new InvalidOperationException($"Port {PortIndex} batch is still in flight.");
    }
}
