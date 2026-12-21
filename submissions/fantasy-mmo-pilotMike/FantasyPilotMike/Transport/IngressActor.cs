using System.Net;
using System.Net.Sockets;
using System.Threading.Channels;
using Akka.Actor;
using FantasyPilotMike.Net;

namespace FantasyPilotMike.Transport;

/// <summary>
/// One bound UDP port. A dedicated thread blocks in recvfrom and parses into the lanes.
/// The actor itself only accepts drain credit and hands the socket to egress.
/// </summary>
public sealed class IngressActor : UntypedActor
{
    private readonly int _port;
    private readonly IActorRef _egress;
    private readonly IngressRouter _router;
    private readonly object _pauseLock = new();
    private Socket? _socket;
    private Thread? _recvThread;
    private readonly int _portIndex;
    private IngressSweeper? _sweeper;
    private PortReceiver? _receiver;
    private int _running;

    public IngressActor(
        int portIndex,
        int port,
        CookieJar cookies,
        ChannelWriter<MoveInput> moves,
        ChannelWriter<ReliableInput> reliable,
        LaneStats stats,
        IActorRef egress)
    {
        _portIndex = portIndex;
        _port = port;
        _egress = egress;
        _router = new IngressRouter(portIndex, cookies, moves, reliable, stats);
    }

    public static Props Props(
        int portIndex,
        int port,
        CookieJar cookies,
        ChannelWriter<MoveInput> moves,
        ChannelWriter<ReliableInput> reliable,
        LaneStats stats,
        IActorRef egress) =>
        Akka.Actor.Props.Create(() =>
            new IngressActor(portIndex, port, cookies, moves, reliable, stats, egress));

    protected override void PreStart()
    {
        var socket = new Socket(AddressFamily.InterNetwork, SocketType.Dgram, ProtocolType.Udp);
        socket.Blocking = true;
        try
        {
            socket.SendBufferSize = 8 << 20;
        }
        catch (SocketException)
        {
        }

        try
        {
            socket.ReceiveBufferSize = 4 << 20;
        }
        catch (SocketException)
        {
        }

        socket.Bind(new IPEndPoint(IPAddress.Any, _port));
        _socket = socket;
        _egress.Tell(new SocketReady(socket), Self);
        Volatile.Write(ref _running, 1);
        if (OperatingSystem.IsLinux() && IngressSweeper.ConfiguredThreads > 0)
        {
            _receiver = new PortReceiver(socket, _router);
            _sweeper = IngressSweeper.For(_portIndex);
            _sweeper.Add(_receiver);
            return;
        }

        _recvThread = new Thread(ReceiveLoop)
        {
            IsBackground = true,
            Name = $"ingress-recv-{_port}",
        };
        _recvThread.Start();
    }

    protected override void PostStop()
    {
        Volatile.Write(ref _running, 0);
        if (_receiver is not null)
            _sweeper?.Remove(_receiver);
        lock (_pauseLock)
        {
            _router.Resume();
            Monitor.PulseAll(_pauseLock);
        }

        try
        {
            _socket?.Dispose();
        }
        catch (ObjectDisposedException)
        {
        }

        _recvThread?.Join(TimeSpan.FromSeconds(2));
    }

    protected override void OnReceive(object message)
    {
        if (message is not DrainCredit)
            return;

        lock (_pauseLock)
        {
            _router.Resume();
            Monitor.PulseAll(_pauseLock);
        }
    }

    private void ReceiveLoop()
    {
        var socket = _socket;
        if (socket is null)
            return;

        if (OperatingSystem.IsLinux())
        {
            ReceiveLoopBatch(socket);
            return;
        }

        var buffer = new byte[2048];
        var addr = new byte[128];
        while (Volatile.Read(ref _running) != 0)
        {
            var n = PortIo.RecvFrom(socket, buffer, addr, out var id);
            if (n == PortIo.RecvClosed)
                break;
            if (n < 0)
            {
                Thread.Sleep(1);
                continue;
            }

            if (n == 0)
                continue;

            IPEndPoint? endpoint = null;
            if (buffer[0] is Opcodes.UdpHello or Opcodes.UdpConnect)
                endpoint = EndpointId.ToEndPoint(addr);

            if (_router.Handle(buffer.AsSpan(0, n), id, endpoint, socket))
                continue;

            lock (_pauseLock)
            {
                while (_router.Paused && Volatile.Read(ref _running) != 0)
                    Monitor.Wait(_pauseLock, TimeSpan.FromMilliseconds(200));
            }
        }
    }

    /// <summary>
    /// Linux: one <c>recvmmsg</c> takes up to 64 datagrams, then each is routed in order.
    /// A full reliable lane still pauses after the current datagram; the rest of the
    /// already-received batch is routed once the tick thread resumes the lane, so no
    /// datagram read from the socket is discarded.
    /// </summary>
    private void ReceiveLoopBatch(Socket socket)
    {
        var vectors = new RecvVectors();
        while (Volatile.Read(ref _running) != 0)
        {
            var count = PortIo.RecvMmsg(socket, vectors);
            if (count == PortIo.RecvClosed)
                break;
            if (count < 0)
            {
                Thread.Sleep(1);
                continue;
            }

            for (var i = 0; i < count; i++)
            {
                var n = vectors.Lengths[i];
                if (n <= 0)
                    continue;

                var bytes = vectors.Buffer(i, n);
                var id = vectors.Ids[i];
                IPEndPoint? endpoint = null;
                if (bytes[0] is Opcodes.UdpHello or Opcodes.UdpConnect)
                    endpoint = EndpointId.ToEndPoint(vectors.Addr(i, vectors.AddrLengths[i]));

                if (_router.Handle(bytes, id, endpoint, socket))
                    continue;

                lock (_pauseLock)
                {
                    while (_router.Paused && Volatile.Read(ref _running) != 0)
                        Monitor.Wait(_pauseLock, TimeSpan.FromMilliseconds(200));
                }
            }
        }
    }
}
