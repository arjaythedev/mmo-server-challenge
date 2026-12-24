using ChristmasKrampus.Contracts;
using ChristmasKrampus.Game;
using ChristmasKrampus.Net;
using ChristmasKrampus.Transport;

namespace ChristmasKrampusTests;

/// <summary>ADR-018 story loop, aimed CAST, and BOSS/STORY frames on ChristmasKrampus.</summary>
public class BossCastTests
{
    private static List<(byte Op, byte[] Payload)> FramesFor(
        List<(int Port, EndpointId To, byte[] Bytes)> sent, TestClient c) =>
        sent.Where(s => s.To.Equals(c.Endpoint) && s.Bytes[0] == Opcodes.UdpData)
            .SelectMany(s => Seg.Parse(s.Bytes).AllFrames())
            .ToList();

    private static (KrampusHarness H, TestClient C, int Slot) Welcome(ulong seed = 1)
    {
        var h = new KrampusHarness(seed: seed);
        var c = h.Connect(1);
        c.Send(TestClient.HelloFrame("Ada"));
        h.Step();
        return (h, c, h.SlotOf(c));
    }

    private static void Place(KrampusHarness h, int slot, float x, float y)
    {
        h.World.Players.X[slot] = x;
        h.World.Players.Y[slot] = y;
        h.World.Players.Dx[slot] = 0f;
        h.World.Players.Dy[slot] = 0f;
    }

    private static byte[]? Find(List<(byte Op, byte[] Payload)> frames, byte op) =>
        frames.Where(f => f.Op == op).Select(f => f.Payload).LastOrDefault();

    [Test]
    public void JoinSendsStoryWithGrubnasAndZeroPieces()
    {
        var h = new KrampusHarness(seed: 1);
        var c = h.Connect(1);
        c.Send(TestClient.HelloFrame("Ada"));
        var frames = FramesFor(h.Step(), c);
        Assert.That(frames.Select(f => f.Op).Take(3), Is.EqualTo(new[] { Opcodes.Welcome, Opcodes.Hotspot, Opcodes.Story }));
        Assert.That(Find(frames, Opcodes.Story), Is.EqualTo(new byte[] { 0, 0, BossRoster.CastGoblinKing, 0, 0 }));
        Assert.That(h.World.Boss.Spawned, Is.True);
        Assert.That(h.World.Boss.PeriodIndex, Is.EqualTo(0));
    }

    [Test]
    public void JoinNearTheBossAnchorSendsBossAndEngaged()
    {
        var (h, c, slot) = Welcome();
        var anchor = BossAnchors.ForPeriod(0);
        Place(h, slot, anchor.X - 80f, anchor.Y);
        var frames = FramesFor(h.Step(), c);
        Assert.That(Find(frames, Opcodes.Boss), Is.Not.Null);
        var tickEnd = Find(frames, Opcodes.TickEnd)!;
        Assert.That(tickEnd[16], Is.EqualTo(PlayerFlags.Engaged));
    }

    [Test]
    public void JoinFarFromTheBossAnchorOmitsBossAndEngaged()
    {
        var (h, c, slot) = Welcome();
        var anchor = BossAnchors.ForPeriod(0);
        Place(h, slot, anchor.X + ProtocolConstants.KeepRadius, anchor.Y);
        var frames = FramesFor(h.Step(), c);
        Assert.That(Find(frames, Opcodes.Boss), Is.Null);
        var tickEnd = Find(frames, Opcodes.TickEnd)!;
        Assert.That(tickEnd[16], Is.EqualTo(0));
    }

    [Test]
    public void AimedCastInRangeHitsAndEmitsPersonalWithoutTouchingBalance()
    {
        var (h, c, slot) = Welcome();
        var anchor = BossAnchors.ForPeriod(0);
        Place(h, slot, anchor.X - 80f, anchor.Y);
        var balance = h.World.Sessions[slot]!.Balance;
        var hpBefore = h.World.Boss.Hp;
        c.Send(TestClient.CastFrame(CastGeometry.AimOf(80f, 0f)));
        var frames = FramesFor(h.Step(), c);
        Assert.That(h.World.Boss.Hp, Is.EqualTo(hpBefore - BossRoster.PlayerHitDamage));
        Assert.That(h.World.Sessions[slot]!.Balance, Is.EqualTo(balance));
        var personal = Find(frames, Opcodes.Personal)!;
        Assert.That(personal, Is.EqualTo(new byte[] { PersonalOutcome.Hit, h.World.Boss.HpBand }));
        Assert.That(Find(frames, Opcodes.Result), Is.Null);
    }

    [Test]
    public void CastOutOfRangeEmitsOutOfRangeAndLeavesHp()
    {
        var (h, c, slot) = Welcome();
        var anchor = BossAnchors.ForPeriod(0);
        Place(h, slot, anchor.X + ProtocolConstants.KeepRadius, anchor.Y);
        var hpBefore = h.World.Boss.Hp;
        c.Send(TestClient.CastFrame(0));
        var frames = FramesFor(h.Step(), c);
        Assert.That(h.World.Boss.Hp, Is.EqualTo(hpBefore));
        Assert.That(Find(frames, Opcodes.Personal)![0], Is.EqualTo(PersonalOutcome.OutOfRange));
    }

    [Test]
    public void SecondCastInsideCooldownEmitsCooldown()
    {
        var (h, c, slot) = Welcome();
        var anchor = BossAnchors.ForPeriod(0);
        Place(h, slot, anchor.X - 40f, anchor.Y);
        var aim = CastGeometry.AimOf(40f, 0f);
        c.Send(TestClient.CastFrame(aim));
        h.Step();
        var hpAfterHit = h.World.Boss.Hp;
        c.Send(TestClient.CastFrame(aim));
        var frames = FramesFor(h.Step(), c);
        Assert.That(h.World.Boss.Hp, Is.EqualTo(hpAfterHit));
        Assert.That(Find(frames, Opcodes.Personal)![0], Is.EqualTo(PersonalOutcome.Cooldown));
    }

    [Test]
    public void CastAimedAwayFromTheBossMisses()
    {
        var (h, c, slot) = Welcome();
        var anchor = BossAnchors.ForPeriod(0);
        Place(h, slot, anchor.X - 40f, anchor.Y);
        var hpBefore = h.World.Boss.Hp;
        c.Send(TestClient.CastFrame(CastGeometry.AimOf(0f, 1f)));
        var frames = FramesFor(h.Step(), c);
        Assert.That(h.World.Boss.Hp, Is.EqualTo(hpBefore));
        Assert.That(Find(frames, Opcodes.Personal)![0], Is.EqualTo(PersonalOutcome.Miss));
    }

    [Test]
    public void DefeatSendsStoryAndMissesCastsThenNextIdentitySpawns()
    {
        var (h, c, slot) = Welcome();
        var anchor = BossAnchors.ForPeriod(0);
        Place(h, slot, anchor.X - 80f, anchor.Y);
        h.World.Boss.ApplyHit(BossRoster.MaxHp);
        var defeat = FramesFor(h.Step(), c);
        Assert.That(h.World.Boss.Defeated, Is.True);
        Assert.That(Find(defeat, Opcodes.Story), Is.EqualTo(new byte[] { 0, 0, BossRoster.CastGoblinKing, 1, 1 }));
        Assert.That(Find(defeat, Opcodes.Boss)![7], Is.EqualTo(0));

        c.Send(TestClient.CastFrame(CastGeometry.AimOf(80f, 0f)));
        var miss = FramesFor(h.Step(), c);
        Assert.That(Find(miss, Opcodes.Personal)![0], Is.EqualTo(PersonalOutcome.Miss));
        Assert.That(h.World.Boss.Hp, Is.EqualTo(0u));
        Assert.That(h.World.Boss.Pieces, Is.EqualTo(1));

        List<(byte Op, byte[] Payload)> spawn = miss;
        for (var i = 0; i < BossRoster.DefeatHoldTicks + 2 && h.World.Boss.Defeated; i++)
        {
            c.Data();
            spawn = FramesFor(h.Step(), c);
        }

        Assert.That(h.World.Boss.Defeated, Is.False);
        Assert.That(h.World.Boss.PeriodIndex, Is.EqualTo(1));
        Assert.That(Find(spawn, Opcodes.Story), Is.EqualTo(new byte[] { 1, 0, BossRoster.CastArakokra, 1, 0 }));
    }

    [Test]
    public void ThreeTrophyDefeatsSummonSantaThenKrampusThenReset()
    {
        var (h, c, slot) = Welcome();
        DefeatAndAdvance(h, c, slot);
        Assert.That(h.World.Boss.PeriodIndex, Is.EqualTo(1));
        DefeatAndAdvance(h, c, slot);
        Assert.That(h.World.Boss.PeriodIndex, Is.EqualTo(2));
        var santa = DefeatAndAdvance(h, c, slot);
        Assert.That(Find(santa, Opcodes.Story), Is.EqualTo(new byte[] { 4, 0, BossRoster.CastSanta, 3, 0 }));
        Assert.That(BossAnchors.ForPeriod(h.World.Boss.PeriodIndex), Is.EqualTo(new BossAnchors.Anchor(4600f, 5400f)));

        var krampus = DefeatAndAdvance(h, c, slot);
        Assert.That(Find(krampus, Opcodes.Story), Is.EqualTo(new byte[] { 4, 1, BossRoster.CastKrampus, 3, 0 }));

        var reset = DefeatAndAdvance(h, c, slot);
        Assert.That(Find(reset, Opcodes.Story), Is.EqualTo(new byte[] { 0, 0, BossRoster.CastGoblinKing, 0, 0 }));
        Assert.That(h.World.Boss.Pieces, Is.EqualTo(0));
        Assert.That(h.World.Boss.HpBand, Is.EqualTo(BossRoster.FullHpBand));
    }

    private static List<(byte Op, byte[] Payload)> DefeatAndAdvance(KrampusHarness h, TestClient c, int slot)
    {
        var anchor = BossAnchors.ForPeriod(h.World.Boss.PeriodIndex);
        Place(h, slot, anchor.X - 80f, anchor.Y);
        h.World.Boss.ApplyHit(BossRoster.MaxHp);
        c.Data();
        h.Step();
        Assert.That(h.World.Boss.Defeated, Is.True);
        List<(byte Op, byte[] Payload)> spawn = [];
        for (var i = 0; i < BossRoster.DefeatHoldTicks + 2 && h.World.Boss.Defeated; i++)
        {
            c.Data();
            spawn = FramesFor(h.Step(), c);
        }

        Assert.That(h.World.Boss.Defeated, Is.False);
        return spawn;
    }

    [Test]
    public void TenPlayerHitsDropTheBoss()
    {
        var (h, c, slot) = Welcome();
        var anchor = BossAnchors.ForPeriod(0);
        Place(h, slot, anchor.X - 80f, anchor.Y);
        var aim = CastGeometry.AimOf(80f, 0f);
        for (var i = 0; i < 10; i++)
        {
            c.Send(TestClient.CastFrame(aim));
            h.Step();
            for (var cool = 0; cool < ProtocolConstants.CastCooldownTicks; cool++)
            {
                c.Data();
                h.Step();
            }
        }

        Assert.That(h.World.Boss.Hp, Is.EqualTo(0u));
        Assert.That(h.World.Boss.Defeated, Is.True);
    }

    [Test]
    public void ResolveHitStunsPlayerInTheTelegraphAndBlocksMove()
    {
        var (h, c, slot) = Welcome();
        var anchor = BossAnchors.ForPeriod(0);
        Place(h, slot, anchor.X - 80f, anchor.Y);

        for (var i = 0; i < 80 && h.World.Boss.CastPhase != BossCastPhase.Telegraph; i++)
        {
            c.Data();
            h.Step();
        }

        Assert.That(h.World.Boss.CastPhase, Is.EqualTo(BossCastPhase.Telegraph));
        var (ax, ay) = CastGeometry.AimUnit(h.World.Boss.Aim);
        Place(h, slot, anchor.X + ax * 80f, anchor.Y + ay * 80f);

        for (var i = 0; i < 40 && h.World.Boss.CastPhase != BossCastPhase.Resolve; i++)
        {
            c.Data();
            h.Step();
        }

        Assert.That(h.World.Boss.CastPhase, Is.EqualTo(BossCastPhase.Resolve));
        Assert.That(h.World.Sessions[slot]!.StunUntilTick, Is.GreaterThan(h.Tick - 1));

        var xBefore = h.World.Players.X[slot];
        var yBefore = h.World.Players.Y[slot];
        c.Send(TestClient.MoveFrame(1, 1f, 0f));
        h.Step();
        Assert.That(h.World.Players.X[slot], Is.EqualTo(xBefore));
        Assert.That(h.World.Players.Y[slot], Is.EqualTo(yBefore));
    }

    [Test]
    public void ResolveMissesPlayerOutsideTheTelegraph()
    {
        var (h, c, slot) = Welcome();
        var anchor = BossAnchors.ForPeriod(0);
        Place(h, slot, anchor.X - 80f, anchor.Y);

        for (var i = 0; i < 80 && h.World.Boss.CastPhase != BossCastPhase.Telegraph; i++)
        {
            c.Data();
            h.Step();
        }

        Assert.That(h.World.Boss.CastPhase, Is.EqualTo(BossCastPhase.Telegraph));
        var (ax, ay) = CastGeometry.AimUnit(h.World.Boss.Aim);
        Place(h, slot, anchor.X - ax * 80f, anchor.Y - ay * 80f);

        for (var i = 0; i < 40 && h.World.Boss.CastPhase != BossCastPhase.Resolve; i++)
        {
            c.Data();
            h.Step();
        }

        Assert.That(h.World.Boss.CastPhase, Is.EqualTo(BossCastPhase.Resolve));
        Assert.That(h.World.Sessions[slot]!.StunUntilTick, Is.EqualTo(0u));
    }

    [Test]
    public void KrampusPatternWrapsAfterTheAnnulus()
    {
        Assert.That(BossOffense.KrampusPattern(0), Is.EqualTo((byte)0));
        Assert.That(BossOffense.KrampusPattern(5), Is.EqualTo((byte)5));
        Assert.That(BossOffense.KrampusPattern(6), Is.EqualTo((byte)0));
        Assert.That(BossOffense.KrampusPattern(11), Is.EqualTo((byte)5));
    }

    [Test]
    public void KrampusHitsFollowTheBorrowedPattern()
    {
        const float ox = 4600f;
        const float oy = 5400f;
        const short aim = 0;

        Assert.That(BossOffense.Hits(BossRoster.CastKrampus, ox, oy, aim, ox + 80f, oy, 0), Is.True);
        Assert.That(BossOffense.Hits(BossRoster.CastKrampus, ox, oy, aim, ox - 80f, oy, 0), Is.False);

        Assert.That(BossOffense.Hits(BossRoster.CastKrampus, ox, oy, aim, ox + 80f, oy, 1), Is.True);
        Assert.That(BossOffense.Hits(BossRoster.CastKrampus, ox, oy, aim, ox + 80f, oy + 30f, 1), Is.False);

        Assert.That(BossOffense.Hits(BossRoster.CastKrampus, ox, oy, aim, ox, oy + 112f, 5), Is.True);
        Assert.That(BossOffense.Hits(BossRoster.CastKrampus, ox, oy, aim, ox, oy, 5), Is.False);
        Assert.That(BossOffense.Hits(BossRoster.CastKrampus, ox, oy, aim, ox, oy + 112f), Is.True);
    }

    [Test]
    public void KrampusTelegraphPicksAPatternFromTheTickAndStunsThatShape()
    {
        var (h, c, slot) = Welcome();
        for (var i = 0; i < 4; i++)
            DefeatAndAdvance(h, c, slot);

        Assert.That(h.World.Boss.CastId, Is.EqualTo(BossRoster.CastKrampus));
        var anchor = BossAnchors.ForPeriod(h.World.Boss.PeriodIndex);
        Place(h, slot, anchor.X - 80f, anchor.Y);

        for (var i = 0; i < 80 && h.World.Boss.CastPhase != BossCastPhase.Telegraph; i++)
        {
            c.Data();
            h.Step();
        }

        Assert.That(h.World.Boss.CastPhase, Is.EqualTo(BossCastPhase.Telegraph));
        var telegraphTick = h.Tick - 1;
        Assert.That(h.World.Boss.CastPattern, Is.EqualTo(BossOffense.KrampusPattern(telegraphTick)));

        var pattern = h.World.Boss.CastPattern;
        if (pattern == 5)
            Place(h, slot, anchor.X, anchor.Y + 112f);
        else if (pattern == 0)
        {
            var (ax, ay) = CastGeometry.AimUnit(h.World.Boss.Aim);
            Place(h, slot, anchor.X + ax * 80f, anchor.Y + ay * 80f);
        }
        else if (pattern == 2)
        {
            // Mid-sector, clear of Nerissa's three gap wedges.
            const float mid = MathF.PI / 3f;
            Place(h, slot, anchor.X + MathF.Cos(mid) * 40f, anchor.Y + MathF.Sin(mid) * 40f);
        }
        else
        {
            var (ax, ay) = CastGeometry.AimUnit(h.World.Boss.Aim);
            var dist = pattern == 3 ? 105f : 80f;
            Place(h, slot, anchor.X + ax * dist, anchor.Y + ay * dist);
        }

        for (var i = 0; i < 40 && h.World.Boss.CastPhase != BossCastPhase.Resolve; i++)
        {
            c.Data();
            h.Step();
        }

        Assert.That(h.World.Boss.CastPhase, Is.EqualTo(BossCastPhase.Resolve));
        Assert.That(h.World.Sessions[slot]!.StunUntilTick, Is.GreaterThan(h.Tick - 1));
    }
}
