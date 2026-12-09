using System.Diagnostics;
using FantasyPilotMike.Contracts;

namespace FantasyPilotMike.Simulation;

/// <summary>
/// Absolute tick schedule. Tick <c>n</c> is due at <c>origin + n * 50ms</c>.
/// A late step still advances the index by one. Wall-clock catch-up must not skip a number:
/// the hotspot path and the missed-tick budget are both indexed by that counter.
/// </summary>
public static class TickSchedule
{
    public static long StartTimestamp(long origin, uint tick) =>
        origin + (long)tick * ProtocolConstants.TickIntervalMs * Stopwatch.Frequency / 1_000;

    public static uint NextIndex(uint completedTick) => completedTick + 1;
}
