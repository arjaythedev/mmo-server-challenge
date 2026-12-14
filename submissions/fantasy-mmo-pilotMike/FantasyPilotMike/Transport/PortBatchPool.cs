using System.Collections.Concurrent;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Hosting;

namespace FantasyPilotMike.Transport;

/// <summary>
/// Per-port LIFO of <see cref="PortBatch"/> plus one published slot.
/// The tick thread acquires, packs, and publishes. A newer publish releases the
/// previous unsent batch without claiming it. Egress takes the slot when the
/// previous send returns. Three batches are preallocated; a port that takes
/// more batches than it releases still grows, and that batch stays.
/// </summary>
public sealed class PortBatchPool
{
    public const int PreallocatedPerPort = 3;

    private readonly Stack<PortBatch>[] _free;
    private readonly List<PortBatch>[] _batches;
    private readonly ConcurrentStack<PortBatch>[] _released;
    private readonly List<PortBatch>[] _drain;
    private readonly PortBatch?[] _current;
    private readonly PortBatch?[] _slot;
    private readonly bool[] _handedOff;
    private readonly int[] _allocated;
    private readonly int[] _inFlight;
    private readonly long[] _nextGeneration;
    private readonly long[] _claimedGeneration;
    private readonly uint[] _claimedTick;
    private readonly int[] _flushPending;
    private readonly long[] _flushAt;

    public PortBatchPool()
    {
        const int ports = ProtocolConstants.PortCount;
        _free = new Stack<PortBatch>[ports];
        _batches = new List<PortBatch>[ports];
        _released = new ConcurrentStack<PortBatch>[ports];
        _drain = new List<PortBatch>[ports];
        _current = new PortBatch?[ports];
        _slot = new PortBatch?[ports];
        _handedOff = new bool[ports];
        _allocated = new int[ports];
        _inFlight = new int[ports];
        _nextGeneration = new long[ports];
        _claimedGeneration = new long[ports];
        _claimedTick = new uint[ports];
        _flushPending = new int[ports];
        _flushAt = new long[ports];
        for (var port = 0; port < ports; port++)
        {
            _free[port] = new Stack<PortBatch>(PreallocatedPerPort);
            _batches[port] = new List<PortBatch>(PreallocatedPerPort);
            _released[port] = new ConcurrentStack<PortBatch>();
            _drain[port] = new List<PortBatch>(PreallocatedPerPort);
            _allocated[port] = PreallocatedPerPort;
            for (var i = 0; i < PreallocatedPerPort; i++)
            {
                var batch = new PortBatch(port, this);
                _batches[port].Add(batch);
                _free[port].Push(batch);
            }
        }
    }

    /// <summary>
    /// Tick thread, after <see cref="Acquire"/>. Handed-off batches not yet released.
    /// The batch just acquired is not included.
    /// </summary>
    public int InFlight(int port) => _inFlight[port];

    /// <summary>Generation egress has taken, or that a fixture reclaimed without publishing.</summary>
    internal long ClaimedGeneration(int port) => Volatile.Read(ref _claimedGeneration[port]);

    /// <summary>Snapshot tick of <see cref="ClaimedGeneration"/>.</summary>
    internal uint ClaimedTick(int port) => Volatile.Read(ref _claimedTick[port]);

    /// <summary>
    /// Tick thread. Reclaims the previous batch when it was never published or handed off,
    /// and claims that batch so a fixture that only calls <c>Step</c> still credits the send.
    /// </summary>
    public PortBatch Acquire(int port)
    {
        var free = _free[port];
        if (_current[port] is { } previous && !_handedOff[port])
        {
            Claim(previous);
            free.Push(previous);
        }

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
            _batches[port].Add(batch);
        }

        batch.EnsureReusable();
        _current[port] = batch;
        _handedOff[port] = false;
        batch.Clear();
        batch.Generation = ++_nextGeneration[port];
        _inFlight[port] = _allocated[port] - free.Count - 1;
        return batch;
    }

    /// <summary>
    /// Tick thread. The batch becomes the one unsent snapshot for its port.
    /// A snapshot already in the slot is released and not claimed.
    /// </summary>
    internal bool Publish(PortBatch batch)
    {
        var port = batch.PortIndex;
        if (!ReferenceEquals(_current[port], batch) || _handedOff[port])
            return false;

        _handedOff[port] = true;
        batch.Arm();
        var previous = Interlocked.Exchange(ref _slot[port], batch);
        if (previous is not null)
        {
            previous.Release();
            GameMetrics.NoteSlotReplace();
        }

        return true;
    }

    /// <summary>Egress thread. Removes the published batch without claiming it.</summary>
    internal PortBatch? TryTake(int port) => Interlocked.Exchange(ref _slot[port], null);

    /// <summary>Test seam. Claims <paramref name="batch"/> only if it is still the published slot.</summary>
    internal bool TryTake(PortBatch batch)
    {
        var port = batch.PortIndex;
        var taken = Interlocked.CompareExchange(ref _slot[port], null, batch);
        if (!ReferenceEquals(taken, batch))
            return false;

        Claim(batch);
        return true;
    }

    /// <summary>
    /// Tick thread, for fixtures. The batch is taken: its bytes stay intact and its
    /// generation is claimed. It is not placed in the slot.
    /// </summary>
    internal void MarkHandedOff(PortBatch batch)
    {
        var port = batch.PortIndex;
        if (!ReferenceEquals(_current[port], batch) || _handedOff[port])
            return;
        _handedOff[port] = true;
        batch.Arm();
        Claim(batch);
    }

    /// <summary>Egress thread, before the first send of a taken batch. Tick is stored first.</summary>
    internal void Claim(PortBatch batch)
    {
        if (batch.Generation == 0)
            return;
        var port = batch.PortIndex;
        Volatile.Write(ref _claimedTick[port], batch.Tick);
        Volatile.Write(ref _claimedGeneration[port], batch.Generation);
    }

    /// <summary>
    /// Tick thread. Arms one flush wake-up for this port. A pending flush is left in place.
    /// </summary>
    internal bool TryArmFlush(int port, long enqueuedTimestamp)
    {
        Volatile.Write(ref _flushAt[port], enqueuedTimestamp);
        return Interlocked.CompareExchange(ref _flushPending[port], 1, 0) == 0;
    }

    /// <summary>Egress thread. Clears the pending flush and returns the enqueue timestamp.</summary>
    internal long BeginFlush(int port)
    {
        var at = Volatile.Read(ref _flushAt[port]);
        Volatile.Write(ref _flushPending[port], 0);
        return at;
    }

    internal void PushReleased(PortBatch batch) => _released[batch.PortIndex].Push(batch);

    internal int BatchCount(int port) => _batches[port].Count;

    internal int BatchSlotCount(int port, int index) => _batches[port][index].SlotCount;

    /// <summary>
    /// Grow every batch on a port up to the most slots one of them already holds.
    /// A high-water jump is otherwise paid again when the next batch is packed.
    /// This does not retain a multiple of that high water. Returns the port cursor
    /// through <paramref name="portCursor"/> when the budget runs out mid-port.
    /// </summary>
    internal void EqualizeSlots(ref int budget, ref int portCursor)
    {
        var bytes = ProtocolConstants.DatagramMaxBytes;
        if (budget < bytes)
            return;

        var ports = _batches.Length;
        var start = portCursor;
        if ((uint)start >= (uint)ports)
            start = 0;
        for (var k = 0; k < ports; k++)
        {
            var port = start + k;
            if (port >= ports)
                port -= ports;
            var batches = _batches[port];
            var max = 0;
            for (var i = 0; i < batches.Count; i++)
            {
                var n = batches[i].SlotCount;
                if (n > max)
                    max = n;
            }

            for (var i = 0; i < batches.Count; i++)
            {
                if (batches[i].GrowSlots(max, ref budget))
                    continue;
                portCursor = port;
                return;
            }
        }

        portCursor = 0;
    }
}
