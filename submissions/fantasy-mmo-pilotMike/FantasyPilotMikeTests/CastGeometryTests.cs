using FantasyPilotMike.Contracts;
using FantasyPilotMike.Game;

namespace FantasyPilotMikeTests;

public sealed class CastGeometryTests
{
    [TestCase(0f, true, TestName = "OnTheBoss_IsInRange")]
    [TestCase(150f, true, TestName = "EnterRadius150_IsInRange")]
    [TestCase(150.01f, false, TestName = "JustPast150_IsOutOfRange")]
    [TestCase(155f, false, TestName = "KeepRadius155_IsOutOfRange")]
    public void DistanceFromBoss_UsesEnterRadius(float dx, bool inside)
    {
        Assert.That(CastGeometry.InRange(dx, 0f, bossX: 0, bossY: 0), Is.EqualTo(inside));
    }

    [Test]
    public void PlayerBolt_HitsWhenAimPointsAtBoss()
    {
        var aim = CastGeometry.AimOf(100f, 0f);
        Assert.That(
            CastGeometry.Hits(CastGeometry.PlayerBolt, ox: 0f, oy: 0f, tx: 100f, ty: 0f, aim),
            Is.True);
    }

    [Test]
    public void PlayerBolt_MissesWhenAimIsPerpendicular()
    {
        var aim = CastGeometry.AimOf(0f, 1f); // +y
        Assert.That(
            CastGeometry.Hits(CastGeometry.PlayerBolt, ox: 0f, oy: 0f, tx: 100f, ty: 0f, aim),
            Is.False);
    }

    [Test]
    public void Circle_IgnoresAim()
    {
        var shape = new CastShape(CastShapeKind.Circle, inner: 0f, outer: 50f);
        Assert.That(CastGeometry.Hits(shape, 0f, 0f, 30f, 0f, aim: 0), Is.True);
        Assert.That(CastGeometry.Hits(shape, 0f, 0f, 60f, 0f, aim: 0), Is.False);
    }

    [Test]
    public void Annulus_RequiresInnerAndOuter()
    {
        var shape = new CastShape(CastShapeKind.Annulus, inner: 40f, outer: 80f);
        Assert.That(CastGeometry.Hits(shape, 0f, 0f, 20f, 0f, aim: 0), Is.False);
        Assert.That(CastGeometry.Hits(shape, 0f, 0f, 50f, 0f, aim: 0), Is.True);
        Assert.That(CastGeometry.Hits(shape, 0f, 0f, 90f, 0f, aim: 0), Is.False);
    }

    [Test]
    public void Band_IsAnnularSector()
    {
        var shape = new CastShape(CastShapeKind.Band, inner: 40f, outer: 80f, halfAngle: 4096);
        Assert.That(CastGeometry.Hits(shape, 0f, 0f, 50f, 0f, aim: 0), Is.True);
        Assert.That(CastGeometry.Hits(shape, 0f, 0f, 0f, 50f, aim: 0), Is.False);
        Assert.That(CastGeometry.Hits(shape, 0f, 0f, 20f, 0f, aim: 0), Is.False);
    }

    [Test]
    public void Lane_HitsAlongAimWithinHalfWidth()
    {
        var shape = new CastShape(CastShapeKind.Lane, inner: 5f, outer: 100f);
        Assert.That(CastGeometry.Hits(shape, 0f, 0f, 50f, 0f, aim: 0), Is.True);
        Assert.That(CastGeometry.Hits(shape, 0f, 0f, 50f, 10f, aim: 0), Is.False);
        Assert.That(CastGeometry.Hits(shape, 0f, 0f, 120f, 0f, aim: 0), Is.False);
    }

    [Test]
    public void AimOf_PlusXIsZero_AndPlusYIsQuarterTurn()
    {
        Assert.That(CastGeometry.AimOf(1f, 0f), Is.EqualTo((short)0));
        Assert.That(CastGeometry.AimOf(0f, 1f), Is.EqualTo((short)16384));
        Assert.That(CastGeometry.AimDelta(0, 16384), Is.EqualTo((ushort)16384));
        Assert.That(CastGeometry.AimDelta(0, -100), Is.EqualTo((ushort)100));
    }

    [Test]
    public void PlayerBolt_RespectsEnterRadiusOuter()
    {
        var aim = CastGeometry.AimOf(200f, 0f);
        Assert.That(
            CastGeometry.Hits(CastGeometry.PlayerBolt, 0f, 0f, ProtocolConstants.EnterRadius + 1f, 0f, aim),
            Is.False);
    }
}
