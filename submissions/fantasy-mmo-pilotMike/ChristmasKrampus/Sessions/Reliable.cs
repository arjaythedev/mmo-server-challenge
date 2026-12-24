using ChristmasKrampus.Contracts;

namespace ChristmasKrampus.Sessions;

/// <summary>
/// Worker-private pool of 1,400-byte buffers for reliable chunks (out) and out-of-order client bodies (in).
/// Grows to high water, then every rent is a pop.
/// </summary>
internal sealed class ChunkPool
{
    public const int BufferBytes = ProtocolConstants.DatagramMaxBytes;

    private readonly Stack<byte[]> _free = new(1024);

    public int Allocated { get; private set; }

    public byte[] Rent()
    {
        if (_free.TryPop(out var b))
            return b;
        Allocated++;
        return new byte[BufferBytes];
    }

    public void Return(byte[] buffer) => _free.Push(buffer);

    /// <summary>Pre-allocate so the first join wave does not allocate.</summary>
    public void Reserve(int count)
    {
        while (_free.Count < count)
        {
            Allocated++;
            _free.Push(new byte[BufferBytes]);
        }
    }
}

/// <summary>One reliable chunk (whole frames, ≤ REL_MAX) queued until acked.</summary>
internal struct OutChunk
{
    public uint Seq;
    public byte[] Body;
    public int Length;
    /// <summary>Tick of the snapshot that last carried it. Due again at <c>SentTick + 5</c>.</summary>
    public uint SentTick;
    public bool Sent;
}

/// <summary>
/// Outbound reliable queue of one session, oldest first (ring). Ported from the old server's
/// <c>Outbound</c> list + <c>TrimAcked</c>: chunks below the peer's ack are dropped, the rest stay
/// until acked or the session closes. Nothing is sent between ticks: a chunk rides the snapshot of
/// the tick it was created on, and again at least 5 ticks after each snapshot that carried it.
/// </summary>
internal sealed class OutQueue
{
    /// <summary>
    /// Fixed ring size; the queue never grows. Derived from the 512 KB unacked rule (Plan.md §7.2): at most
    /// ceil(512 KiB / 1,300 B) = 404 full chunks fit under the byte cap, so the byte rule decides the drop for
    /// full chunks. A session that fills the ring with smaller chunks (one per tick at most, plus a burst's
    /// full chunks) has not acked for 20+ s of resend cycles and is dropped through the same path.
    /// </summary>
    public const int MaxChunks = (ProtocolConstants.MaxUnackedReliableBytes + ProtocolConstants.ReliableGroupMaxBytes - 1)
                                 / ProtocolConstants.ReliableGroupMaxBytes;

    private readonly OutChunk[] _items = new OutChunk[MaxChunks];
    private int _head;

    private static int Wrap(int i) => i >= MaxChunks ? i - MaxChunks : i;

    public int Count { get; private set; }

    /// <summary>Unacked body bytes. Past 512 KB the session is dropped.</summary>
    public long UnackedBytes { get; private set; }

    public ref OutChunk this[int index] => ref _items[Wrap(_head + index)];

    /// <summary>Queue a chunk. False (nothing queued) when the ring is full: the caller drops the session.</summary>
    public bool Push(uint seq, ReadOnlySpan<byte> body, ChunkPool pool)
    {
        if (Count == _items.Length)
            return false;
        var buf = pool.Rent();
        body.CopyTo(buf);
        ref var c = ref _items[Wrap(_head + Count)];
        c.Seq = seq;
        c.Body = buf;
        c.Length = body.Length;
        c.SentTick = 0;
        c.Sent = false;
        Count++;
        UnackedBytes += body.Length;
        return true;
    }

    /// <summary>Drop every chunk with <c>Seq &lt; ack</c> (the peer has everything below its ack).</summary>
    public void TrimBelow(uint ack, ChunkPool pool)
    {
        while (Count > 0)
        {
            ref var c = ref _items[_head];
            if (c.Seq >= ack)
                break;
            pool.Return(c.Body);
            UnackedBytes -= c.Length;
            c = default;
            _head = Wrap(_head + 1);
            Count--;
        }
    }

    public void Clear(ChunkPool pool)
    {
        while (Count > 0)
        {
            ref var c = ref _items[_head];
            pool.Return(c.Body);
            c = default;
            _head = Wrap(_head + 1);
            Count--;
        }

        _head = 0;
        UnackedBytes = 0;
    }

    /// <summary>True when the chunk rides the snapshot of <paramref name="tick"/>: never sent, or 5+ ticks since.</summary>
    public static bool IsDue(in OutChunk c, uint tick) =>
        !c.Sent || tick - c.SentTick >= (uint)ProtocolConstants.ReliableResendTicks;
}

/// <summary>
/// Client bodies that arrived ahead of the cursor (ported from <c>ReliablePipe.ParkOoo</c>): kept until the
/// gap closes, at most <see cref="MaxBuffered"/> (the old server's cap). A full buffer drops the newcomer;
/// the client resends it.
/// </summary>
internal sealed class OooBuffer
{
    public const int MaxBuffered = 256;

    /// <summary>Entries held without growing. Past this (a loss burst of 16+ bodies) the arrays double, up to 256.</summary>
    public const int InitialCapacity = 16;

    private uint[] _seq = new uint[InitialCapacity];
    private byte[][] _body = new byte[InitialCapacity][];
    private int[] _len = new int[InitialCapacity];

    public int Count { get; private set; }

    public bool Contains(uint seq)
    {
        for (var i = 0; i < Count; i++)
        {
            if (_seq[i] == seq)
                return true;
        }

        return false;
    }

    /// <summary>Store a copy of <paramref name="body"/> for <paramref name="seq"/>. Duplicates and overflow are ignored.</summary>
    public bool Store(uint seq, ReadOnlySpan<byte> body, ChunkPool pool)
    {
        if (Contains(seq) || Count >= MaxBuffered || body.Length > ChunkPool.BufferBytes)
            return false;
        if (Count == _seq.Length)
        {
            Array.Resize(ref _seq, Count * 2);
            Array.Resize(ref _body, Count * 2);
            Array.Resize(ref _len, Count * 2);
        }

        var buf = pool.Rent();
        body.CopyTo(buf);
        _seq[Count] = seq;
        _body[Count] = buf;
        _len[Count] = body.Length;
        Count++;
        return true;
    }

    /// <summary>Remove the body for <paramref name="seq"/>. Caller returns <paramref name="buffer"/> to the pool.</summary>
    public bool TryTake(uint seq, out byte[] buffer, out int length)
    {
        for (var i = 0; i < Count; i++)
        {
            if (_seq[i] != seq)
                continue;
            buffer = _body[i];
            length = _len[i];
            var last = Count - 1;
            _seq[i] = _seq[last];
            _body[i] = _body[last];
            _len[i] = _len[last];
            _body[last] = null!;
            Count = last;
            return true;
        }

        buffer = null!;
        length = 0;
        return false;
    }

    public void Clear(ChunkPool pool)
    {
        for (var i = 0; i < Count; i++)
        {
            pool.Return(_body[i]);
            _body[i] = null!;
        }

        Count = 0;
    }
}

/// <summary>Reliable chunking helpers (ported from <c>SnapshotPacker.SplitReliableChunks</c> / <c>EnqueueReliableScratch</c>).</summary>
internal static class ReliableChunks
{
    /// <summary>
    /// Split this tick's reliable frames into chunks of whole frames (≤ REL_MAX) and queue each under the
    /// session's next sequence number. Returns false when the unacked backlog passed 512 KB or the fixed
    /// chunk ring is full: the caller drops the session (Plan.md §7.2).
    /// </summary>
    public static bool Enqueue(Session s, ReadOnlySpan<byte> frames, ChunkPool pool)
    {
        var start = 0;
        while (start < frames.Length)
        {
            var len = Next(frames, start);
            if (len == 0)
                break;
            if (!s.Out.Push(s.SendNext++, frames.Slice(start, len), pool))
                return false;
            start += len;
        }

        return s.Out.UnackedBytes <= ProtocolConstants.MaxUnackedReliableBytes;
    }

    /// <summary>
    /// Length of the next chunk of whole frames starting at <paramref name="start"/>, at most REL_MAX bytes
    /// unless a single frame is larger (never the case for core frames). 0 at the end.
    /// </summary>
    public static int Next(ReadOnlySpan<byte> frames, int start)
    {
        var cursor = start;
        while (cursor < frames.Length)
        {
            if (frames.Length - cursor < 2)
                break;
            var frameBytes = 2 + (frames[cursor] | (frames[cursor + 1] << 8));
            if (cursor + frameBytes > frames.Length)
                break;
            if (cursor > start && cursor + frameBytes - start > ProtocolConstants.ReliableGroupMaxBytes)
                break;
            cursor += frameBytes;
        }

        return cursor - start;
    }
}
