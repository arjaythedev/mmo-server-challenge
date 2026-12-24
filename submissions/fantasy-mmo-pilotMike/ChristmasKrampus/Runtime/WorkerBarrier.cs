using System.Diagnostics;

namespace ChristmasKrampus.Runtime;

/// <summary>
/// Reusable phase barrier for the worker team (PLAN.md §3.2): spin about 20 µs, then block on a monitor.
/// With one participant every call returns at once. No allocation.
/// Correctness of the spin-to-block hand-off: a waiter publishes itself with an interlocked increment
/// and then re-reads the phase; the releaser publishes the phase with an interlocked exchange and then
/// reads the sleeper count. Both are full fences, so either the waiter sees the new phase or the releaser
/// sees the sleeper and pulses under the lock.
/// When the team has more workers than CPUs (<paramref name="yieldWhileSpinning"/>, e.g. 8 workers on the
/// harness's 4 CPUs), the spin window yields the CPU instead of burning it, so a co-pinned worker that is
/// still in its phase runs.
/// </summary>
public sealed class WorkerBarrier
{
    private static readonly long SpinTicks = Math.Max(1, Stopwatch.Frequency / 50_000); // ~20 µs

    private readonly int _participants;
    private readonly bool _yield;
    private readonly object _lock = new();
    private int _remaining;
    private int _phase;
    private int _sleepers;

    public WorkerBarrier(int participants, bool yieldWhileSpinning = false)
    {
        if (participants < 1)
            throw new ArgumentOutOfRangeException(nameof(participants));
        _participants = participants;
        _yield = yieldWhileSpinning;
        _remaining = participants;
    }

    public int Participants => _participants;

    /// <summary>Completed barrier generations (for tests).</summary>
    public int Phase => Volatile.Read(ref _phase);

    public void SignalAndWait()
    {
        if (_participants == 1)
            return;

        var phase = Volatile.Read(ref _phase);
        if (Interlocked.Decrement(ref _remaining) == 0)
        {
            _remaining = _participants;
            Interlocked.Exchange(ref _phase, phase + 1);
            if (Volatile.Read(ref _sleepers) > 0)
            {
                lock (_lock)
                    Monitor.PulseAll(_lock);
            }

            return;
        }

        var start = Stopwatch.GetTimestamp();
        var spins = 0;
        while (Volatile.Read(ref _phase) == phase)
        {
            if (Stopwatch.GetTimestamp() - start < SpinTicks)
            {
                if (_yield)
                    Thread.Yield();
                else
                    Thread.SpinWait(Math.Min(64, 1 << Math.Min(spins++, 6)));
                continue;
            }

            lock (_lock)
            {
                Interlocked.Increment(ref _sleepers);
                while (Volatile.Read(ref _phase) == phase)
                    Monitor.Wait(_lock);
                Interlocked.Decrement(ref _sleepers);
            }

            return;
        }
    }
}
