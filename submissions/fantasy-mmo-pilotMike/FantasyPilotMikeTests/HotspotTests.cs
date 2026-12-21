using System.Buffers.Binary;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Net;
using FantasyPilotMike.Simulation;

namespace FantasyPilotMikeTests;



/// <summary>F-Hotspot: path periods match f64 formula; join mid-period gets current point.</summary>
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
    
    private static (double X, double Y, ulong Period) Hotspot(HotspotPath h) => (h.X, h.Y, h.Period);

    [Test]
    public void JoinMidPeriod_ReceivesCurrentHotspotOnWelcomeTick()
    {
        const ulong seed = 1;
        var ctx = new WorldTestContext(seed);
        // Advance world into period 1 without any players, then join.
        for (uint t = 0; t < ProtocolConstants.HotspotPeriodTicks; t++)
            ctx.Step(t);

        ctx.Connect(sessionId: 3);
        ctx.Step(ProtocolConstants.HotspotPeriodTicks);
        ctx.GameHello(3, "Ada");
        var batches = ctx.Step(ProtocolConstants.HotspotPeriodTicks + 1);

        var (hx, hy, period) = Hotspot(ctx.World.Hotspot);
        Assert.That(period, Is.EqualTo(1ul));

        var datagrams = batches.SelectMany(b => b.Datagrams).ToList();
        Assert.That(datagrams, Has.Count.EqualTo(1));
        var frames = FrameInspector.ExtractGameFrames(datagrams[0].Span);
        Assert.That(
            FrameInspector.HasOpcodeInOrder(frames, Opcodes.Welcome, Opcodes.Hotspot, Opcodes.Story, Opcodes.TickEnd),
            Is.True);

        var hotspot = frames.First(f => f.Opcode == Opcodes.Hotspot);
        var wireX = BinaryPrimitives.ReadSingleLittleEndian(hotspot.Payload.AsSpan(4));
        var wireY = BinaryPrimitives.ReadSingleLittleEndian(hotspot.Payload.AsSpan(8));
        using (Assert.EnterMultipleScope())
        {
            Assert.That(wireX, Is.EqualTo((float)hx));
            Assert.That(wireY, Is.EqualTo((float)hy));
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
