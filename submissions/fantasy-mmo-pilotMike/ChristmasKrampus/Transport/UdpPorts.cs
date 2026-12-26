using System.Net;
using System.Net.Sockets;
using ChristmasKrampus.Contracts;

namespace ChristmasKrampus.Transport;

/// <summary>
/// The 16 bound UDP sockets (<c>PORT..PORT+15</c>), non-blocking, <c>SO_REUSEADDR</c>, large buffers.
/// Sockets are created once at startup; the tick path only uses their file descriptors.
/// Port index <c>p</c> is owned by worker <c>p % N</c>.
/// </summary>
public sealed class UdpPorts : IDisposable
{
    private readonly Socket[] _sockets;

    private UdpPorts(Socket[] sockets, int[] fds, int basePort)
    {
        _sockets = sockets;
        Fds = fds;
        BasePort = basePort;
    }

    public int BasePort { get; }

    /// <summary>File descriptor per port index.</summary>
    public int[] Fds { get; }

    public int Count => _sockets.Length;

    /// <summary>Actual kernel buffer sizes of port 0 (after the kernel's clamp), for the startup line.</summary>
    public (int Recv, int Send) BufferSizes => (_sockets[0].ReceiveBufferSize, _sockets[0].SendBufferSize);

    public static UdpPorts Bind(int basePort, int recvBufferBytes, int sendBufferBytes, IPAddress? address = null,
        int count = ProtocolConstants.PortCount)
    {
        var sockets = new Socket[count];
        var fds = new int[count];
        try
        {
            for (var i = 0; i < count; i++)
            {
                var s = new Socket(AddressFamily.InterNetwork, SocketType.Dgram, ProtocolType.Udp);
                sockets[i] = s;
                s.SetSocketOption(SocketOptionLevel.Socket, SocketOptionName.ReuseAddress, true);
                TrySet(() => s.ReceiveBufferSize = recvBufferBytes);
                TrySet(() => s.SendBufferSize = sendBufferBytes);
                s.Bind(new IPEndPoint(address ?? IPAddress.Any, basePort == 0 ? 0 : basePort + i));
                s.Blocking = false;
                fds[i] = (int)s.Handle;
            }
        }
        catch
        {
            foreach (var s in sockets)
                s?.Dispose();
            throw;
        }

        return new UdpPorts(sockets, fds, basePort);
    }

    /// <summary>Local port actually bound for index <paramref name="i"/> (tests bind port 0).</summary>
    public int LocalPort(int i) => ((IPEndPoint)_sockets[i].LocalEndPoint!).Port;

    private static void TrySet(Action set)
    {
        try
        {
            set();
        }
        catch (SocketException)
        {
        }
    }

    public void Dispose()
    {
        foreach (var s in _sockets)
        {
            try
            {
                s.Dispose();
            }
            catch (ObjectDisposedException)
            {
            }
        }
    }
}
