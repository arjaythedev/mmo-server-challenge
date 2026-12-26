using System.Buffers.Binary;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Net;

namespace FantasyPilotMikeTests;

/// <summary>F-Resend: unacked reliable group rides a later snapshot after 5 ticks.</summary>
public sealed class ResendTests
{
    [Test]
    public void UnackedReliable_ResentOnlyAfterFiveTicks_InsideLaterSnapshot()
    {
        var ctx = new WorldTestContext();
        ctx.Connect(sessionId: 9);
        ctx.Step(0);
        ctx.GameHello(9, "Ada");

        // Welcome tick: first reliable group (WELCOME+HOTSPOT).
        var sendTick = 1u;
        var first = ctx.Step(sendTick);
        var firstDg = first.SelectMany(b => b.Datagrams).ToList();
        uint seq;
        using (Assert.EnterMultipleScope())
        {
            Assert.That(firstDg, Has.Count.EqualTo(1));
            Assert.That(TryReadReliableSeq(firstDg[0].Span, out seq), Is.True);
            Assert.That(seq, Is.EqualTo(1u));
            Assert.That(
                FrameInspector.ExtractGameFrames(firstDg[0].Span).Any(f => f.Opcode == Opcodes.Welcome),
                Is.True);
        }


        // Ticks sendTick+1 .. sendTick+4: no resend (still within 5-tick window).
        for (uint t = 1; t < ProtocolConstants.ReliableResendTicks; t++)
        {
            var mid = ctx.Step(sendTick + t);
            var midRel = mid.SelectMany(b => b.Datagrams)
                .Where(d => HasReliableGroup(d.Span))
                .ToList();
            Assert.That(midRel, Is.Empty, $"unexpected reliable at tick {sendTick + t}");
        }

        // At FirstSentTick + 5 the head is eligible again.
        var resendTick = sendTick + (uint)ProtocolConstants.ReliableResendTicks;
        var later = ctx.Step(resendTick);
        var resent = later.SelectMany(b => b.Datagrams)
            .Where(d => HasReliableGroup(d.Span))
            .ToList();
        using (Assert.EnterMultipleScope())
        {
            Assert.That(resent, Has.Count.EqualTo(1));
            Assert.That(TryReadReliableSeq(resent[0].Span, out var resentSeq), Is.True);
            Assert.That(resentSeq, Is.EqualTo(seq));
            Assert.That(
                FrameInspector.ExtractGameFrames(resent[0].Span).Any(f => f.Opcode == Opcodes.Welcome),
                Is.True);

            // Datagrams only come from Step's returned batches (no mid-Step send).
            Assert.That(later.Sum(b => b.Datagrams.Count), Is.GreaterThanOrEqualTo(1));
        }

    }

    private static bool HasReliableGroup(ReadOnlySpan<byte> datagram)
    {
        if (!Wire.TryParseDataHeader(
                datagram, out _, out _, out _, out _, out _, out _, out var nrel, out _))
            return false;
        return nrel > 0;
    }

    private static bool TryReadReliableSeq(ReadOnlySpan<byte> datagram, out uint seq)
    {
        seq = 0;
        if (!Wire.TryParseDataHeader(
                datagram, out _, out _, out _, out _, out _, out _, out var nrel, out var offset))
            return false;
        if (nrel == 0 || offset + 4 > datagram.Length)
            return false;
        seq = BinaryPrimitives.ReadUInt32LittleEndian(datagram.Slice(offset));
        return true;
    }
}
