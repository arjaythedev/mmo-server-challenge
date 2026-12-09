using FantasyPilotMike.Contracts;
using FantasyPilotMike.Net;

namespace FantasyPilotMikeTests;

/// <summary>F-Layer: open map LAYER 0 no-op, LAYER 1 → REJECT 16, before movement.</summary>
public sealed class LayerTests
{
    [Test]
    public void Layer0_IsNoOp_NoReject()
    {
        var ctx = new WorldTestContext();
        ctx.Welcome(sessionId: 1);

        ctx.Layer(sessionId: 1, reliableSeq: 2, layer: 0);
        var batches = ctx.Step(2);

        Assert.That(ctx.World.TryGetSession(1, out var snap), Is.True);
        Assert.That(snap.Layer, Is.EqualTo((byte)0));

        var frames = batches.SelectMany(b => b.Datagrams)
            .SelectMany(d => FrameInspector.ExtractGameFrames(d.Span));
        Assert.That(frames.Any(f => f.Opcode == Opcodes.Reject), Is.False);
    }

    [Test]
    public void Layer1_RejectsWithReason16()
    {
        var ctx = new WorldTestContext();
        ctx.Welcome(sessionId: 1);

        ctx.Layer(sessionId: 1, reliableSeq: 2, layer: 1);
        var batches = ctx.Step(2);

        Assert.That(ctx.World.TryGetSession(1, out var snap), Is.True);
        Assert.That(snap.Layer, Is.EqualTo((byte)0));

        var frames = batches.SelectMany(b => b.Datagrams)
            .SelectMany(d => FrameInspector.ExtractGameFrames(d.Span))
            .ToList();
        var reject = frames.Single(f => f.Opcode == Opcodes.Reject);
        Assert.That(reject.Payload, Is.EqualTo(new byte[] { Opcodes.Layer, ProtocolConstants.RejectLayerNotAllowed }));
    }

    [Test]
    public void LayerAppliedBeforeMovement_SameTick()
    {
        var ctx = new WorldTestContext();
        ctx.Welcome(sessionId: 1);
        Assert.That(ctx.World.TrySetPosition(1, 100f, 100f), Is.True);

        // LAYER reject + MOVE in same tick: layer stays 0, position still steps.
        ctx.Layer(sessionId: 1, reliableSeq: 2, layer: 1);
        ctx.Move(sessionId: 1, moveSeq: 1, dx: 1f, dy: 0f, reliableSeq: 3);
        var batches = ctx.Step(2);

        Assert.That(ctx.World.TryGetSession(1, out var snap), Is.True);
        Assert.That(snap.Layer, Is.EqualTo((byte)0));
        Assert.That(snap.X, Is.EqualTo(105f).Within(1e-4f));
        Assert.That(snap.Y, Is.EqualTo(100f).Within(1e-4f));

        var frames = batches.SelectMany(b => b.Datagrams)
            .SelectMany(d => FrameInspector.ExtractGameFrames(d.Span))
            .ToList();
        Assert.That(frames.Any(f => f.Opcode == Opcodes.Reject), Is.True);
        var tickEnd = frames.Last(f => f.Opcode == Opcodes.TickEnd);
        Assert.That(tickEnd.Payload[^1], Is.EqualTo((byte)0)); // layer byte
    }
}
