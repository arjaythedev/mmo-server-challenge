using FantasyPilotMike.Contracts;
using FantasyPilotMike.Game;
using FantasyPilotMike.Net;
using FantasyPilotMike.Terrain;
using FantasyPilotMike.Transport;

namespace FantasyPilotMikeTests;

/// <summary>F-BossAnchor: fixed period anchors (ADR-014/ADR-015), outside the hotspot bubble.</summary>
public sealed class BossAnchorTests
{
    [Test]
    public void PeriodAnchorTable_MatchesADR015_AndKrampusSharesPeriod4()
    {
        var anchors = BossAnchors.All.ToArray();
        using (Assert.EnterMultipleScope())
        {
            Assert.That(anchors, Has.Length.EqualTo(BossRoster.PeriodCount));
            Assert.That(anchors[0], Is.EqualTo(new BossAnchors.Anchor(5000f, 4350f)));
            Assert.That(anchors[1], Is.EqualTo(new BossAnchors.Anchor(5000f, 5650f)));
            Assert.That(anchors[2], Is.EqualTo(new BossAnchors.Anchor(5400f, 4600f)));
            Assert.That(anchors[3], Is.EqualTo(new BossAnchors.Anchor(4600f, 5400f)));
            Assert.That(anchors[4], Is.EqualTo(anchors[3]));
            Assert.That(BossAnchors.ForPeriod(BossRoster.SantaPeriod), Is.EqualTo(anchors[4]));
        }
    }

    [Test]
    public void Anchors_AreWalkableLayer0_OnScoringOpenPadsMap()
    {
        var (map, _) = TerrainMap.CreateOpenPads();
        foreach (var anchor in BossAnchors.All)
            Assert.That(map.Allows(anchor.X, anchor.Y, 0), Is.True);
    }

    [Test]
    public void Anchors_DoNotOverlapHotspotRing_AndPeriods01ClearBubble()
    {
        var (map, _) = TerrainMap.CreateOpenPads();
        for (var period = 0; period < BossAnchors.All.Length; period++)
        {
            var anchor = BossAnchors.All[period];
            var nearest = NearestHotspotCellDistance(map, anchor);
            Assert.That(nearest, Is.GreaterThan(ProtocolConstants.HotspotRadius),
                $"period {period} anchor {anchor} is inside/overlapping the hotspot ring");
            if (period <= 1)
            {
                Assert.That(nearest, Is.GreaterThanOrEqualTo(525d),
                    $"period {period} anchor {anchor} is inside the 525-unit hotspot bubble");
            }
        }
    }

    private static double NearestHotspotCellDistance(TerrainMap map, BossAnchors.Anchor anchor)
    {
        var nearest = double.MaxValue;
        for (var r = 0; r < TerrainMap.GridSize; r++)
        {
            for (var c = 0; c < TerrainMap.GridSize; c++)
            {
                if (!map.AllowsHotspotCell(c, r))
                    continue;
                var x0 = c * (float)TerrainMap.CellUnits;
                var y0 = r * (float)TerrainMap.CellUnits;
                var x1 = x0 + TerrainMap.CellUnits;
                var y1 = y0 + TerrainMap.CellUnits;
                var dx = Math.Max(Math.Max(x0 - anchor.X, 0f), anchor.X - x1);
                var dy = Math.Max(Math.Max(y0 - anchor.Y, 0f), anchor.Y - y1);
                var d = Math.Sqrt(dx * dx + dy * dy);
                if (d < nearest)
                    nearest = d;
            }
        }

        return nearest;
    }

    [Test]
    public void CastHit_UsesPeriodAnchor_NotHotspot()
    {
        var ctx = PhaseOneContext();
        var anchor = BossAnchors.ForPeriod(1);
        Assert.That(ctx.World.TrySetPosition(1, anchor.X - 80f, anchor.Y), Is.True);
        var hpBefore = ctx.World.Boss.Hp;
        var aim = CastGeometry.AimOf(80f, 0f);

        ctx.Cast(sessionId: 1, reliableSeq: 2, aim: aim);
        var batches = ctx.Step(PhaseOneNextTick);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.Boss.PeriodIndex, Is.EqualTo(1));
            Assert.That(ctx.World.Boss.Hp, Is.EqualTo(hpBefore - BossRoster.PlayerHitDamage));
        }

        var personal = batches.SelectMany(b => b.Datagrams)
            .SelectMany(d => FrameInspector.ExtractGameFrames(d.Span))
            .Single(f => f.Opcode == Opcodes.Personal);
        Assert.That(personal.Payload[0], Is.EqualTo(PersonalOutcome.Hit));
    }

    [Test]
    public void CastOutOfRangeAtHotspot_WhenHotspotIsNotTheAnchor()
    {
        var ctx = PhaseOneContext();
        var anchor = BossAnchors.ForPeriod(1);
        var hx = (float)ctx.World.Hotspot.X;
        var hy = (float)ctx.World.Hotspot.Y;
        Assert.That(CastGeometry.InRange(hx, hy, anchor.X, anchor.Y), Is.False);
        Assert.That(ctx.World.TrySetPosition(1, hx, hy), Is.True);
        var hpBefore = ctx.World.Boss.Hp;

        ctx.Cast(sessionId: 1, reliableSeq: 2, aim: 0);
        var batches = ctx.Step(PhaseOneNextTick);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.Boss.Hp, Is.EqualTo(hpBefore));
        }

        var personal = batches.SelectMany(b => b.Datagrams)
            .SelectMany(d => FrameInspector.ExtractGameFrames(d.Span))
            .Single(f => f.Opcode == Opcodes.Personal);
        Assert.That(personal.Payload[0], Is.EqualTo(PersonalOutcome.OutOfRange));
    }

    [Test]
    public void ObserverNearAnchor_GetsBossFrameAndEngaged_ObserverNearHotspotDoesNot()
    {
        var ctx = PhaseOneContext();
        var anchor = BossAnchors.ForPeriod(1);
        var hx = (float)ctx.World.Hotspot.X;
        var hy = (float)ctx.World.Hotspot.Y;
        Assert.That(CastGeometry.InRange(hx, hy, anchor.X, anchor.Y), Is.False);
        Assert.That(ctx.World.TrySetPosition(1, anchor.X + 10f, anchor.Y), Is.True);
        Assert.That(ctx.World.TrySetPosition(2, hx, hy), Is.True);

        var batches = ctx.Step(PhaseOneNextTick);
        var nearAnchor = Extract(batches[0]);
        var nearHotspot = Extract(batches[1]);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(nearAnchor.HasBoss, Is.True);
            Assert.That(nearAnchor.Engaged, Is.True);
            Assert.That(nearAnchor.CastId, Is.EqualTo(BossRoster.CastArakokra));
            Assert.That(nearHotspot.HasBoss, Is.False);
            Assert.That(nearHotspot.Engaged, Is.False);
        }
    }

    private const uint PhaseOneNextTick = 33;

    private static WorldTestContext PhaseOneContext()
    {
        var ctx = new WorldTestContext(seed: 1);
        ctx.Connect(1, portIndex: 0);
        ctx.Connect(2, portIndex: 1);
        ctx.Step(0);
        ctx.GameHello(1, "Ada", portIndex: 0);
        ctx.GameHello(2, "Bea", portIndex: 1);
        ctx.Step(1);

        // ADR-018: defeat Grubnas and wait out the hold to spawn Arakokra (period 1).
        ctx.World.Boss.ApplyHit(BossRoster.MaxHp);
        var tick = 2u;
        for (var i = 0; i <= BossRoster.DefeatHoldTicks; i++)
            ctx.Step(tick++);
        Assert.That(ctx.World.Boss.PeriodIndex, Is.EqualTo(1));
        Assert.That(tick, Is.EqualTo(PhaseOneNextTick));
        return ctx;
    }

    private static (bool HasBoss, bool Engaged, byte CastId) Extract(PortBatch batch)
    {
        Assert.That(batch.Datagrams, Is.Not.Empty);
        var frames = FrameInspector.ExtractGameFrames(batch.Datagrams[^1].Span);
        var bossAt = frames.FindIndex(f => f.Opcode == Opcodes.Boss);
        var endAt = frames.FindIndex(f => f.Opcode == Opcodes.TickEnd);
        Assert.That(endAt, Is.GreaterThanOrEqualTo(0));
        var tickEnd = frames[endAt].Payload;
        var engaged = (tickEnd[16] & PlayerFlags.Engaged) != 0;
        return (bossAt >= 0, engaged, bossAt >= 0 ? frames[bossAt].Payload[2] : (byte)0);
    }
}
