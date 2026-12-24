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
}

/// <summary>Production <see cref="PacketIo"/> over the bound non-blocking sockets.</summary>
public sealed partial class SocketIo : PacketIo
{
    private const int MsgDontWait = 0x40;
    private readonly int[] _fds;
    private long _rawSendFailed;

    public SocketIo(UdpPorts ports) => _fds = ports.Fds;

    public long RawSendFailed => Interlocked.Read(ref _rawSendFailed);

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

        Interlocked.Increment(ref _rawSendFailed);
        return false;
    }

    [LibraryImport("libc", SetLastError = true)]
    private static unsafe partial nint sendto(int fd, byte* buf, nuint len, int flags, byte* addr, int addrlen);
}
