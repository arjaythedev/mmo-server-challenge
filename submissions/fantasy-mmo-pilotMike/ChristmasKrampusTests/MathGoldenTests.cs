using ChristmasKrampus.Contracts;
using ChristmasKrampus.Simulation;

namespace ChristmasKrampusTests;

/// <summary>Copied from FantasyPilotMikeTests/MovementTests.cs (the World-free F-Move cases).</summary>
public sealed class MovementTests
{
    [Test]
    public void UnitDir_ThreeMinusFour_IsExactPointSixMinusPointEight()
    {
        var (dx, dy) = Movement.UnitDir(3f, -4f);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(dx, Is.EqualTo(0.6f));
            Assert.That(dy, Is.EqualTo(-0.8f));
        }

    }

    [Test]
    public void UnitDir_NearZero_Stops()
    {
        var (dx, dy) = Movement.UnitDir(0f, 0f);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(dx, Is.Zero);
            Assert.That(dy, Is.Zero);
        }

    }

    [Test]
    public void StepPos_FromKnownPoint_MatchesIndependentF32()
    {
        var (dx, dy) = Movement.UnitDir(3f, -4f);
        var (x, y) = Movement.StepPos(100f, 200f, dx, dy);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(x, Is.EqualTo(100f + 3f));
            Assert.That(y, Is.EqualTo(200f - 4f));
        }

    }

    [Test]
    public void StepPos_ClampsToWorldBounds()
    {
        var size = (float)ProtocolConstants.WorldSize;
        var (xLo, yLo) = Movement.StepPos(1f, 1f, -1f, -1f);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(xLo, Is.Zero);
            Assert.That(yLo, Is.Zero);
        }


        var (xHi, yHi) = Movement.StepPos(size - 1f, size - 1f, 1f, 1f);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(xHi, Is.EqualTo(size));
            Assert.That(yHi, Is.EqualTo(size));
        }

    }
}

/// <summary>Copied from FantasyPilotMikeTests/HotspotTests.cs (the World-free F-Hotspot case and helpers).</summary>
public sealed class HotspotTests
{
    [Test]
    public void Periods0And1_MatchIndependentFormula_WithinHalfUnit()
    {
        const ulong seed = 1;
        var path = new HotspotPath(seed);
        var expected0 = ExpectedPeriod0(seed);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(path.X, Is.EqualTo(expected0.X).Within(0.5));
            Assert.That(path.Y, Is.EqualTo(expected0.Y).Within(0.5));
            Assert.That(path.Period, Is.Zero);
        }


        path.Advance();
        var expected1 = ExpectedPeriod1(seed);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(path.X, Is.EqualTo(expected1.X).Within(0.5));
            Assert.That(path.Y, Is.EqualTo(expected1.Y).Within(0.5));
            Assert.That(path.Period, Is.EqualTo(1ul));
        }

    }
    

    private static (double X, double Y) ExpectedPeriod0(ulong seed)
    {
        var rng = new SplitMix64(seed);
        var u = rng.NextF64();
        var v = rng.NextF64();
        const double lo = ProtocolConstants.HotspotMargin;
        const double span = ProtocolConstants.WorldSize - 2 * ProtocolConstants.HotspotMargin;
        return (lo + span * u, lo + span * v);
    }

    private static (double X, double Y) ExpectedPeriod1(ulong seed)
    {
        var (x0, y0) = ExpectedPeriod0(seed);
        var rng = new SplitMix64(seed);
        _ = rng.NextF64();
        _ = rng.NextF64();
        var angle = Math.Tau * rng.NextF64();
        const double lo = ProtocolConstants.HotspotMargin;
        const double hi = ProtocolConstants.WorldSize - ProtocolConstants.HotspotMargin;
        return (
            Reflect(x0 + Math.Cos(angle) * ProtocolConstants.HotspotJump, lo, hi),
            Reflect(y0 + Math.Sin(angle) * ProtocolConstants.HotspotJump, lo, hi));
    }

    private static double Reflect(double v, double lo, double hi)
    {
        var span = hi - lo;
        var t = (v - lo) % (2.0 * span);
        if (t < 0)
            t += 2.0 * span;
        if (t > span)
            t = 2.0 * span - t;
        return lo + t;
    }
}
