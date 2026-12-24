using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;

namespace ChristmasKrampus.Transport;

// Copied from FantasyPilotMike/Transport/PortIo.cs (send-train pieces, recvmmsg, native structs).
// Adapted: no PortBatch/OutboundDatagram; trains are passed as a span over the caller's buffer;
// GSO-off and send failures go to counters instead of StdoutStats/GameMetrics; EAGAIN/ENOBUFS waits
// are bounded by maxWaits (0 = never block, PLAN.md §3.4).

internal readonly record struct SendReport(int Datagrams, int Syscalls, int Failures);

/// <summary>
/// One viewer's tick as a contiguous train of equal-size segments in the send buffer.
/// The first <see cref="Segments"/> - 1 segments are <see cref="SegmentBytes"/> long; the last may be shorter.
/// </summary>
internal readonly record struct OutboundTrain(
    IPEndPoint Endpoint,
    int Offset,
    int Length,
    int Segments,
    int SegmentBytes);

/// <summary>Retained native vectors for <c>sendmmsg</c>. Grows to high water, then stays put.</summary>
internal sealed class SendVectors
{
    public Mmsghdr[] Msgs = new Mmsghdr[64];
    public Iovec[] Iovs = new Iovec[64];
    public byte[] Names = new byte[64 * 16];
    /// <summary>Per-message UDP_SEGMENT cmsg (24 bytes each).</summary>
    public byte[] Control = new byte[64 * 24];
    public int[] Segs = new int[64];
    /// <summary>Train index and first segment of each built train message (for retry after a GSO fallback).</summary>
    public int[] TrainIndex = new int[64];
    public int[] SegStart = new int[64];

    public void Ensure(int count)
    {
        if (count <= Msgs.Length)
            return;

        var n = Msgs.Length;
        while (n < count)
            n *= 2;

        Msgs = new Mmsghdr[n];
        Iovs = new Iovec[n];
        Names = new byte[n * 16];
        Control = new byte[n * 24];
        Segs = new int[n];
        TrainIndex = new int[n];
        SegStart = new int[n];
    }
}

/// <summary>Retained native vectors for <c>recvmmsg</c>. One per socket owner, reused every loop.</summary>
internal sealed class RecvVectors
{
    public const int Batch = 64;
    public const int DatagramBytes = 2048;
    public const int AddrBytes = 128;

    public readonly byte[] Buffers = new byte[Batch * DatagramBytes];
    public readonly byte[] Addrs = new byte[Batch * AddrBytes];
    public readonly Iovec[] Iovs = new Iovec[Batch];
    public readonly Mmsghdr[] Msgs = new Mmsghdr[Batch];
    public readonly int[] Lengths = new int[Batch];
    public readonly int[] AddrLengths = new int[Batch];
    public readonly EndpointId[] Ids = new EndpointId[Batch];

    public ReadOnlySpan<byte> Buffer(int index, int length) =>
        Buffers.AsSpan(index * DatagramBytes, length);

    public ReadOnlySpan<byte> Addr(int index, int length) =>
        Addrs.AsSpan(index * AddrBytes, length);
}

/// <summary>Linux UDP batch syscalls: <c>recvmmsg</c> in, <c>sendmmsg</c> with UDP_SEGMENT (GSO) out.</summary>
internal static partial class PortIo
{
    public const int RecvClosed = int.MinValue;
    /// <summary>Segment size of a train: DATA header 21 + STATE frame header 9 + 105 × 13 records.</summary>
    public const int TrainSegmentBytes = 1_395;

    private const int Eintr = 4;
    private const int Ebadf = 9;
    private const int Eagain = 11;
    private const int Eio = 5;
    private const int Einval = 22;
    private const int Enoprotoopt = 92;
    private const int Eopnotsupp = 95;
    private const int Enobufs = 105;
    private const int MsgDontWait = 0x40;
    private const short PollOut = 4;
    private const int TrainMaxGsoSegments = 64;
    private const int MaxMmsg = 1024;
    private const int GsoMaxBytes = 65000;
    /// <summary><c>MSG_WAITFORONE</c> (Linux): block for the first datagram, then return what is queued.</summary>
    private const int MsgWaitForOne = 0x10000;

    /// <summary>UDP GSO (<c>UDP_SEGMENT</c>). GSO=0 disables. A refusal turns it off for 10 s.</summary>
    private static volatile bool _gso = Environment.GetEnvironmentVariable("GSO") != "0";
    private static long _gsoRetryAt;
    private static long _gsoOffCount;
    private static long _sendFailed;

    internal static bool GsoEnabled => _gso;
    internal static long GsoOffCount => Interlocked.Read(ref _gsoOffCount);
    internal static long SendFailed => Interlocked.Read(ref _sendFailed);

    /// <summary>
    /// Receive up to <see cref="RecvVectors.Batch"/> datagrams in one <c>recvmmsg</c>.
    /// Returns the message count (0 only when <paramref name="nonBlocking"/> and the queue is empty),
    /// <see cref="RecvClosed"/>, or -1 on error.
    /// </summary>
    public static unsafe int RecvMmsg(int fd, RecvVectors vectors, bool nonBlocking = true)
    {
        const int batch = RecvVectors.Batch;
        fixed (byte* bufBase = vectors.Buffers)
        fixed (byte* addrBase = vectors.Addrs)
        fixed (Iovec* iovBase = vectors.Iovs)
        fixed (Mmsghdr* msgBase = vectors.Msgs)
        {
            while (true)
            {
                for (var i = 0; i < batch; i++)
                {
                    iovBase[i] = new Iovec
                    {
                        Base = (nint)(bufBase + i * RecvVectors.DatagramBytes),
                        Len = RecvVectors.DatagramBytes,
                    };
                    msgBase[i] = new Mmsghdr
                    {
                        Header = new Msghdr
                        {
                            Name = (nint)(addrBase + i * RecvVectors.AddrBytes),
                            NameLen = RecvVectors.AddrBytes,
                            Iov = (nint)(iovBase + i),
                            IovLen = 1,
                        },
                        Len = 0,
                    };
                }

                var rc = recvmmsg(fd, msgBase, (uint)batch, nonBlocking ? MsgDontWait : MsgWaitForOne, null);
                if (rc >= 0)
                {
                    for (var i = 0; i < rc; i++)
                    {
                        var msg = msgBase[i];
                        vectors.Lengths[i] = msg.Len == 0 ? 0 : (int)msg.Len;
                        var addrLen = (int)msg.Header.NameLen;
                        if (addrLen > RecvVectors.AddrBytes)
                            addrLen = RecvVectors.AddrBytes;
                        vectors.AddrLengths[i] = addrLen;
                        vectors.Ids[i] = default;
                        if (msg.Len > 0 && addrLen >= 8)
                        {
                            var addr = new ReadOnlySpan<byte>(addrBase + i * RecvVectors.AddrBytes, addrLen);
                            if (EndpointId.TryFromSockaddr(addr, out var id))
                                vectors.Ids[i] = id;
                        }
                    }

                    return rc;
                }

                var err = Marshal.GetLastPInvokeError();
                if (err == Eintr)
                    continue;
                if (err == Ebadf)
                    return RecvClosed;
                if (nonBlocking && err == Eagain)
                    return 0;
                return -1;
            }
        }
    }

    /// <summary>
    /// One sendmmsg entry per train chunk: a single iovec over contiguous segments with UDP_SEGMENT.
    /// <paramref name="maxWaits"/> bounds 1 ms poll waits on EAGAIN/ENOBUFS; 0 never blocks (unsent segments count as failures).
    /// </summary>
    public static unsafe SendReport SendTrainMmsg(int fd, byte[] trainBuffer, ReadOnlySpan<OutboundTrain> trains, SendVectors vectors,
        int sendBatch = 64, int flushBytes = 64 * 1024, int maxWaits = 0)
    {
        var sent = 0;
        var calls = 0;
        var failures = 0;
        var waits = 0;
        var gso = GsoNow();
        var trainIndex = 0;
        var segStart = 0;
        vectors.Ensure(sendBatch);

        fixed (byte* dataBase = trainBuffer)
        fixed (byte* nameBase = vectors.Names)
        fixed (byte* ctlBase = vectors.Control)
        fixed (Iovec* iovBase = vectors.Iovs)
        fixed (Mmsghdr* msgBase = vectors.Msgs)
        {
            while (trainIndex < trains.Length)
            {
                var built = 0;
                var builtBytes = 0;
                var scanTrain = trainIndex;
                var scanSeg = segStart;
                var gsoNow = gso;
                while (built < sendBatch && scanTrain < trains.Length)
                {
                    var tr = trains[scanTrain];
                    var maxSegs = Math.Min(TrainMaxGsoSegments, GsoMaxBytes / tr.SegmentBytes);
                    if (maxSegs < 1)
                        maxSegs = 1;
                    var remaining = tr.Segments - scanSeg;
                    var segs = gsoNow ? Math.Min(maxSegs, remaining) : 1;
                    var byteOffset = tr.Offset + scanSeg * tr.SegmentBytes;
                    var chunkLength = scanSeg + segs == tr.Segments
                        ? tr.Length - scanSeg * tr.SegmentBytes
                        : segs * tr.SegmentBytes;
                    if (built > 0 && builtBytes + chunkLength > flushBytes)
                        break;

                    var name = nameBase + built * 16;
                    if (!WriteLinuxSockaddr(name, tr.Endpoint))
                    {
                        failures += segs;
                        scanSeg += segs;
                        if (scanSeg >= tr.Segments)
                        {
                            scanTrain++;
                            scanSeg = 0;
                        }
                        continue;
                    }

                    iovBase[built] = new Iovec
                    {
                        Base = (nint)(dataBase + byteOffset),
                        Len = (nuint)chunkLength,
                    };
                    var msg = new Msghdr
                    {
                        Name = (nint)name,
                        NameLen = 16,
                        Iov = (nint)(iovBase + built),
                        IovLen = 1,
                    };
                    if (segs > 1 && gsoNow)
                    {
                        var ctl = ctlBase + built * 24;
                        *(nuint*)ctl = 18;              // cmsg_len = CMSG_LEN(2)
                        *(int*)(ctl + 8) = 17;          // SOL_UDP
                        *(int*)(ctl + 12) = 103;        // UDP_SEGMENT
                        *(ushort*)(ctl + 16) = (ushort)tr.SegmentBytes;
                        msg.Control = (nint)ctl;
                        msg.ControlLen = 24;
                    }

                    msgBase[built] = new Mmsghdr { Header = msg };
                    vectors.Segs[built] = segs;
                    vectors.TrainIndex[built] = scanTrain;
                    vectors.SegStart[built] = scanSeg;
                    built++;
                    builtBytes += chunkLength;
                    scanSeg += segs;
                    if (scanSeg >= tr.Segments)
                    {
                        scanTrain++;
                        scanSeg = 0;
                    }
                }

                if (built == 0)
                    break;

                var offset = 0;
                var retry = false;
                while (offset < built)
                {
                    var count = Math.Min(built - offset, MaxMmsg);
                    calls++;
                    var rc = sendmmsg(fd, msgBase + offset, (uint)count, MsgDontWait);
                    if (rc < 0)
                    {
                        var err = Marshal.GetLastPInvokeError();
                        if (err == Eintr)
                        {
                            calls--;
                            continue;
                        }

                        if (gsoNow && (err == Eio || err == Einval || err == Enoprotoopt || err == Eopnotsupp))
                        {
                            gso = false;
                            _gso = false;
                            Interlocked.Increment(ref _gsoOffCount);
                            _gsoRetryAt = Environment.TickCount64 + 10_000;
                            trainIndex = vectors.TrainIndex[offset];
                            segStart = vectors.SegStart[offset];
                            retry = true;
                            break;
                        }

                        if ((err == Eagain || err == Enobufs) && waits < maxWaits)
                        {
                            waits++;
                            WaitWritable(fd);
                            continue;
                        }

                        for (var m = offset; m < built; m++)
                            failures += vectors.Segs[m];
                        trainIndex = scanTrain;
                        segStart = scanSeg;
                        retry = true;
                        break;
                    }

                    if (rc == 0)
                    {
                        for (var m = offset; m < built; m++)
                            failures += vectors.Segs[m];
                        trainIndex = scanTrain;
                        segStart = scanSeg;
                        retry = true;
                        break;
                    }

                    for (var m = offset; m < offset + rc; m++)
                        sent += vectors.Segs[m];
                    offset += rc;
                }

                if (!retry)
                {
                    trainIndex = scanTrain;
                    segStart = scanSeg;
                }
            }
        }

        if (failures > 0)
            Interlocked.Add(ref _sendFailed, failures);
        return new SendReport(sent, calls, failures);
    }

    private static bool GsoNow()
    {
        if (!_gso && Environment.GetEnvironmentVariable("GSO") != "0" && Environment.TickCount64 >= Volatile.Read(ref _gsoRetryAt))
            _gso = true;
        return _gso;
    }

    private static unsafe void WaitWritable(int fd)
    {
        var pollFd = new PollFd { Fd = fd, Events = PollOut };
        poll(&pollFd, 1, 1);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PollFd
    {
        public int Fd;
        public short Events;
        public short Revents;
    }

    internal static bool WriteSockaddr(Span<byte> dest, IPEndPoint endpoint)
    {
        if (!TryAddress(endpoint, out var a0, out var a1, out var a2, out var a3))
            return false;

        dest[0] = 2; // AF_INET, Linux layout
        dest[1] = 0;
        var port = (ushort)endpoint.Port;
        dest[2] = (byte)(port >> 8);
        dest[3] = (byte)port;
        dest[4] = a0;
        dest[5] = a1;
        dest[6] = a2;
        dest[7] = a3;
        dest[8..16].Clear();
        return true;
    }

    private static unsafe bool WriteLinuxSockaddr(byte* dest, IPEndPoint endpoint) =>
        WriteSockaddr(new Span<byte>(dest, 16), endpoint);

    private static bool TryAddress(IPEndPoint endpoint, out byte a0, out byte a1, out byte a2, out byte a3)
    {
        a0 = a1 = a2 = a3 = 0;
        Span<byte> raw = stackalloc byte[16];
        if (endpoint.Address.AddressFamily != AddressFamily.InterNetwork
            || !endpoint.Address.TryWriteBytes(raw, out var written)
            || written != 4)
            return false;

        a0 = raw[0];
        a1 = raw[1];
        a2 = raw[2];
        a3 = raw[3];
        return true;
    }

    [LibraryImport("libc", SetLastError = true, EntryPoint = "poll")]
    private static unsafe partial int poll(PollFd* fds, nuint nfds, int timeout);

    [LibraryImport("libc", SetLastError = true, EntryPoint = "recvmmsg")]
    private static unsafe partial int recvmmsg(int fd, Mmsghdr* msgvec, uint vlen, int flags, void* timeout);

    [LibraryImport("libc", SetLastError = true, EntryPoint = "sendmmsg")]
    private static unsafe partial int sendmmsg(int fd, Mmsghdr* msgvec, uint vlen, int flags);
}

[StructLayout(LayoutKind.Explicit, Size = 16)]
internal struct Iovec
{
    [FieldOffset(0)] public nint Base;
    [FieldOffset(8)] public nuint Len;
}

[StructLayout(LayoutKind.Explicit, Size = 56)]
internal struct Msghdr
{
    [FieldOffset(0)] public nint Name;
    [FieldOffset(8)] public uint NameLen;
    [FieldOffset(16)] public nint Iov;
    [FieldOffset(24)] public nuint IovLen;
    [FieldOffset(32)] public nint Control;
    [FieldOffset(40)] public nuint ControlLen;
    [FieldOffset(48)] public int Flags;
}

[StructLayout(LayoutKind.Explicit, Size = 64)]
internal struct Mmsghdr
{
    [FieldOffset(0)] public Msghdr Header;
    [FieldOffset(56)] public uint Len;
}
