using FantasyPilotMike.Contracts;
using FantasyPilotMike.Game;
using FantasyPilotMike.Net;
using FantasyPilotMike.Simulation;
using FantasyPilotMike.Transport;

namespace FantasyPilotMikeTests;

/// <summary>F-Story / F-Defeat: ADR-018 defeat-driven boss ladder and reliable STORY frame.</summary>
public sealed class BossStoryTests
{
    private static readonly BossAnchors.Anchor MarketAnchor = new(4600f, 5400f);

    [Test]
    public void AppendStory_IsEightBytes_AndRoundTripsFields()
    {
        var buf = new List<byte>();
        Wire.AppendStory(buf, periodIndex: 4, phase: 1, castId: BossRoster.CastKrampus, pieces: 3, defeated: 1);

        Assert.That(buf, Has.Count.EqualTo(Wire.StoryFrameBytes));
        var frames = new List<(byte Opcode, byte[] Payload)>();
        Assert.That(Wire.ForEachFrame(buf.ToArray(), (op, payload) =>
        {
            frames.Add((op, payload.ToArray()));
            return true;
        }), Is.True);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(frames, Has.Count.EqualTo(1));
            Assert.That(frames[0].Opcode, Is.EqualTo(Opcodes.Story));
            Assert.That(frames[0].Payload, Is.EqualTo(new byte[] { 4, 1, BossRoster.CastKrampus, 3, 1 }));
        }
    }

    [Test]
    public void Join_SendsStoryOnWelcome_WithZeroPiecesAndNotDefeated()
    {
        var ctx = new WorldTestContext(seed: 1);
        ctx.Connect(1, portIndex: 0);
        ctx.Step(0);
        ctx.GameHello(1, "Ada", portIndex: 0);
        var batches = ctx.Step(1);

        var frames = ExtractFrames(batches);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(
                FrameInspector.HasOpcodeInOrder(
                    frames,
                    Opcodes.Welcome,
                    Opcodes.Hotspot,
                    Opcodes.Story,
                    Opcodes.TickEnd),
                Is.True);
            Assert.That(FindStory(frames), Is.EqualTo(new byte[] { 0, 0, 0, 0, 0 }));
        }
    }

    [Test]
    public void Defeat_SendsStoryAndZeroHpBand_CastWhileDefeatedIsMiss_ThenSpawnSendsStory()
    {
        var ctx = new WorldTestContext(seed: 1);
        ctx.Welcome(1);
        var anchor = BossAnchors.ForPeriod(0);
        Assert.That(ctx.World.TrySetPosition(1, anchor.X - 80f, anchor.Y), Is.True);

        // Tick 2 is the defeat tick.
        ctx.World.Boss.ApplyHit(BossRoster.MaxHp);
        var defeatBatches = ctx.Step(2);
        var defeatFrames = ExtractFrames(defeatBatches);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.Boss.Defeated, Is.True);
            Assert.That(ctx.World.Boss.HpBand, Is.EqualTo(0));
            Assert.That(FindStory(defeatFrames), Is.EqualTo(new byte[] { 0, 0, 0, 1, 1 }));
            var bossAt = defeatFrames.FindIndex(f => f.Opcode == Opcodes.Boss);
            Assert.That(bossAt, Is.GreaterThan(0));
            Assert.That(defeatFrames[bossAt].Payload[7], Is.EqualTo(0));
        }

        // A cast aimed at the defeated boss is a Miss with no damage or piece credit.
        var aim = CastGeometry.AimOf(80f, 0f);
        ctx.Cast(sessionId: 1, reliableSeq: 2, aim: aim);
        var castBatches = ctx.Step(3);
        var castFrames = ExtractFrames(castBatches);
        var personal = castFrames.Single(f => f.Opcode == Opcodes.Personal);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(personal.Payload[0], Is.EqualTo(PersonalOutcome.Miss));
            Assert.That(personal.Payload[1], Is.EqualTo(0));
            Assert.That(ctx.World.Boss.Hp, Is.EqualTo(0u));
            Assert.That(ctx.World.Boss.Pieces, Is.EqualTo(1));
            Assert.That(ctx.World.Boss.PieceMask, Is.EqualTo(1));
        }

        // Hold out the remaining ticks; the next identity spawns with a STORY frame.
        PortBatch[] spawnBatches = castBatches;
        uint tick = 4;
        while (ctx.World.Boss.Defeated && tick < 64)
            spawnBatches = ctx.Step(tick++);
        var spawnFrames = ExtractFrames(spawnBatches);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.Boss.Defeated, Is.False);
            Assert.That(ctx.World.Boss.PeriodIndex, Is.EqualTo(1));
            Assert.That(ctx.World.Boss.CastId, Is.EqualTo(BossRoster.CastArakokra));
            Assert.That(ctx.World.Boss.Pieces, Is.EqualTo(1));
            Assert.That(FindStory(spawnFrames), Is.EqualTo(new byte[] { 1, 0, BossRoster.CastArakokra, 1, 0 }));
        }
    }

    [Test]
    public void ThreeDistinctDefeats_SummonSantaAtMarket_SantaFallsToKrampus_KrampusResetsCycle()
    {
        var ctx = new WorldTestContext(seed: 1);
        ctx.Connect(1, portIndex: 0);
        ctx.Step(0);
        ctx.GameHello(1, "Ada", portIndex: 0);
        ctx.Step(1);
        uint tick = 2;

        // Defeat period 0 (Grubnas) -> Arakokra, 1 piece.
        var spawnFrames = DefeatAndAdvance(ctx, ref tick);
        Assert.That(FindStory(ExtractFrames(spawnFrames)), Is.EqualTo(new byte[] { 1, 0, BossRoster.CastArakokra, 1, 0 }));

        // Defeat period 1 (Arakokra) -> Medusa, 2 pieces.
        spawnFrames = DefeatAndAdvance(ctx, ref tick);
        Assert.That(FindStory(ExtractFrames(spawnFrames)), Is.EqualTo(new byte[] { 2, 0, BossRoster.CastMedusa, 2, 0 }));

        // Defeat period 2 (Medusa) -> 3 distinct pieces summon Santa at the market anchor.
        spawnFrames = DefeatAndAdvance(ctx, ref tick);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(FindStory(ExtractFrames(spawnFrames)), Is.EqualTo(new byte[] { 4, 0, BossRoster.CastSanta, 3, 0 }));
            Assert.That(ctx.World.Boss.PeriodIndex, Is.EqualTo(BossRoster.SantaPeriod));
            Assert.That(ctx.World.Boss.Phase, Is.EqualTo(0));
            Assert.That(ctx.World.Boss.CastId, Is.EqualTo(BossRoster.CastSanta));
            Assert.That(ctx.World.Boss.Pieces, Is.EqualTo(3));
            Assert.That(BossAnchors.ForPeriod(ctx.World.Boss.PeriodIndex), Is.EqualTo(MarketAnchor));
        }

        // Santa stands at the market anchor: a cast there hits, and the anchor drives Engaged/BOSS.
        Assert.That(ctx.World.TrySetPosition(1, MarketAnchor.X - 80f, MarketAnchor.Y), Is.True);
        var aim = CastGeometry.AimOf(80f, 0f);
        ctx.Cast(sessionId: 1, reliableSeq: 2, aim: aim);
        var santaHitBatches = ctx.Step(tick++);
        var santaHitFrames = ExtractFrames(santaHitBatches);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(santaHitFrames.Single(f => f.Opcode == Opcodes.Personal).Payload[0], Is.EqualTo(PersonalOutcome.Hit));
            Assert.That(santaHitFrames.Any(f => f.Opcode == Opcodes.Boss), Is.True);
        }

        // Defeat Santa -> Krampus at the same anchor, phase 1, no new piece.
        spawnFrames = DefeatAndAdvance(ctx, ref tick);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(FindStory(ExtractFrames(spawnFrames)), Is.EqualTo(new byte[] { 4, 1, BossRoster.CastKrampus, 3, 0 }));
            Assert.That(ctx.World.Boss.PeriodIndex, Is.EqualTo(BossRoster.SantaPeriod));
            Assert.That(ctx.World.Boss.Phase, Is.EqualTo(1));
            Assert.That(ctx.World.Boss.CastId, Is.EqualTo(BossRoster.CastKrampus));
            Assert.That(ctx.World.Boss.Pieces, Is.EqualTo(3));
            Assert.That(BossAnchors.ForPeriod(ctx.World.Boss.PeriodIndex), Is.EqualTo(MarketAnchor));
        }

        // Defeat Krampus -> cycle resets to Grubnas with zero pieces.
        spawnFrames = DefeatAndAdvance(ctx, ref tick);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(FindStory(ExtractFrames(spawnFrames)), Is.EqualTo(new byte[] { 0, 0, BossRoster.CastGoblinKing, 0, 0 }));
            Assert.That(ctx.World.Boss.PeriodIndex, Is.EqualTo(0));
            Assert.That(ctx.World.Boss.Phase, Is.EqualTo(0));
            Assert.That(ctx.World.Boss.CastId, Is.EqualTo(BossRoster.CastGoblinKing));
            Assert.That(ctx.World.Boss.Pieces, Is.EqualTo(0));
            Assert.That(ctx.World.Boss.PieceMask, Is.EqualTo(0));
            Assert.That(ctx.World.Boss.HpBand, Is.EqualTo(BossRoster.FullHpBand));
        }
    }

    private static PortBatch[] DefeatAndAdvance(WorldTestContext ctx, ref uint tick)
    {
        ctx.World.Boss.ApplyHit(BossRoster.MaxHp);
        var defeatBatches = ctx.Step(tick++);
        Assert.That(FindStory(ExtractFrames(defeatBatches)), Is.Not.Null);
        Assert.That(ctx.World.Boss.Defeated, Is.True);

        PortBatch[] last = defeatBatches;
        for (var i = 0; i < BossRoster.DefeatHoldTicks; i++)
            last = ctx.Step(tick++);
        Assert.That(ctx.World.Boss.Defeated, Is.False);
        return last;
    }

    private static List<(byte Opcode, byte[] Payload)> ExtractFrames(IEnumerable<PortBatch> batches) =>
        batches.SelectMany(b => b.Datagrams)
            .SelectMany(d => FrameInspector.ExtractGameFrames(d.Span))
            .ToList();

    private static byte[]? FindStory(List<(byte Opcode, byte[] Payload)> frames)
    {
        for (var i = frames.Count - 1; i >= 0; i--)
        {
            if (frames[i].Opcode == Opcodes.Story)
                return frames[i].Payload;
        }

        return null;
    }
}
