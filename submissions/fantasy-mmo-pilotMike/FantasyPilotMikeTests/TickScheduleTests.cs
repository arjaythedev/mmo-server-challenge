using System.Diagnostics;
using FantasyPilotMike.Simulation;

namespace FantasyPilotMikeTests;

public sealed class TickScheduleTests
{
    [Test]
    public void StartTimestamp_TwoTicksAhead_IsOneHundredMilliseconds()
    {
        const long origin = 1_000;
        long span = TickSchedule.StartTimestamp(origin, 2) - TickSchedule.StartTimestamp(origin, 0);
        long hundredMilliseconds = 100L * Stopwatch.Frequency / 1_000;

        Assert.That(span, Is.EqualTo(hundredMilliseconds));
    }

    [Test]
    public void NextIndex_AfterACompletedTick_IncrementsByOne()
    {
        using (Assert.EnterMultipleScope())
        {
            Assert.That(TickSchedule.NextIndex(0), Is.EqualTo(1));
            Assert.That(TickSchedule.NextIndex(41), Is.EqualTo(42));
        }

    }
}
