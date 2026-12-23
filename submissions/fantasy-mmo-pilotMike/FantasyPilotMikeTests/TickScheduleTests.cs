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

    private static long MsToTimestamp(long ms) => ms * Stopwatch.Frequency / 1_000;

    [Test]
    public void NextIndexAfter_NotLateOrLateByAtMostCatchupTicks_DoesNotSkip()
    {
        const long origin = 5_000;
        var nextDeadline = TickSchedule.StartTimestamp(origin, 42);
        var oneIntervalLate = nextDeadline + MsToTimestamp(50);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(
                TickSchedule.NextIndexAfter(origin, 41, nextDeadline, 1, out var skippedOnTime),
                Is.EqualTo(42));
            Assert.That(skippedOnTime, Is.EqualTo(0));
            Assert.That(
                TickSchedule.NextIndexAfter(origin, 41, oneIntervalLate, 1, out var skippedAtBoundary),
                Is.EqualTo(42));
            Assert.That(skippedAtBoundary, Is.EqualTo(0));
        }
    }

    [Test]
    public void NextIndexAfter_MoreThanOneTickLateForK1_SkipsToElapsedTick()
    {
        const long origin = 5_000;
        var nextDeadline = TickSchedule.StartTimestamp(origin, 42);
        var late = nextDeadline + MsToTimestamp(50) + 1;

        var chosen = TickSchedule.NextIndexAfter(origin, 41, late, 1, out var skipped);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(chosen, Is.EqualTo(43));
            Assert.That(skipped, Is.EqualTo(1));
        }
    }

    [Test]
    public void NextIndexAfter_MoreThanTwoTicksLateForK2_SkipsToElapsedTick()
    {
        const long origin = 5_000;
        var nextDeadline = TickSchedule.StartTimestamp(origin, 42);
        var atBoundary = nextDeadline + MsToTimestamp(100);
        var justPast = atBoundary + 1;

        using (Assert.EnterMultipleScope())
        {
            Assert.That(
                TickSchedule.NextIndexAfter(origin, 41, atBoundary, 2, out var skippedAtBoundary),
                Is.EqualTo(42));
            Assert.That(skippedAtBoundary, Is.EqualTo(0));
            Assert.That(
                TickSchedule.NextIndexAfter(origin, 41, justPast, 2, out var skippedPastBoundary),
                Is.EqualTo(44));
            Assert.That(skippedPastBoundary, Is.EqualTo(2));
        }
    }

    [Test]
    public void NextIndexAfter_CatchupDisabled_NeverSkips()
    {
        const long origin = 5_000;
        var farLate = TickSchedule.StartTimestamp(origin, 42) + MsToTimestamp(1_000);

        var chosen = TickSchedule.NextIndexAfter(origin, 41, farLate, 0, out var skipped);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(chosen, Is.EqualTo(42));
            Assert.That(skipped, Is.EqualTo(0));
        }
    }
}
