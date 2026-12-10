using System.Collections.Concurrent;
using FantasyPilotMike.Contracts;

namespace FantasyPilotMike.Transport;

/// <summary>
/// Per-port LIFO of <see cref="PortBatch"/>. The tick thread acquires and clears.
/// Egress pushes a batch back only after send. Three batches are preallocated;
/// a port with every batch still in flight gets another, and that batch stays.
/// </summary>
public sealed class PortBatchPool
{
    public const int PreallocatedPerPort = 3;

    private readonly Stack<PortBatch>[] _free;
    private readonly ConcurrentStack<PortBatch>[] _released;
    private readonly List<PortBatch>[] _drain;
    private readonly PortBatch?[] _current;
    private readonly bool[] _handedOff;
    private readonly int[] _allocated;
    private readonly int[] _inFlight;

    public PortBatchPool()
    {
        var ports = ProtocolConstants.PortCount;
        _free = new Stack<PortBatch>[ports];
        _released = new ConcurrentStack<PortBatch>[ports];
        _drain = new List<PortBatch>[ports];
        _current = new PortBatch?[ports];
        _handedOff = new bool[ports];
        _allocated = new int[ports];
        _inFlight = new int[ports];
        for (var port = 0; port < ports; port++)
        {
            _free[port] = new Stack<PortBatch>(PreallocatedPerPort);
            _released[port] = new ConcurrentStack<PortBatch>();
            _drain[port] = new List<PortBatch>(PreallocatedPerPort);
            _allocated[port] = PreallocatedPerPort;
            for (var i = 0; i < PreallocatedPerPort; i++)
                _free[port].Push(new PortBatch(port, this));
        }
    }

    /// <summary>
    /// Tick thread, after <see cref="Acquire"/>. Handed-off batches not yet released.
    /// The batch just acquired is not included.
    /// </summary>
    public int InFlight(int port) => _inFlight[port];

    /// <summary>Tick thread. Reclaims the previous batch when it was never handed off.</summary>
    public PortBatch Acquire(int port)
    {
        var free = _free[port];
        if (_current[port] is { } previous && !_handedOff[port])
            free.Push(previous);

        var released = _released[port];
        var drain = _drain[port];
        while (released.TryPop(out var done))
            drain.Add(done);
        for (var i = drain.Count - 1; i >= 0; i--)
            free.Push(drain[i]);
        drain.Clear();

        PortBatch batch;
        if (free.Count > 0)
            batch = free.Pop();
        else
        {
            _allocated[port]++;
            batch = new PortBatch(port, this);
        }

        batch.EnsureReusable();
        _current[port] = batch;
        _handedOff[port] = false;
        batch.Clear();
        _inFlight[port] = _allocated[port] - free.Count - 1;
        return batch;
    }

    internal void MarkHandedOff(PortBatch batch)
    {
        var port = batch.PortIndex;
        if (!ReferenceEquals(_current[port], batch) || _handedOff[port])
            return;
        _handedOff[port] = true;
        batch.Arm();
    }

    internal void PushReleased(PortBatch batch) => _released[batch.PortIndex].Push(batch);
}
