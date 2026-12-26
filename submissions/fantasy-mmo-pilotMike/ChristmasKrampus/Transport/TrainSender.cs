using System.Runtime.InteropServices;

namespace ChristmasKrampus.Transport;

/// <summary>
/// One viewer's tick as a contiguous train of equal-size segments in the worker's send buffer
/// (<see cref="PortIo.TrainSegmentBytes"/> each; only the last may be shorter).
/// </summary>
internal struct Train
{
    public EndpointId To;
    public int Offset;
    public int Length;
    public int Segments;
}

/// <summary>Counters returned by a flush.</summary>
internal struct SendCounts
{
    public int Datagrams;
    public int Failed;
    public int Syscalls;
}

/// <summary>
/// <c>sendmmsg</c> with UDP_SEGMENT (GSO) for trains: one message per train chunk of up to 46 segments
/// (65,000 B), a single iovec over contiguous segments. Adapted from <c>PortIo.SendTrainMmsg</c> with an
/// inline sockaddr from <see cref="EndpointId"/>. Never blocks (<c>MSG_DONTWAIT</c>): EAGAIN / ENOBUFS count
/// the rest of the call as failed. GSO refusal (EIO, EINVAL, ENOPROTOOPT, EOPNOTSUPP) falls back to one datagram
/// per message for 10 s on this sender only: one sender per port, each used by one worker, so the state is
/// worker-private (no shared flag; a refusal on one port does not change the others).
/// </summary>
internal sealed unsafe partial class TrainSender
{
    public const int Batch = 256;
    private const int SegmentBytes = PortIo.TrainSegmentBytes;
    private const int MaxGsoSegments = 64;
    private const int GsoMaxBytes = 65000;
    private const int MsgDontWait = 0x40;
    private const int Eintr = 4, Eio = 5, Einval = 22, Enoprotoopt = 92, Eopnotsupp = 95;

    private static readonly bool GsoAllowed = Environment.GetEnvironmentVariable("GSO") != "0";
    private bool _gso = GsoAllowed;
    private long _gsoRetryAt;

    private readonly Mmsghdr* _msgs;
    private readonly Iovec* _iovs;
    private readonly byte* _names;
    private readonly byte* _ctl;
    private readonly int* _segs;
    private readonly int* _trainIndex;
    private readonly int* _segStart;

    public TrainSender()
    {
        _msgs = (Mmsghdr*)NativeMemory.AllocZeroed((nuint)(Batch * sizeof(Mmsghdr)));
        _iovs = (Iovec*)NativeMemory.AllocZeroed((nuint)(Batch * sizeof(Iovec)));
        _names = (byte*)NativeMemory.AllocZeroed((nuint)(Batch * 16));
        _ctl = (byte*)NativeMemory.AllocZeroed((nuint)(Batch * 24));
        _segs = (int*)NativeMemory.AllocZeroed((nuint)(Batch * sizeof(int)));
        _trainIndex = (int*)NativeMemory.AllocZeroed((nuint)(Batch * sizeof(int)));
        _segStart = (int*)NativeMemory.AllocZeroed((nuint)(Batch * sizeof(int)));
    }

    public bool GsoEnabled => _gso;

    /// <summary>Times this sender turned GSO off after a refusal.</summary>
    public long GsoOffCount { get; private set; }

    public SendCounts Send(int fd, byte[] buffer, ReadOnlySpan<Train> trains)
    {
        var counts = default(SendCounts);
        if (!_gso && GsoAllowed && Environment.TickCount64 >= _gsoRetryAt)
            _gso = true;
        var gso = _gso;
        var trainIndex = 0;
        var segStart = 0;
        fixed (byte* data = buffer)
        {
            while (trainIndex < trains.Length)
            {
                var built = 0;
                var scanTrain = trainIndex;
                var scanSeg = segStart;
                while (built < Batch && scanTrain < trains.Length)
                {
                    ref readonly var tr = ref trains[scanTrain];
                    var maxSegs = Math.Min(MaxGsoSegments, GsoMaxBytes / SegmentBytes);
                    var remaining = tr.Segments - scanSeg;
                    var segs = gso ? Math.Min(maxSegs, remaining) : 1;
                    var byteOffset = tr.Offset + scanSeg * SegmentBytes;
                    var chunkLength = scanSeg + segs == tr.Segments
                        ? tr.Length - scanSeg * SegmentBytes
                        : segs * SegmentBytes;
                    var name = _names + built * 16;
                    tr.To.WriteSockaddr(new Span<byte>(name, 16));
                    _iovs[built] = new Iovec { Base = (nint)(data + byteOffset), Len = (nuint)chunkLength };
                    var msg = new Msghdr
                    {
                        Name = (nint)name,
                        NameLen = 16,
                        Iov = (nint)(_iovs + built),
                        IovLen = 1,
                    };
                    if (segs > 1)
                    {
                        var ctl = _ctl + built * 24;
                        *(nuint*)ctl = 18;          // cmsg_len = CMSG_LEN(2)
                        *(int*)(ctl + 8) = 17;      // SOL_UDP
                        *(int*)(ctl + 12) = 103;    // UDP_SEGMENT
                        *(ushort*)(ctl + 16) = SegmentBytes;
                        msg.Control = (nint)ctl;
                        msg.ControlLen = 24;
                    }

                    _msgs[built] = new Mmsghdr { Header = msg };
                    _segs[built] = segs;
                    _trainIndex[built] = scanTrain;
                    _segStart[built] = scanSeg;
                    built++;
                    scanSeg += segs;
                    if (scanSeg >= tr.Segments)
                    {
                        scanTrain++;
                        scanSeg = 0;
                    }
                }

                var offset = 0;
                var fellBack = false;
                while (offset < built)
                {
                    counts.Syscalls++;
                    var rc = sendmmsg(fd, _msgs + offset, (uint)(built - offset), MsgDontWait);
                    if (rc > 0)
                    {
                        for (var m = offset; m < offset + rc; m++)
                            counts.Datagrams += _segs[m];
                        offset += rc;
                        continue;
                    }

                    var err = rc < 0 ? Marshal.GetLastPInvokeError() : 0;
                    if (err == Eintr)
                        continue;
                    if (gso && err is Eio or Einval or Enoprotoopt or Eopnotsupp)
                    {
                        gso = false;
                        _gso = false;
                        GsoOffCount++;
                        _gsoRetryAt = Environment.TickCount64 + 10_000;
                        trainIndex = _trainIndex[offset];
                        segStart = _segStart[offset];
                        fellBack = true;
                        break;
                    }

                    // EAGAIN / ENOBUFS / other: never block; the rest of this call is lost (the next tick replaces it).
                    for (var m = offset; m < built; m++)
                        counts.Failed += _segs[m];
                    break;
                }

                if (!fellBack)
                {
                    trainIndex = scanTrain;
                    segStart = scanSeg;
                }
            }
        }

        return counts;
    }

    [LibraryImport("libc", SetLastError = true, EntryPoint = "sendmmsg")]
    private static partial int sendmmsg(int fd, Mmsghdr* msgvec, uint vlen, int flags);
}
