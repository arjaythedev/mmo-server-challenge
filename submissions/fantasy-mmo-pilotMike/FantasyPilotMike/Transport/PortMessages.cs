using System.Net;
using System.Net.Sockets;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using FantasyPilotMike.Contracts;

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

/// <summary>One finished datagram for a remote endpoint. The body is a batch-retained MTU slot.</summary>
public readonly struct OutboundDatagram
{
    public OutboundDatagram(IPEndPoint endpoint, byte[] buffer, int length, IntPtr pinned = default, int offset = 0)
    {
        Endpoint = endpoint;
        Buffer = buffer;
        Length = length;
        Pinned = pinned;
        Offset = offset;
    }

    public IPEndPoint Endpoint { get; }
    public byte[] Buffer { get; }
    public int Length { get; }

    /// <summary>Start of this datagram inside <see cref="Buffer"/>. Train segments share one batch buffer.</summary>
    public int Offset { get; }

    /// <summary>
    /// Stable address of <see cref="Buffer"/>, which lives on the pinned object heap.
    /// Linux <c>sendmmsg</c> builds its iovec from this; macOS <c>sendto</c> ignores it.
    /// </summary>
    public IntPtr Pinned { get; }

    public ReadOnlySpan<byte> Span => Buffer.AsSpan(Offset, Length);
}

/// <summary>
/// One viewer's tick as a contiguous train of equal-size segments in the batch's train buffer.
/// The first <see cref="Segments"/> - 1 segments are <see cref="SegmentBytes"/> long; the last may be shorter.
/// A train over 46 segments is sent as several GSO messages, still one train.
/// </summary>
public readonly record struct OutboundTrain(
    IPEndPoint Endpoint,
    int Offset,
    int Length,
    int Segments,
    int SegmentBytes);

/// <summary>
/// One port's finished snapshot for this tick.
/// Datagram bodies are retained MTU slots on the pinned object heap (high-water).
/// <see cref="Clear"/> resets the cursor and never frees or unpins a slot.
/// </summary>
public sealed class PortBatch
{
    /// <summary>Segment size of a train: DATA header 21 + STATE frame header 9 + 105 × 13 records.</summary>
    public const int TrainSegmentBytes = 1_395;

    private readonly List<byte[]> _slots = new(64);
    private byte[] _trainBuffer = Array.Empty<byte>();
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

    /// <summary>LAYER REJECT frames handed to egress in this batch, including resends.</summary>
    public int LayerRejectFrames { get; set; }

    public List<OutboundDatagram> Datagrams { get; } = new(64);

    /// <summary>Per-viewer trains packed into <see cref="TrainBuffer"/> this tick. Empty on the legacy slot path.</summary>
    public List<OutboundTrain> Trains { get; } = new(64);

    /// <summary>Contiguous send buffer reused every tick; grows to high-water and stays.</summary>
    internal byte[] TrainBuffer => _trainBuffer;

    /// <summary>Used bytes in <see cref="TrainBuffer"/>.</summary>
    internal int TrainLength { get; set; }

    /// <summary>Datagrams this batch describes, whether or not segment views were materialized.</summary>
    internal int DatagramCount()
    {
        if (Trains.Count == 0)
            return Datagrams.Count;
        var n = 0;
        for (var i = 0; i < Trains.Count; i++)
            n += Trains[i].Segments;
        return n;
    }

    /// <summary>Grow the train buffer so <paramref name="required"/> bytes fit, preserving packed bytes.</summary>
    internal byte[] EnsureTrainCapacity(int required)
    {
        if (_trainBuffer.Length >= required)
            return _trainBuffer;
        var cap = _trainBuffer.Length == 0 ? 64 * 1024 : _trainBuffer.Length;
        while (cap < required)
            cap *= 2;
        var next = new byte[cap];
        Array.Copy(_trainBuffer, next, _trainBuffer.Length);
        _trainBuffer = next;
        return _trainBuffer;
    }

    /// <summary>Publish one segment view per train datagram for fixtures, metrics and legacy readers.</summary>
    internal void FinishTrains()
    {
        var buf = _trainBuffer;
        for (var t = 0; t < Trains.Count; t++)
        {
            var train = Trains[t];
            for (var seg = 0; seg < train.Segments; seg++)
            {
                var offset = train.Offset + seg * train.SegmentBytes;
                var length = seg == train.Segments - 1
                    ? train.Length - seg * train.SegmentBytes
                    : train.SegmentBytes;
                Datagrams.Add(new OutboundDatagram(train.Endpoint, buf, length, offset: offset));
            }
        }
    }

    /// <summary>Retained MTU buffers. <see cref="TakeSlot"/> does not allocate while the cursor is inside this.</summary>
    internal int SlotCount => _slots.Count;

    /// <summary>
    /// Next retained MTU buffer for packing. Grows once to high-water, then 0 alloc.
    /// Slots are allocated on the pinned object heap, so their address never moves and
    /// <c>sendmmsg</c> can use it without a <see cref="GCHandle"/>. The address is
    /// recomputed from the array on reuse, so no parallel address list is kept.
    /// </summary>
    public unsafe (byte[] Buffer, IntPtr Pinned) TakeSlot()
    {
        var buf = _slotCursor < _slots.Count ? _slots[_slotCursor] : AllocateSlot();
        _slotCursor++;
        return (buf, (IntPtr)Unsafe.AsPointer(ref MemoryMarshal.GetArrayDataReference(buf)));
    }

    /// <summary>
    /// Retain slots up to <paramref name="target"/> without moving the take cursor.
    /// Returns false when the next slot does not fit in <paramref name="budget"/>.
    /// Never grows past <paramref name="target"/>.
    /// </summary>
    internal bool GrowSlots(int target, ref int budget)
    {
        var bytes = ProtocolConstants.DatagramMaxBytes;
        while (_slots.Count < target)
        {
            if (budget < bytes)
                return false;
            AllocateSlot();
            budget -= bytes;
        }

        return true;
    }

    private byte[] AllocateSlot()
    {
        var buf = GC.AllocateArray<byte>(ProtocolConstants.DatagramMaxBytes, pinned: true);
        _slots.Add(buf);
        return buf;
    }

    public void Clear()
    {
        Datagrams.Clear();
        Trains.Clear();
        TrainLength = 0;
        _slotCursor = 0;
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
