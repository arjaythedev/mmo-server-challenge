using System.Buffers.Binary;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Hosting;
using FantasyPilotMike.Net;
using FantasyPilotMike.Simulation;
using FantasyPilotMike.Transport;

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

        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.TryGetSession(1, out var snap), Is.True);
            Assert.That(snap.Layer, Is.Zero);
        }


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

        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.TryGetSession(1, out var snap), Is.True);
            Assert.That(snap.Layer, Is.Zero);
        }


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

        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.TryGetSession(1, out var snap), Is.True);
            Assert.That(snap.Layer, Is.Zero);
            Assert.That(snap.X, Is.EqualTo(105f).Within(1e-4f));
            Assert.That(snap.Y, Is.EqualTo(100f).Within(1e-4f));
        }


        var frames = batches.SelectMany(b => b.Datagrams)
            .SelectMany(d => FrameInspector.ExtractGameFrames(d.Span))
            .ToList();
        Assert.That(frames.Any(f => f.Opcode == Opcodes.Reject), Is.True);
        var tickEnd = frames.Last(f => f.Opcode == Opcodes.TickEnd);
        Assert.That(tickEnd.Payload[^1], Is.Zero); // layer byte
    }

    [Test]
    public void LayerGapWaits_ThenRejectsWhenCursorCatchesUp()
    {
        var ctx = new WorldTestContext();
        ctx.Welcome(sessionId: 1);

        // LAYER arrives one seq ahead of RecvNext (gap); must wait, not drop.
        ctx.Layer(sessionId: 1, reliableSeq: 3, layer: 1);
        var mid = ctx.Step(2);
        Assert.That(
            mid.SelectMany(b => b.Datagrams).SelectMany(d => FrameInspector.ExtractGameFrames(d.Span))
                .Any(f => f.Opcode == Opcodes.Reject),
            Is.False);

        // Fill the gap with a MOVE RecvAdvance at seq 2.
        ctx.Move(sessionId: 1, moveSeq: 1, dx: 0f, dy: 0f, reliableSeq: 2);
        var batches = ctx.Step(3);

        var frames = batches.SelectMany(b => b.Datagrams)
            .SelectMany(d => FrameInspector.ExtractGameFrames(d.Span))
            .ToList();
        var reject = frames.Single(f => f.Opcode == Opcodes.Reject);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(reject.Payload, Is.EqualTo(new byte[] { Opcodes.Layer, ProtocolConstants.RejectLayerNotAllowed }));
            Assert.That(ctx.World.TryGetSession(1, out var snap), Is.True);
            Assert.That(snap.Layer, Is.Zero);
        }

    }

    [Test]
    [NonParallelizable]
    public void Layer1_RejectQueuedAndSentSameStep_AckedOnPeerAck()
    {
        var ctx = new WorldTestContext();
        ctx.Welcome(sessionId: 1);
        GameMetrics.ResetForTests();

        ctx.Layer(sessionId: 1, reliableSeq: 2, layer: 1);
        var batches = ctx.Step(2);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(GameMetrics.RejectQueued, Is.EqualTo(1));
            Assert.That(GameMetrics.RejectSent, Is.EqualTo(1));
            Assert.That(GameMetrics.RejectAcked, Is.Zero);
            Assert.That(GameMetrics.RejectResent, Is.Zero);
        }


        var rejectDatagram = batches
            .SelectMany(b => b.Datagrams)
            .Single(d => FrameInspector.ExtractGameFrames(d.Span).Any(f => f.Opcode == Opcodes.Reject));
        Assert.That(TryReadReliableSeq(rejectDatagram.Span, out var rejectSeq), Is.True);

        ctx.Ack(sessionId: 1, ack: rejectSeq + 1);
        ctx.Step(3);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(GameMetrics.RejectAcked, Is.EqualTo(1));
            Assert.That(GameMetrics.RejectSent, Is.EqualTo(1));
            Assert.That(GameMetrics.RejectResent, Is.Zero);
        }

    }

    [Test]
    public void UseAndLayer_SameReliableSeq_RejectsAndLeavesCursorAtNext()
    {
        var ctx = new WorldTestContext();
        ctx.Welcome(sessionId: 1);

        // USE is earlier in the same body. It must not consume the sequence out from under LAYER.
        ctx.Use(sessionId: 1, reliableSeq: 2, payloadSeq: 1, commit: false);
        ctx.Layer(sessionId: 1, reliableSeq: 2, layer: 1, commit: false);
        ctx.CommitReliable(sessionId: 1, seq: 2);
        var batches = ctx.Step(2);

        SessionSnapshot snap;
        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.TryGetSession(1, out snap), Is.True);
            Assert.That(snap.Layer, Is.Zero);
            Assert.That(snap.Balance, Is.GreaterThan(0ul));
        }

        AssertSingleLayerReject(batches);

        // Cursor advanced by one, so seq 3 is the next body, not a duplicate and not a gap.
        ctx.Layer(sessionId: 1, reliableSeq: 3, layer: 1);
        var next = ctx.Step(3);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.TryGetSession(1, out snap), Is.True);
            Assert.That(snap.Layer, Is.Zero);
        }

        AssertSingleLayerReject(next);
    }

    [Test]
    public void MoveAndLayer_SameReliableSeq_StepsAndRejectsOnce()
    {
        var ctx = new WorldTestContext();
        ctx.Welcome(sessionId: 1);
        Assert.That(ctx.World.TrySetPosition(1, 100f, 100f), Is.True);

        ctx.Move(sessionId: 1, moveSeq: 1, dx: 1f, dy: 0f, reliableSeq: 2, commit: false);
        ctx.Layer(sessionId: 1, reliableSeq: 2, layer: 1, commit: false);
        ctx.CommitReliable(sessionId: 1, seq: 2);
        var batches = ctx.Step(2);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.TryGetSession(1, out var snap), Is.True);
            Assert.That(snap.Layer, Is.Zero);
            Assert.That(snap.X, Is.EqualTo(105f).Within(1e-4f));
            Assert.That(snap.Y, Is.EqualTo(100f).Within(1e-4f));
        }

        AssertSingleLayerReject(batches);

        ctx.Layer(sessionId: 1, reliableSeq: 3, layer: 1);
        var next = ctx.Step(3);
        AssertSingleLayerReject(next);
    }

    [Test]
    public void UseAndLayer_SameReliableSeq_WaitsForGapThenBothApply()
    {
        var ctx = new WorldTestContext();
        ctx.Welcome(sessionId: 1);

        ctx.Use(sessionId: 1, reliableSeq: 3, payloadSeq: 1, commit: false);
        ctx.Layer(sessionId: 1, reliableSeq: 3, layer: 1, commit: false);
        ctx.CommitReliable(sessionId: 1, seq: 3);
        var mid = ctx.Step(2);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(CountOpcode(mid, Opcodes.Reject), Is.Zero);
            Assert.That(ctx.World.TryGetSession(1, out var held), Is.True);
            Assert.That(held.Balance, Is.Zero);
        }


        ctx.Move(sessionId: 1, moveSeq: 1, dx: 0f, dy: 0f, reliableSeq: 2);
        var batches = ctx.Step(3);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.TryGetSession(1, out var snap), Is.True);
            Assert.That(snap.Layer, Is.Zero);
            Assert.That(snap.Balance, Is.GreaterThan(0ul));
        }

        AssertSingleLayerReject(batches);
        Assert.That(CountOpcode(batches, Opcodes.Result), Is.EqualTo(1));
    }

    [Test]
    public void UseAndLayer_SameReliableSeq_ResendInOneDrainAppliesOnce()
    {
        var ctx = new WorldTestContext();
        ctx.Welcome(sessionId: 1);

        EnqueueUseAndIllegalLayer(ctx, seq: 2);
        EnqueueUseAndIllegalLayer(ctx, seq: 2);
        var batches = ctx.Step(2);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.TryGetSession(1, out var snap), Is.True);
            Assert.That(snap.Layer, Is.Zero);
            Assert.That(snap.Balance, Is.GreaterThan(0ul));
            Assert.That(CountOpcode(batches, Opcodes.Result), Is.EqualTo(1));
        }

        AssertSingleLayerReject(batches);
    }

    private static void EnqueueUseAndIllegalLayer(WorldTestContext ctx, uint seq)
    {
        ctx.Use(sessionId: 1, reliableSeq: seq, payloadSeq: 1, commit: false);
        ctx.Layer(sessionId: 1, reliableSeq: seq, layer: 1, commit: false);
        ctx.CommitReliable(sessionId: 1, seq: seq);
    }

    private static void AssertSingleLayerReject(IEnumerable<PortBatch> batches)
    {
        var reject = Frames(batches).Single(f => f.Opcode == Opcodes.Reject);
        Assert.That(reject.Payload, Is.EqualTo(new byte[] { Opcodes.Layer, ProtocolConstants.RejectLayerNotAllowed }));
    }

    private static int CountOpcode(IEnumerable<PortBatch> batches, byte opcode) =>
        Frames(batches).Count(f => f.Opcode == opcode);

    private static IEnumerable<(byte Opcode, byte[] Payload)> Frames(IEnumerable<PortBatch> batches) =>
        batches.SelectMany(b => b.Datagrams)
            .SelectMany(d => FrameInspector.ExtractGameFrames(d.Span))
            .Select(f => (f.Opcode, f.Payload));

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
