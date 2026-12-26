using System.Diagnostics;
using ChristmasKrampus.Contracts;

namespace ChristmasKrampus.Simulation;

/// <summary>
/// Absolute tick schedule. Tick <c>n</c> is due at <c>origin + n * 50ms</c>.
/// Normally a completed tick advances the index by one. When a late tick leaves the clock more
/// than <c>catchupTicks</c> whole 50 ms intervals past the next deadline, <see cref="NextIndexAfter"/>
/// jumps to the elapsed tick so the following ticks do not run back-to-back. Skipped indices show
/// up as missed ticks on the client and are bounded by the 0.5% budget.
/// </summary>
public static class TickSchedule
{
    public static long StartTimestamp(long origin, uint tick) =>
        origin + (long)tick * ProtocolConstants.TickIntervalMs * Stopwatch.Frequency / 1_000;

    public static uint NextIndex(uint completedTick) => completedTick + 1;

    /// <summary>
    /// Index to run after <paramref name="completedTick"/>. Normally <c>completedTick + 1</c>.
    /// With <paramref name="catchupTicks"/> &gt; 0, when <paramref name="nowTimestamp"/> is more than
    /// that many whole intervals past the next tick's deadline, returns the elapsed tick instead.
    /// <paramref name="skipped"/> is the number of indices passed over. 0 disables the skip.
    /// </summary>
    public static uint NextIndexAfter(
        long origin,
        uint completedTick,
        long nowTimestamp,
        int catchupTicks,
        out uint skipped)
    {
        skipped = 0;
        var next = completedTick + 1;
        if (catchupTicks <= 0)
            return next;

        var intervalTicks = (long)ProtocolConstants.TickIntervalMs * Stopwatch.Frequency / 1_000;
        if (nowTimestamp <= StartTimestamp(origin, next) + catchupTicks * intervalTicks)
            return next;

        var elapsed = (long)(nowTimestamp - origin) / intervalTicks;
        if (elapsed <= next)
            return next;

        var chosen = (uint)elapsed;
        skipped = chosen - next;
        return chosen;
    }
}
