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
    }
}

/// <summary>
/// Blocking UDP syscalls for one bound socket.
/// Linux egress uses <c>sendmmsg</c>. macOS egress uses one <c>sendto</c> per datagram.
/// Both write straight from the retained batch slots.
/// </summary>
internal static class PortIo
{
    public const int RecvClosed = int.MinValue;

    private const int Eintr = 4;
    private const int Ebadf = 9;
    private const int MaxMmsg = 1024;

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
        if (batch.Datagrams.Count == 0)
            return default;

        int fd;
        try
        {
            fd = (int)socket.Handle;
        }
        catch (ObjectDisposedException)
        {
            return new SendReport(0, 0, batch.Datagrams.Count);
        }

        if (OperatingSystem.IsLinux())
            return SendMmsg(fd, batch.Datagrams, vectors);
        return SendEach(fd, batch.Datagrams);
    }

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

    private static unsafe SendReport SendMmsg(int fd, List<OutboundDatagram> datagrams, SendVectors vectors)
    {
        vectors.Ensure(datagrams.Count);
        var sent = 0;
        var calls = 0;
        var failures = 0;
        var offset = 0;
        var built = 0;

        fixed (byte* nameBase = vectors.Names)
        fixed (Iovec* iovBase = vectors.Iovs)
        fixed (Mmsghdr* msgBase = vectors.Msgs)
        {
            for (var i = 0; i < datagrams.Count; i++)
            {
                var datagram = datagrams[i];
                var name = nameBase + (built * 16);
                if (datagram.Pinned == IntPtr.Zero || datagram.Endpoint is null
                    || !WriteLinuxSockaddr(name, datagram.Endpoint))
                {
                    failures++;
                    continue;
                }

                iovBase[built] = new Iovec
                {
                    Base = datagram.Pinned,
                    Len = (nuint)datagram.Length,
                };
                msgBase[built] = new Mmsghdr
                {
                    Header = new Msghdr
                    {
                        Name = (nint)name,
                        NameLen = 16,
                        Iov = (nint)(iovBase + built),
                        IovLen = 1,
                    },
                };
                built++;
            }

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

                    failures += built - offset;
                    break;
                }

                if (rc == 0)
                {
                    failures += built - offset;
                    break;
                }

                sent += rc;
                offset += rc;
            }
        }

        if (failures > 0)
            GameMetrics.NoteUdpSendFailed(failures);
        return new SendReport(sent, calls, failures);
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

    [DllImport("libc", SetLastError = true)]
    private static extern unsafe nint recvfrom(int fd, byte* buf, nuint len, int flags, byte* src, int* addrLen);

    [DllImport("libc", SetLastError = true)]
    private static extern unsafe nint sendto(int fd, byte* buf, nuint len, int flags, byte* dest, int addrLen);

    [DllImport("libc", SetLastError = true)]
    private static extern unsafe int sendmmsg(int fd, Mmsghdr* msgvec, uint vlen, int flags);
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
