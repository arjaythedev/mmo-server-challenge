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
}
