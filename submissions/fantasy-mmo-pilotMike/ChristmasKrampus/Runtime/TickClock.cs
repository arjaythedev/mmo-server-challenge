using System.Diagnostics;
using ChristmasKrampus.Simulation;

namespace ChristmasKrampus.Runtime;

/// <summary>
/// Absolute 50 ms deadlines from one origin (ADR-005): tick <c>n</c> is due at <c>origin + n * 50 ms</c>.
/// After a tick completes, <see cref="Advance"/> applies the <c>TICK_CATCHUP</c> rule through
/// <see cref="TickSchedule.NextIndexAfter"/>: normally <c>completed + 1</c>, and the elapsed index when
/// the clock is more than K whole intervals late. Only worker 0 touches the clock.
/// </summary>
public sealed class TickClock
{
    private static readonly long SpinWindow = Stopwatch.Frequency / 1000; // last ~1 ms is yielded, not slept

    private readonly int _catchup;

    public TickClock(int catchupTicks)
    {
        _catchup = catchupTicks;
    }

    public long Origin { get; private set; }

    /// <summary>Indices passed over by the catch-up rule since start.</summary>
    public long Skipped { get; private set; }

    /// <summary>Lateness of the last tick start (Stopwatch ticks past its deadline).</summary>
    public long LastLateness { get; private set; }

    public void Start(long origin) => Origin = origin;

    public long Deadline(uint tick) => TickSchedule.StartTimestamp(Origin, tick);

    /// <summary>
    /// Sleep until <paramref name="tick"/>'s deadline. Returns false when <paramref name="stop"/> turned true first.
    /// No allocation: <see cref="Thread.Sleep(int)"/> for the bulk, <see cref="Thread.Yield"/> for the last millisecond.
    /// </summary>
    public bool SleepUntil(uint tick, ref bool stop)
    {
        var deadline = Deadline(tick);
        while (true)
        {
            if (Volatile.Read(ref stop))
                return false;
            var now = Stopwatch.GetTimestamp();
            var remain = deadline - now;
            if (remain <= 0)
            {
                LastLateness = -remain;
                return true;
            }

            if (remain > SpinWindow * 2)
            {
                var ms = (int)((remain - SpinWindow) * 1000 / Stopwatch.Frequency);
                Thread.Sleep(Math.Clamp(ms, 1, 50));
            }
            else
            {
                Thread.Yield();
            }
        }
    }

    /// <summary>Next index after <paramref name="completed"/> under the catch-up rule.</summary>
    public uint Advance(uint completed, long now)
    {
        var next = TickSchedule.NextIndexAfter(Origin, completed, now, _catchup, out var skipped);
        Skipped += skipped;
        return next;
    }
}
