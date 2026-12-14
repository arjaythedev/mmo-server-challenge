using System.Buffers.Binary;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Game;
using FantasyPilotMike.Net;
using FantasyPilotMike.Transport;

namespace FantasyPilotMikeTests;

/// <summary>F-Cast: aimed player bolt, PERSONAL to attacker, USE balance untouched.</summary>
public sealed class CastTests
{
    [Test]
    public void AimedCastInRange_HitsBoss_EmitsPersonal_AndDropsHp()
    {
        var ctx = new WorldTestContext(seed: 1);
        ctx.Welcome(sessionId: 1);
        var hx = (float)ctx.World.Hotspot.X;
        var hy = (float)ctx.World.Hotspot.Y;
        Assert.That(ctx.World.TrySetPosition(1, hx - 80f, hy), Is.True);
        Assert.That(ctx.World.TryGetSession(1, out var before), Is.True);
        var balance = before.Balance;
        var hpBefore = ctx.World.Boss.Hp;

        var aim = CastGeometry.AimOf(80f, 0f); // toward +x = toward boss
        ctx.Cast(sessionId: 1, reliableSeq: 2, aim: aim);
        var batches = ctx.Step(2);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.Boss.Hp, Is.EqualTo(hpBefore - BossRoster.PlayerHitDamage));
            Assert.That(ctx.World.TryGetSession(1, out var after), Is.True);
            Assert.That(after.Balance, Is.EqualTo(balance));
        }

        var frames = batches.SelectMany(b => b.Datagrams)
            .SelectMany(d => FrameInspector.ExtractGameFrames(d.Span))
            .ToList();
        var personal = frames.Single(f => f.Opcode == Opcodes.Personal);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(personal.Payload, Has.Length.EqualTo(2));
            Assert.That(personal.Payload[0], Is.EqualTo(PersonalOutcome.Hit));
            Assert.That(personal.Payload[1], Is.EqualTo(ctx.World.Boss.HpBand));
            Assert.That(frames.Any(f => f.Opcode == Opcodes.Result), Is.False);
        }
    }

    [Test]
    public void CastOutOfRange_EmitsOutOfRange_NoHpChange()
    {
        var ctx = new WorldTestContext(seed: 1);
        ctx.Welcome(sessionId: 1);
        var hx = (float)ctx.World.Hotspot.X;
        var hy = (float)ctx.World.Hotspot.Y;
        Assert.That(ctx.World.TrySetPosition(1, hx + ProtocolConstants.KeepRadius, hy), Is.True);
        var hpBefore = ctx.World.Boss.Hp;

        ctx.Cast(sessionId: 1, reliableSeq: 2, aim: 0);
        var batches = ctx.Step(2);

        Assert.That(ctx.World.Boss.Hp, Is.EqualTo(hpBefore));
        var personal = batches.SelectMany(b => b.Datagrams)
            .SelectMany(d => FrameInspector.ExtractGameFrames(d.Span))
            .Single(f => f.Opcode == Opcodes.Personal);
        Assert.That(personal.Payload[0], Is.EqualTo(PersonalOutcome.OutOfRange));
    }

    [Test]
    public void CastBeforeCooldown_EmitsCooldown()
    {
        var ctx = new WorldTestContext(seed: 1);
        ctx.Welcome(sessionId: 1);
        var hx = (float)ctx.World.Hotspot.X;
        var hy = (float)ctx.World.Hotspot.Y;
        Assert.That(ctx.World.TrySetPosition(1, hx - 40f, hy), Is.True);
        var aim = CastGeometry.AimOf(40f, 0f);

        ctx.Cast(sessionId: 1, reliableSeq: 2, aim: aim);
        ctx.Step(2);
        var hpAfterHit = ctx.World.Boss.Hp;

        ctx.Cast(sessionId: 1, reliableSeq: 3, aim: aim);
        var batches = ctx.Step(3);

        Assert.That(ctx.World.Boss.Hp, Is.EqualTo(hpAfterHit));
        var personal = batches.SelectMany(b => b.Datagrams)
            .SelectMany(d => FrameInspector.ExtractGameFrames(d.Span))
            .Single(f => f.Opcode == Opcodes.Personal);
        Assert.That(personal.Payload[0], Is.EqualTo(PersonalOutcome.Cooldown));
    }

    [Test]
    public void MissAimedAway_EmitsMiss()
    {
        var ctx = new WorldTestContext(seed: 1);
        ctx.Welcome(sessionId: 1);
        var hx = (float)ctx.World.Hotspot.X;
        var hy = (float)ctx.World.Hotspot.Y;
        Assert.That(ctx.World.TrySetPosition(1, hx - 40f, hy), Is.True);
        var hpBefore = ctx.World.Boss.Hp;

        // Aim away from the boss (+y while boss is +x of the player).
        var aim = CastGeometry.AimOf(0f, 1f);
        ctx.Cast(sessionId: 1, reliableSeq: 2, aim: aim);
        var batches = ctx.Step(2);

        Assert.That(ctx.World.Boss.Hp, Is.EqualTo(hpBefore));
        var personal = batches.SelectMany(b => b.Datagrams)
            .SelectMany(d => FrameInspector.ExtractGameFrames(d.Span))
            .Single(f => f.Opcode == Opcodes.Personal);
        Assert.That(personal.Payload[0], Is.EqualTo(PersonalOutcome.Miss));
    }

    [Test]
    public void AppendPersonal_IsFiveBytes()
    {
        var buf = new List<byte>();
        Wire.AppendPersonal(buf, PersonalOutcome.Hit, hpBandAfter: 200);
        Assert.That(buf, Has.Count.EqualTo(Wire.PersonalFrameBytes));
        Assert.That(buf[2], Is.EqualTo(Opcodes.Personal));
        Assert.That(BinaryPrimitives.ReadUInt16LittleEndian(buf.ToArray()), Is.EqualTo(3));
    }
}
