using System.Buffers.Binary;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Net;
using FantasyPilotMike.Simulation;

namespace FantasyPilotMikeTests;

/// <summary>F-Use: dedupe, same-tick RESULT, REJECT 15 before cooldown.</summary>
public sealed class UseTests
{
    [Test]
    public void AcceptedUse_EmitsResultSameTick_WithBalance()
    {
        var ctx = new WorldTestContext();
        ctx.Welcome(sessionId: 1);

        // After welcome, RecvNext is 2 (HELLO consumed seq 1).
        ctx.Use(sessionId: 1, reliableSeq: 2, payloadSeq: 42);
        var batches = ctx.Step(2);

        SessionSnapshot snap;
        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.TryGetSession(1, out snap), Is.True);
            Assert.That(snap.Balance, Is.GreaterThan(0ul));
        }


        var frames = batches.SelectMany(b => b.Datagrams)
            .SelectMany(d => FrameInspector.ExtractGameFrames(d.Span))
            .ToList();
        var result = frames.Single(f => f.Opcode == Opcodes.Result);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(BinaryPrimitives.ReadUInt32LittleEndian(result.Payload), Is.EqualTo(42u));
            Assert.That(BinaryPrimitives.ReadUInt64LittleEndian(result.Payload.AsSpan(6)), Is.EqualTo(snap.Balance));
            Assert.That(frames.Any(f => f.Opcode == Opcodes.Reject), Is.False);
        }

    }

    [Test]
    public void DuplicateReliableSeq_DoesNotChangeBalance()
    {
        var ctx = new WorldTestContext();
        ctx.Welcome(sessionId: 1);

        ctx.Use(sessionId: 1, reliableSeq: 2, payloadSeq: 7);
        ctx.Step(2);
        Assert.That(ctx.World.TryGetSession(1, out var afterFirst), Is.True);
        var balance = afterFirst.Balance;

        // Resend of the same reliable group seq — already applied.
        ctx.Use(sessionId: 1, reliableSeq: 2, payloadSeq: 7);
        ctx.Step(3);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.TryGetSession(1, out var afterDup), Is.True);
            Assert.That(afterDup.Balance, Is.EqualTo(balance));
        }


        var frames = ctx.Step(4).SelectMany(b => b.Datagrams)
            .SelectMany(d => FrameInspector.ExtractGameFrames(d.Span));
        // No new RESULT from the duplicate (tick 3 had none either beyond TICK_END).
        Assert.That(frames.Count(f => f.Opcode == Opcodes.Result), Is.Zero);
    }

    [Test]
    public void UseBeforeCooldown_RejectsWithReason15()
    {
        var ctx = new WorldTestContext();
        ctx.Welcome(sessionId: 1);

        ctx.Use(sessionId: 1, reliableSeq: 2, payloadSeq: 1);
        ctx.Step(2);
        Assert.That(ctx.World.TryGetSession(1, out var after), Is.True);
        var balance = after.Balance;

        ctx.Use(sessionId: 1, reliableSeq: 3, payloadSeq: 2);
        var batches = ctx.Step(3);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.TryGetSession(1, out var still), Is.True);
            Assert.That(still.Balance, Is.EqualTo(balance));
        }


        var frames = batches.SelectMany(b => b.Datagrams)
            .SelectMany(d => FrameInspector.ExtractGameFrames(d.Span))
            .ToList();
        var reject = frames.Single(f => f.Opcode == Opcodes.Reject);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(reject.Payload, Is.EqualTo(new byte[] { Opcodes.Use, ProtocolConstants.RejectUseTooSoon }));
            Assert.That(frames.Any(f => f.Opcode == Opcodes.Result), Is.False);
        }

    }
}
