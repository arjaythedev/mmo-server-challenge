using System.Runtime.InteropServices;

namespace ChristmasKrampus.Transport;

/// <summary>
/// The only way workers touch the network. Production is <see cref="SocketIo"/> (recvmmsg / sendto /
/// sendmmsg with GSO on the 16 sockets); tests use an in-memory implementation. One virtual call per
/// batch, never per record. Each port is used by exactly one worker (<c>p % N</c>).
/// </summary>
public abstract class PacketIo
{
    /// <summary>Receive up to <see cref="RecvVectors.Batch"/> datagrams for <paramref name="port"/>. 0 when none are queued.</summary>
    internal abstract int Receive(int port, RecvVectors vectors);

    /// <summary>Send one datagram now (handshake replies only). Never blocks; a failure is counted and dropped.</summary>
    internal abstract bool SendRaw(int port, in EndpointId to, ReadOnlySpan<byte> datagram);

    /// <summary>
    /// Send viewer trains built in <paramref name="buffer"/> on <paramref name="port"/> (GSO where available).
    /// Never blocks: whatever the kernel refuses is counted in <see cref="SendCounts.Failed"/> and dropped.
    /// </summary>
    internal abstract SendCounts SendTrains(int port, byte[] buffer, ReadOnlySpan<Train> trains);
}

/// <summary>Production <see cref="PacketIo"/> over the bound non-blocking sockets.</summary>
public sealed partial class SocketIo : PacketIo
{
    private const int MsgDontWait = 0x40;
    private readonly int[] _fds;

    /// <summary>Handshake-reply send failures per port, one cache line apart (each port has one writer).</summary>
    private readonly long[] _rawSendFailed;
    private const int CounterStride = 16;

    private readonly TrainSender[] _senders;

    public SocketIo(UdpPorts ports)
    {
        _fds = ports.Fds;
        _rawSendFailed = new long[(_fds.Length + 1) * CounterStride];
        _senders = new TrainSender[_fds.Length];
        for (var i = 0; i < _senders.Length; i++)
            _senders[i] = new TrainSender();
    }

    /// <summary>One sender (native vectors) per port: a port is used by one worker only.</summary>
    internal override SendCounts SendTrains(int port, byte[] buffer, ReadOnlySpan<Train> trains) =>
        _senders[port].Send(_fds[port], buffer, trains);

    /// <summary>Sum over ports (read racily by the stats printer).</summary>
    public long RawSendFailed
    {
        get
        {
            long sum = 0;
            for (var p = 0; p < _fds.Length; p++)
                sum += Volatile.Read(ref _rawSendFailed[(p + 1) * CounterStride]);
            return sum;
        }
    }

    /// <summary>GSO refusals summed over the per-port senders.</summary>
    public long GsoOffCount
    {
        get
        {
            long sum = 0;
            foreach (var s in _senders)
                sum += s.GsoOffCount;
            return sum;
        }
    }

    internal int Fd(int port) => _fds[port];

    internal override int Receive(int port, RecvVectors vectors)
    {
        var n = PortIo.RecvMmsg(_fds[port], vectors);
        return n < 0 ? 0 : n;
    }

    internal override unsafe bool SendRaw(int port, in EndpointId to, ReadOnlySpan<byte> datagram)
    {
        var addr = stackalloc byte[16];
        to.WriteSockaddr(new Span<byte>(addr, 16));
        fixed (byte* data = datagram)
        {
            var rc = sendto(_fds[port], data, (nuint)datagram.Length, MsgDontWait, addr, 16);
            if (rc == datagram.Length)
                return true;
        }

        _rawSendFailed[(port + 1) * CounterStride]++;
        return false;
    }

    [LibraryImport("libc", SetLastError = true)]
    private static unsafe partial nint sendto(int fd, byte* buf, nuint len, int flags, byte* addr, int addrlen);
}
