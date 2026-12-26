using System.Buffers.Binary;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Net;
using FantasyPilotMike.Simulation;
using FantasyPilotMike.Transport;

namespace FantasyPilotMikeTests;

/// <summary>
/// F-Move: unit_dir(3,-4) then a step matches independent f32; clamp; older sequence ignored.
/// </summary>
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

    [Test]
    public void World_MoveThenStep_MatchesIndependentExpectation()
    {
        var (ctx, session, tick, before) = WelcomeOne();
        ctx.Move(session, moveSeq: 1, dx: 3f, dy: -4f);
        ctx.Step(tick);

        Assert.That(ctx.World.TryGetSession(session, out var after), Is.True);
        var (edx, edy) = Movement.UnitDir(3f, -4f);
        var (ex, ey) = Movement.StepPos(before.X, before.Y, edx, edy);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(after.X, Is.EqualTo(ex));
            Assert.That(after.Y, Is.EqualTo(ey));
            Assert.That(after.Dx, Is.EqualTo(edx));
            Assert.That(after.Dy, Is.EqualTo(edy));
            Assert.That(after.LastMoveSeq, Is.EqualTo(1u));
        }

    }

    [Test]
    public void World_DirectionPersistsAcrossTicksWithoutNewMove()
    {
        var (ctx, session, tick, spawn) = WelcomeOne();
        ctx.Move(session, moveSeq: 1, dx: 3f, dy: -4f);
        ctx.Step(tick++);

        Assert.That(ctx.World.TryGetSession(session, out var mid), Is.True);
        ctx.Step(tick);

        Assert.That(ctx.World.TryGetSession(session, out var after), Is.True);
        var (edx, edy) = Movement.UnitDir(3f, -4f);
        var (ex, ey) = Movement.StepPos(mid.X, mid.Y, edx, edy);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(after.X, Is.EqualTo(ex));
            Assert.That(after.Y, Is.EqualTo(ey));
            Assert.That(after.LastMoveSeq, Is.EqualTo(1u));
            Assert.That(spawn.LastMoveSeq, Is.Zero);
        }

    }

    [Test]
    public void World_OlderSequenceDoesNotReplaceNewer()
    {
        var (ctx, session, tick, _) = WelcomeOne();
        ctx.Move(session, moveSeq: 2, dx: 3f, dy: -4f);
        ctx.Move(session, moveSeq: 1, dx: 0f, dy: 1f);
        ctx.Step(tick++);

        Assert.That(ctx.World.TryGetSession(session, out var afterFirst), Is.True);
        var (edx, edy) = Movement.UnitDir(3f, -4f);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(afterFirst.Dx, Is.EqualTo(edx));
            Assert.That(afterFirst.Dy, Is.EqualTo(edy));
            Assert.That(afterFirst.LastMoveSeq, Is.EqualTo(2u));
        }


        ctx.Move(session, moveSeq: 1, dx: 0f, dy: 1f);
        ctx.Step(tick);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.TryGetSession(session, out var afterOld), Is.True);
            Assert.That(afterOld.Dx, Is.EqualTo(edx));
            Assert.That(afterOld.Dy, Is.EqualTo(edy));
            Assert.That(afterOld.LastMoveSeq, Is.EqualTo(2u));
        }

    }

    [Test]
    public void World_SameTickCoalesce_GreatestSeqWins()
    {
        var (ctx, session, tick, _) = WelcomeOne();
        ctx.Move(session, moveSeq: 1, dx: 0f, dy: 1f);
        ctx.Move(session, moveSeq: 3, dx: 3f, dy: -4f);
        ctx.Move(session, moveSeq: 2, dx: 1f, dy: 0f);
        ctx.Step(tick);

        Assert.That(ctx.World.TryGetSession(session, out var snap), Is.True);
        var (edx, edy) = Movement.UnitDir(3f, -4f);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(snap.Dx, Is.EqualTo(edx));
            Assert.That(snap.Dy, Is.EqualTo(edy));
            Assert.That(snap.LastMoveSeq, Is.EqualTo(3u));
        }

    }

    [Test]
    public void World_StopMove_HaltsFutureMovement()
    {
        var (ctx, session, tick, _) = WelcomeOne();
        ctx.Move(session, moveSeq: 1, dx: 3f, dy: -4f);
        ctx.Step(tick++);
        Assert.That(ctx.World.TryGetSession(session, out var moving), Is.True);

        ctx.Move(session, moveSeq: 2, dx: 0f, dy: 0f);
        ctx.Step(tick++);
        SessionSnapshot stopped;
        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.TryGetSession(session, out stopped), Is.True);
            Assert.That(stopped.Dx, Is.Zero);
            Assert.That(stopped.Dy, Is.Zero);
            // Stop tick applies (0,0) then steps: position equals end of previous tick.
            Assert.That(stopped.X, Is.EqualTo(moving.X));
            Assert.That(stopped.Y, Is.EqualTo(moving.Y));
        }


        ctx.Step(tick);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.TryGetSession(session, out var still), Is.True);
            Assert.That(still.X, Is.EqualTo(stopped.X));
            Assert.That(still.Y, Is.EqualTo(stopped.Y));
        }

    }

    [Test]
    public void World_ClampNearEdge_ViaRepeatedSteps()
    {
        var (ctx, session, tick, _) = WelcomeOne();
        // Drive toward -X/-Y until clamped at origin. Ack each tick so silence timeout does not fire.
        ctx.Move(session, moveSeq: 1, dx: -1f, dy: -1f);
        for (var i = 0; i < 3_000; i++)
        {
            ctx.Ack(session, ack: 2);
            ctx.Step(tick++);
        }

        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.TryGetSession(session, out var snap), Is.True);
            Assert.That(snap.X, Is.Zero);
            Assert.That(snap.Y, Is.Zero);
        }

    }

    [Test]
    public void TickEnd_CarriesLastMoveSeqAndPosition()
    {
        var (ctx, session, tick, before) = WelcomeOne();
        ctx.Move(session, moveSeq: 7, dx: 3f, dy: -4f);
        var batches = ctx.Step(tick);

        var datagram = batches.SelectMany(b => b.Datagrams).Single().Span;
        var frames = FrameInspector.ExtractGameFrames(datagram);
        var tickEnd = frames.Single(f => f.Opcode == Opcodes.TickEnd);
        Assert.That(tickEnd.Payload.Length, Is.EqualTo(18));

        var lastMoveSeq = BinaryPrimitives.ReadUInt32LittleEndian(tickEnd.Payload.AsSpan(4));
        var x = BinaryPrimitives.ReadSingleLittleEndian(tickEnd.Payload.AsSpan(8));
        var y = BinaryPrimitives.ReadSingleLittleEndian(tickEnd.Payload.AsSpan(12));

        var (edx, edy) = Movement.UnitDir(3f, -4f);
        var (ex, ey) = Movement.StepPos(before.X, before.Y, edx, edy);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(lastMoveSeq, Is.EqualTo(7u));
            Assert.That(x, Is.EqualTo(ex));
            Assert.That(y, Is.EqualTo(ey));
        }

    }

    [Test]
    public void LaneStats_NoteDroppedMove_Increments()
    {
        var stats = new LaneStats();
        Assert.That(stats.InboundDroppedMove, Is.Zero);
        stats.NoteDroppedMove();
        stats.NoteDroppedMove();
        Assert.That(stats.InboundDroppedMove, Is.EqualTo(2));
    }

    private static (WorldTestContext Ctx, uint Session, uint NextTick, SessionSnapshot Snap) WelcomeOne(
        uint sessionId = 11,
        ulong seed = 1)
    {
        var ctx = new WorldTestContext(seed);
        uint tick = 0;
        ctx.Connect(sessionId);
        ctx.Step(tick++);
        ctx.GameHello(sessionId, "Mover");
        ctx.Step(tick++);
        SessionSnapshot snap;
        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.TryGetSession(sessionId, out snap), Is.True);
            Assert.That(snap.Phase, Is.EqualTo(SessionPhase.Welcomed));
        }

        return (ctx, sessionId, tick, snap);
    }
}
