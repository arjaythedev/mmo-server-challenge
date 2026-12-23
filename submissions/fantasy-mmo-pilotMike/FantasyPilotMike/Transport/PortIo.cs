using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using FantasyPilotMike.Hosting;

namespace FantasyPilotMike.Transport;

internal readonly record struct SendReport(int Datagrams, int Syscalls, int Failures);

/// <summary>Retained native vectors for <c>sendmmsg</c>. Grows to high water, then stays put.</summary>
internal sealed class SendVectors
{
    public Mmsghdr[] Msgs = new Mmsghdr[64];
    public Iovec[] Iovs = new Iovec[64];
    public byte[] Names = new byte[64 * 16];
    /// <summary>Per-message UDP_SEGMENT cmsg (24 bytes each) and the datagram span each message carries.</summary>
    public byte[] Control = new byte[64 * 24];
    public int[] First = new int[64];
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
        First = new int[n];
        Segs = new int[n];
        TrainIndex = new int[n];
        SegStart = new int[n];
    }
}

/// <summary>Retained native vectors for <c>recvmmsg</c>. One per ingress port, reused every loop.</summary>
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

/// <summary>
/// Blocking UDP syscalls for one bound socket.
/// Linux egress uses <c>sendmmsg</c>, Linux ingress uses <c>recvmmsg</c> (up to 64 datagrams
/// per syscall). macOS egress uses one <c>sendto</c> per datagram and one <c>recvfrom</c>.
/// Both write straight from the retained batch slots.
/// </summary>
internal static partial class PortIo
{
    public const int RecvClosed = int.MinValue;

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
    private static readonly int TrainSendBatch = ReadPositive("TRAIN_BATCH", 64);
    private static readonly int TrainFlushBytes = ReadPositive("TRAIN_FLUSH_BYTES", 64 * 1024);
    private const int TrainMaxGsoSegments = 64;

    private static int ReadPositive(string name, int fallback) =>
        int.TryParse(Environment.GetEnvironmentVariable(name), out var v) && v > 0 ? v : fallback;
    private const int MaxMmsg = 1024;
    /// <summary>
    /// <c>MSG_WAITFORONE</c> (Linux): a blocking <c>recvmmsg</c> without it waits until
    /// all <see cref="RecvVectors.Batch"/> datagrams arrive, so a quiet port's inputs sit
    /// in the kernel until enough traffic accumulates. With it, the call blocks for the
    /// first datagram and then returns everything already queued (up to the batch).
    /// </summary>
    private const int MsgWaitForOne = 0x10000;

    /// <summary>
    /// Linux: receive up to <see cref="RecvVectors.Batch"/> datagrams in one <c>recvmmsg</c>.
    /// Blocks until at least one datagram arrives (never until the batch is full).
    /// Returns the message count (&gt;= 1; 0 only when <c>nonBlocking</c> and the queue is empty), <see cref="RecvClosed"/>, or -1 on error.
    /// Each message's length, sockaddr length, and <see cref="EndpointId"/> are stored in
    /// <paramref name="vectors"/>.
    /// </summary>
    public static unsafe int RecvMmsg(Socket socket, RecvVectors vectors, bool nonBlocking = false)
    {
        int fd;
        try
        {
            fd = (int)socket.Handle;
        }
        catch (ObjectDisposedException)
        {
            return RecvClosed;
        }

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

    public static unsafe int RecvFrom(Socket socket, Span<byte> buffer, Span<byte> addrBuf, out EndpointId id)
    {
        id = default;
        int fd;
        try
        {
            fd = (int)socket.Handle;
        }
        catch (ObjectDisposedException)
        {
            return RecvClosed;
        }

        if (addrBuf.Length < 16)
            return -1;

        int rc;
        var addrLen = addrBuf.Length;
        fixed (byte* buf = buffer)
        fixed (byte* addr = addrBuf)
        {
            while (true)
            {
                addrLen = addrBuf.Length;
                rc = (int)recvfrom(fd, buf, (nuint)buffer.Length, 0, addr, &addrLen);
                if (rc >= 0)
                    break;

                var err = Marshal.GetLastPInvokeError();
                if (err == Eintr)
                    continue;
                if (err == Ebadf)
                    return RecvClosed;
                return -1;
            }
        }

        if (rc == 0)
            return 0;
        if (addrLen < 8 || !EndpointId.TryFromSockaddr(addrBuf[..addrLen], out id))
            return -1;
        return rc;
    }

    public static SendReport Send(Socket socket, PortBatch batch, SendVectors vectors)
    {
        if (batch.Datagrams.Count == 0 && batch.Trains.Count == 0)
            return default;

        int fd;
        try
        {
            fd = (int)socket.Handle;
        }
        catch (ObjectDisposedException)
        {
            var failed = batch.Trains.Count > 0 ? TrainDatagramCount(batch) : batch.Datagrams.Count;
            return new SendReport(0, 0, failed);
        }

        if (batch.Trains.Count > 0)
        {
            if (OperatingSystem.IsLinux())
                return SendTrainMmsg(fd, batch, vectors);
            return SendTrainsEach(fd, batch);
        }

        if (OperatingSystem.IsLinux())
            return SendMmsg(fd, batch.Datagrams, vectors);
        return SendEach(fd, batch.Datagrams);
    }

    private static int TrainDatagramCount(PortBatch batch)
    {
        var n = 0;
        for (var i = 0; i < batch.Trains.Count; i++)
            n += batch.Trains[i].Segments;
        return n;
    }

    /// <summary>One sendmmsg entry per viewer train chunk: a single iovec over contiguous segments with UDP_SEGMENT.</summary>
    private static unsafe SendReport SendTrainMmsg(int fd, PortBatch batch, SendVectors vectors)
    {
        var trains = batch.Trains;
        var sent = 0;
        var sentMessages = 0;
        var calls = 0;
        var failures = 0;
        var waits = 0;
        var gso = GsoNow();
        var trainIndex = 0;
        var segStart = 0;
        vectors.Ensure(TrainSendBatch);
        var trainBuffer = batch.TrainBuffer;

        fixed (byte* dataBase = trainBuffer)
        fixed (byte* nameBase = vectors.Names)
        fixed (byte* ctlBase = vectors.Control)
        fixed (Iovec* iovBase = vectors.Iovs)
        fixed (Mmsghdr* msgBase = vectors.Msgs)
        {
            while (trainIndex < trains.Count)
            {
                var built = 0;
                var builtBytes = 0;
                var scanTrain = trainIndex;
                var scanSeg = segStart;
                var gsoNow = gso;
                while (built < TrainSendBatch && scanTrain < trains.Count)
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
                    if (built > 0 && builtBytes + chunkLength > TrainFlushBytes)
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
                        *(nuint*)ctl = 18;
                        *(int*)(ctl + 8) = 17;
                        *(int*)(ctl + 12) = 103;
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
                            StdoutStats.NoteGsoOff(err);
                            _gsoRetryAt = Environment.TickCount64 + 10_000;
                            trainIndex = vectors.TrainIndex[offset];
                            segStart = vectors.SegStart[offset];
                            retry = true;
                            break;
                        }

                        if (err == Eagain || err == Enobufs)
                        {
                            waits++;
                            if (waits <= 4)
                            {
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
                    sentMessages += rc;
                    offset += rc;
                }

                if (!retry)
                {
                    trainIndex = scanTrain;
                    segStart = scanSeg;
                }
            }
        }

        if (StatTimer is not null)
        {
            Interlocked.Add(ref _statDatagrams, sent);
            Interlocked.Add(ref _statMessages, sentMessages);
        }

        if (failures > 0)
            GameMetrics.NoteUdpSendFailed(failures);
        return new SendReport(sent, calls, failures);
    }

    private static unsafe SendReport SendTrainsEach(int fd, PortBatch batch)
    {
        var sent = 0;
        var calls = 0;
        var failures = 0;
        var trainBuffer = batch.TrainBuffer;
        fixed (byte* dataBase = trainBuffer)
        {
            for (var t = 0; t < batch.Trains.Count; t++)
            {
                var tr = batch.Trains[t];
                for (var seg = 0; seg < tr.Segments; seg++)
                {
                    var offset = tr.Offset + seg * tr.SegmentBytes;
                    var length = seg == tr.Segments - 1
                        ? tr.Length - seg * tr.SegmentBytes
                        : tr.SegmentBytes;
                    calls++;
                    var rc = SendTo(fd, dataBase + offset, length, tr.Endpoint);
                    if (rc == length)
                        sent++;
                    else
                        failures++;
                }
            }
        }

        if (failures > 0)
            GameMetrics.NoteUdpSendFailed(failures);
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

    [LibraryImport("libc", SetLastError = true, EntryPoint = "poll")]
    private static unsafe partial int poll(PollFd* fds, nuint nfds, int timeout);

    private static unsafe SendReport SendEach(int fd, List<OutboundDatagram> datagrams)
    {
        var sent = 0;
        var calls = 0;
        var failures = 0;
        for (int i = 0; i < datagrams.Count; i++)
        {
            var datagram = datagrams[i];
            calls++;
            if (datagram.Buffer is null || datagram.Endpoint is null || datagram.Length <= 0)
            {
                failures++;
                continue;
            }

            fixed (byte* payload = datagram.Buffer)
            {
                var rc = SendTo(fd, payload, datagram.Length, datagram.Endpoint);
                if (rc == datagram.Length)
                    sent++;
                else
                    failures++;
            }
        }

        if (failures > 0)
            GameMetrics.NoteUdpSendFailed(failures);
        return new SendReport(sent, calls, failures);
    }

    /// <summary>UDP GSO (<c>UDP_SEGMENT</c>): same-destination runs go out as one message. GSO=0 disables.</summary>
    private static volatile bool _gso = Environment.GetEnvironmentVariable("GSO") != "0";
    private static readonly int _padMax = int.TryParse(Environment.GetEnvironmentVariable("GSO_PAD"), out var pad) ? Math.Max(0, pad) : 0;
    private static long _gsoRetryAt;
    private const int GsoMaxSegs = 64;
    private const int GsoMaxBytes = 65000;

    internal static bool GsoEnabled => _gso;

    private static long _statMessages, _statDatagrams, _statPadBytes;
    private static readonly Timer? StatTimer = Environment.GetEnvironmentVariable("GSO_STATS") == "1"
        ? new Timer(_ =>
        {
            var m = Interlocked.Exchange(ref _statMessages, 0);
            var d = Interlocked.Exchange(ref _statDatagrams, 0);
            var pb = Interlocked.Exchange(ref _statPadBytes, 0);
            if (d > 0)
                Console.WriteLine($"gso stats datagrams={d} messages={m} per_msg={(double)d / Math.Max(1, m):F2} pad_bytes={pb}");
        }, null, 5000, 5000)
        : null;

    private static unsafe SendReport SendMmsg(int fd, List<OutboundDatagram> datagrams, SendVectors vectors)
    {
        vectors.Ensure(datagrams.Count);
        var sent = 0;
        var calls = 0;
        var failures = 0;
        var from = 0;
        var msgCount = 0;

        while (from < datagrams.Count)
        {
            // A refusal turns GSO off, but not for good: try again after 10 s (and log every flip).
            if (!_gso && Environment.GetEnvironmentVariable("GSO") != "0" && Environment.TickCount64 >= Volatile.Read(ref _gsoRetryAt))
                _gso = true;
            var gso = _gso;
            var built = BuildMessages(datagrams, from, vectors, gso, ref failures);
            if (built == 0)
                break;
            msgCount += built;

            var offset = 0;
            var retry = false;
            fixed (Mmsghdr* msgBase = vectors.Msgs)
            {
                while (offset < built)
                {
                    var count = Math.Min(built - offset, MaxMmsg);
                    calls++;
                    var rc = sendmmsg(fd, msgBase + offset, (uint)count, 0);
                    if (rc < 0)
                    {
                        var err = Marshal.GetLastPInvokeError();
                        if (err == Eintr)
                        {
                            calls--;
                            continue;
                        }

                        if (gso && (err == 5 || err == 22 || err == 92 || err == 95))
                        {
                            // Kernel or device refuses UDP_SEGMENT. Resume without it.
                            _gso = false;
                            StdoutStats.NoteGsoOff(err);
                            _gsoRetryAt = Environment.TickCount64 + 10_000;
                            from = vectors.First[offset];
                            retry = true;
                            break;
                        }

                        for (var m = offset; m < built; m++)
                            failures += vectors.Segs[m];
                        break;
                    }

                    if (rc == 0)
                    {
                        for (var m = offset; m < built; m++)
                            failures += vectors.Segs[m];
                        break;
                    }

                    for (var m = offset; m < offset + rc; m++)
                        sent += vectors.Segs[m];
                    offset += rc;
                }
            }

            if (!retry)
                break;
        }

        if (StatTimer is not null)
        {
            Interlocked.Add(ref _statDatagrams, sent);
            Interlocked.Add(ref _statMessages, msgCount);
        }

        if (failures > 0)
            GameMetrics.NoteUdpSendFailed(failures);
        return new SendReport(sent, calls, failures);
    }

    /// <summary>
    /// Builds messages for datagrams[from..]. With GSO, consecutive datagrams to the same endpoint
    /// become one message when every one but the last has the first one's length and the last is not longer.
    /// </summary>
    private static unsafe int BuildMessages(List<OutboundDatagram> datagrams, int from, SendVectors vectors, bool gso, ref int failures)
    {
        var built = 0;
        fixed (byte* nameBase = vectors.Names)
        fixed (byte* ctlBase = vectors.Control)
        fixed (Iovec* iovBase = vectors.Iovs)
        fixed (Mmsghdr* msgBase = vectors.Msgs)
        {
            var i = from;
            while (i < datagrams.Count)
            {
                var d = datagrams[i];
                var name = nameBase + (built * 16);
                if (d.Pinned == IntPtr.Zero || d.Endpoint is null || !WriteLinuxSockaddr(name, d.Endpoint))
                {
                    failures++;
                    i++;
                    continue;
                }

                // Same-endpoint datagrams are consecutive (one session packs together). UDP does not
                // order them, so send the biggest first: equal sizes then merge into one GSO message
                // with at most one shorter tail, instead of breaking at every small reliable datagram.
                var group = 1;
                if (gso)
                {
                    while (i + group < datagrams.Count && group < GsoMaxSegs
                        && ReferenceEquals(datagrams[i + group].Endpoint, d.Endpoint)
                        && datagrams[i + group].Pinned != IntPtr.Zero && datagrams[i + group].Length > 0)
                        group++;
                }

                if (group == 1)
                {
                    iovBase[i] = new Iovec { Base = d.Pinned, Len = (nuint)d.Length };
                    msgBase[built] = BuildOne(name, iovBase + i, 1, 0, ctlBase + (built * 24));
                    vectors.First[built] = i;
                    vectors.Segs[built] = 1;
                    built++;
                    i++;
                    continue;
                }

                Span<int> order = stackalloc int[GsoMaxSegs];
                for (var k = 0; k < group; k++)
                    order[k] = i + k;
                for (var k = 1; k < group; k++) // stable insertion sort, longest first
                {
                    var cur = order[k];
                    var len = datagrams[cur].Length;
                    var m = k - 1;
                    while (m >= 0 && datagrams[order[m]].Length < len)
                    {
                        order[m + 1] = order[m];
                        m--;
                    }

                    order[m + 1] = cur;
                }

                for (var k = 0; k < group; k++)
                    iovBase[i + k] = new Iovec { Base = datagrams[order[k]].Pinned, Len = (nuint)datagrams[order[k]].Length };

                var pos = 0;
                while (pos < group)
                {
                    var size = datagrams[order[pos]].Length;
                    var n = 1;
                    var bytes = size;
                    // Absorb equal sizes, and with GSO_PAD also slightly shorter ones, zero-padded up to
                    // the run size (PROTOCOL: a DATA datagram's unreliable tail may end in zero bytes).
                    while (pos + n < group && bytes + size <= GsoMaxBytes)
                    {
                        var next = order[pos + n];
                        var len = datagrams[next].Length;
                        if (len != size)
                        {
                            if (size - len > _padMax)
                                break;
                            PadTo(datagrams[next], size);
                            iovBase[i + pos + n].Len = (nuint)size;
                        }

                        bytes += size;
                        n++;
                    }

                    if (pos + n < group && datagrams[order[pos + n]].Length < size && bytes + datagrams[order[pos + n]].Length <= GsoMaxBytes)
                        n++; // one shorter tail is allowed

                    var nm = nameBase + (built * 16);
                    if (nm != name)
                        Buffer.MemoryCopy(name, nm, 16, 16);
                    msgBase[built] = BuildOne(nm, iovBase + i + pos, n, size, ctlBase + (built * 24));
                    vectors.First[built] = i;
                    vectors.Segs[built] = n;
                    built++;
                    pos += n;
                }

                i += group;
                continue;
            }
        }

        return built;
    }

    private static void PadTo(in OutboundDatagram d, int size)
    {
        d.Buffer.AsSpan(d.Length, size - d.Length).Clear();
        if (StatTimer is not null)
            Interlocked.Add(ref _statPadBytes, size - d.Length);
    }

    private static unsafe Mmsghdr BuildOne(byte* name, Iovec* iov, int segs, int gsoSize, byte* ctl)
    {
        var msg = new Msghdr { Name = (nint)name, NameLen = 16, Iov = (nint)iov, IovLen = (nuint)segs };
        if (segs > 1)
        {
            *(nuint*)ctl = 18;              // cmsg_len = CMSG_LEN(2)
            *(int*)(ctl + 8) = 17;          // SOL_UDP
            *(int*)(ctl + 12) = 103;        // UDP_SEGMENT
            *(ushort*)(ctl + 16) = (ushort)gsoSize;
            msg.Control = (nint)ctl;
            msg.ControlLen = 24;
        }

        return new Mmsghdr { Header = msg };
    }

    private static unsafe int SendTo(int fd, byte* payload, int length, IPEndPoint endpoint)
    {
        Span<byte> addr = stackalloc byte[16];
        if (!WriteSockaddr(addr, endpoint))
            return -1;

        fixed (byte* addrPtr = addr)
        {
            while (true)
            {
                var rc = (int)sendto(fd, payload, (nuint)length, 0, addrPtr, 16);
                if (rc >= 0)
                    return rc;
                if (Marshal.GetLastPInvokeError() != Eintr)
                    return -1;
            }
        }
    }

    private static bool WriteSockaddr(Span<byte> dest, IPEndPoint endpoint)
    {
        if (!TryAddress(endpoint, out var a0, out var a1, out var a2, out var a3))
            return false;

        if (OperatingSystem.IsLinux())
        {
            dest[0] = 2;
            dest[1] = 0;
        }
        else
        {
            dest[0] = 16;
            dest[1] = 2;
        }

        var port = (ushort)endpoint.Port;
        dest[2] = (byte)(port >> 8);
        dest[3] = (byte)port;
        dest[4] = a0;
        dest[5] = a1;
        dest[6] = a2;
        dest[7] = a3;
        dest[8] = 0;
        dest[9] = 0;
        dest[10] = 0;
        dest[11] = 0;
        dest[12] = 0;
        dest[13] = 0;
        dest[14] = 0;
        dest[15] = 0;
        return true;
    }

    private static unsafe bool WriteLinuxSockaddr(byte* dest, IPEndPoint endpoint)
    {
        Span<byte> addr = stackalloc byte[16];
        if (!WriteSockaddr(addr, endpoint))
            return false;
        for (var i = 0; i < 16; i++)
            dest[i] = addr[i];
        return true;
    }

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

    [LibraryImport("libc", SetLastError = true, EntryPoint = "recvfrom")]
    private static unsafe partial nint recvfrom(int fd, byte* buf, nuint len, int flags, byte* src, int* addrLen);

    [LibraryImport("libc", SetLastError = true, EntryPoint = "recvmmsg")]
    private static unsafe partial int recvmmsg(int fd, Mmsghdr* msgvec, uint vlen, int flags, void* timeout);

    [LibraryImport("libc", SetLastError = true, EntryPoint = "sendto")]
    private static unsafe partial nint sendto(int fd, byte* buf, nuint len, int flags, byte* dest, int addrLen);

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
