using System.Net;
using System.Net.Sockets;
using FantasyPilotMike.Net;

namespace FantasyPilotMike.Transport;

/// <summary>
/// One port's non-blocking Linux receive state. <see cref="Poll"/> drains what the kernel has
/// queued (<c>recvmmsg</c> with <c>MSG_DONTWAIT</c>) and routes it in order. When the
/// reliable lane fills the router pauses; the already-received rest of the batch stays here
/// and is routed after <see cref="IngressRouter.Resume"/>, so nothing read from the socket is dropped.
/// </summary>
internal sealed class PortReceiver
{
    private const int MaxBatchesPerPoll = 4;

    private readonly Socket _socket;
    private readonly IngressRouter _router;
    private readonly RecvVectors _vectors = new();
    private int _index;
    private int _count;

    public PortReceiver(Socket socket, IngressRouter router)
    {
        _socket = socket;
        _router = router;
    }

    public volatile bool Closed;

    /// <summary>Datagrams routed this call.</summary>
    public int Poll()
    {
        var routed = 0;
        var batches = 0;
        while (true)
        {
            if (_router.Paused)
                return routed;

            if (_index >= _count)
            {
                if (batches == MaxBatchesPerPoll)
                    return routed;

                _index = 0;
                _count = 0;
                var rc = PortIo.RecvMmsg(_socket, _vectors, nonBlocking: true);
                if (rc == PortIo.RecvClosed)
                {
                    Closed = true;
                    return routed;
                }

                if (rc <= 0)
                    return routed;

                _count = rc;
                batches++;
            }

            var i = _index++;
            var n = _vectors.Lengths[i];
            if (n <= 0)
                continue;

            var bytes = _vectors.Buffer(i, n);
            IPEndPoint? endpoint = null;
            if (bytes[0] is Opcodes.UdpHello or Opcodes.UdpConnect)
                endpoint = EndpointId.ToEndPoint(_vectors.Addr(i, _vectors.AddrLengths[i]));

            _router.Handle(bytes, _vectors.Ids[i], endpoint, _socket);
            routed++;
        }
    }
}

/// <summary>
/// A few threads sweep every port instead of one blocking thread per port. A port belongs to
/// exactly one sweeper, so a router is still touched by one thread. Fewer threads and fewer
/// wakeups for the 8-vCPU box; <c>INGRESS_THREADS=0</c> keeps one blocking thread per port.
/// </summary>
internal sealed class IngressSweeper
{
    private static readonly object Gate = new();
    private static IngressSweeper[]? _sweepers;

    public static int ConfiguredThreads { get; } = Read("INGRESS_THREADS", 2);

    private static int PaceMs { get; } = Read("INGRESS_PACE_MS", 1);

    private readonly object _lock = new();
    private PortReceiver[] _receivers = [];

    public static IngressSweeper For(int portIndex)
    {
        lock (Gate)
        {
            if (_sweepers is null)
            {
                _sweepers = new IngressSweeper[ConfiguredThreads];
                for (var i = 0; i < _sweepers.Length; i++)
                {
                    var sweeper = _sweepers[i] = new IngressSweeper();
                    new Thread(sweeper.Run) { IsBackground = true, Name = $"ingress-sweep-{i}" }.Start();
                }
            }

            return _sweepers[portIndex % _sweepers.Length];
        }
    }

    public void Add(PortReceiver receiver)
    {
        lock (_lock)
            _receivers = [.. _receivers, receiver];
    }

    public void Remove(PortReceiver receiver)
    {
        lock (_lock)
            _receivers = _receivers.Where(r => !ReferenceEquals(r, receiver)).ToArray();
    }

    private void Run()
    {
        while (true)
        {
            var receivers = Volatile.Read(ref _receivers);
            var busy = false;
            foreach (var receiver in receivers)
            {
                if (receiver.Closed)
                    continue;
                if (receiver.Poll() > 0)
                    busy = true;
            }

            Thread.Sleep(busy ? PaceMs : Math.Max(PaceMs, 1));
        }
    }

    private static int Read(string name, int fallback) =>
        int.TryParse(Environment.GetEnvironmentVariable(name), out var v) && v >= 0 ? v : fallback;
}
