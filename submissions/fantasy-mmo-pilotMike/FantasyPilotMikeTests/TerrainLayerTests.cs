using FantasyPilotMike.Contracts;
using FantasyPilotMike.Net;
using FantasyPilotMike.Terrain;
using FantasyPilotMike.Transport;

namespace FantasyPilotMikeTests;

/// <summary>F-Layer17: locked layer is 17; disallowed or layer &gt;= 4 is 16; current layer is a no-op.</summary>
public sealed class TerrainLayerTests
{
    [Test]
    public void AllowedButLocked_Rejects17()
    {
        var ctx = new WorldTestContext(seed: 1, SwitchMap());
        ctx.Welcome(sessionId: 1);
        Assert.That(ctx.World.TrySetPosition(1, 251f, 251f), Is.True);

        ctx.Layer(sessionId: 1, reliableSeq: 2, layer: 1);
        var batches = ctx.Step(2);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.TryGetSession(1, out var snap), Is.True);
            Assert.That(snap.Layer, Is.Zero);
            Assert.That(RejectPayload(batches), Is.EqualTo(new byte[] { Opcodes.Layer, ProtocolConstants.RejectLayerLocked }));
        }

    }

    [Test]
    public void DisallowedAndLocked_Rejects16()
    {
        var ctx = new WorldTestContext(seed: 1, SwitchMap());
        ctx.Welcome(sessionId: 1);
        Assert.That(ctx.World.TrySetPosition(1, 1f, 1f), Is.True);

        ctx.Layer(sessionId: 1, reliableSeq: 2, layer: 1);
        var batches = ctx.Step(2);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.TryGetSession(1, out var snap), Is.True);
            Assert.That(snap.Layer, Is.Zero);
            Assert.That(RejectPayload(batches), Is.EqualTo(new byte[] { Opcodes.Layer, ProtocolConstants.RejectLayerNotAllowed }));
        }

    }

    [Test]
    public void LayerFourOrMore_Rejects16()
    {
        var ctx = new WorldTestContext(seed: 1, SwitchMap());
        ctx.Welcome(sessionId: 1);
        Assert.That(ctx.World.TrySetPosition(1, 251f, 251f), Is.True);

        ctx.Layer(sessionId: 1, reliableSeq: 2, layer: 4);
        var batches = ctx.Step(2);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.TryGetSession(1, out var snap), Is.True);
            Assert.That(snap.Layer, Is.Zero);
            Assert.That(RejectPayload(batches), Is.EqualTo(new byte[] { Opcodes.Layer, ProtocolConstants.RejectLayerNotAllowed }));
        }

    }

    [Test]
    public void CurrentLayer_IsNoOp()
    {
        var ctx = new WorldTestContext(seed: 1, SwitchMap());
        ctx.Welcome(sessionId: 1);
        Assert.That(ctx.World.TrySetPosition(1, 251f, 251f), Is.True);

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

    private static TerrainMap SwitchMap()
    {
        var cells = new byte[TerrainMap.CellCount];
        Array.Fill(cells, (byte)1);
        cells[10 * TerrainMap.GridSize + 10] = 3;
        return TerrainMap.FromCells(cells, freeMask: 1, hotspotMask: 1);
    }

    private static byte[] RejectPayload(PortBatch[] batches)
    {
        var frames = batches.SelectMany(b => b.Datagrams)
            .SelectMany(d => FrameInspector.ExtractGameFrames(d.Span))
            .ToList();
        return frames.Single(f => f.Opcode == Opcodes.Reject).Payload;
    }
}
