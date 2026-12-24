namespace ChristmasKrampus.Game;

/// <summary>
/// Boss resolve shapes, matching the canvas telegraphs in <c>docs/client.md</c>.
/// A player standing in the live shape on the resolve tick is stunned.
/// </summary>
internal static class BossOffense
{
    /// <summary>±30° wedge half-angle in aim units.</summary>
    internal const ushort GrubnasHalfAngle = 5461;

    /// <summary>Krampus borrows one locked telegraph per cast: rows 0–4, then his annulus.</summary>
    internal const byte KrampusPatternCount = 6;

    internal static byte KrampusPattern(uint telegraphTick) => (byte)(telegraphTick % KrampusPatternCount);

    internal static bool Hits(byte castId, float originX, float originY, short aim, float x, float y, byte pattern = 255)
    {
        var shapeId = castId;
        if (castId == BossRoster.CastKrampus && pattern < KrampusPatternCount)
            shapeId = pattern;

        switch (shapeId)
        {
            case BossRoster.CastGoblinKing:
                return CastGeometry.Hits(
                    new CastShape(CastShapeKind.Wedge, 0f, 150f, GrubnasHalfAngle),
                    originX, originY, x, y, aim);
            case BossRoster.CastArakokra:
                return CastGeometry.Hits(
                    new CastShape(CastShapeKind.Lane, 20f, 150f),
                    originX, originY, x, y, aim);
            case BossRoster.CastMedusa:
                return HitsMedusa(originX, originY, x, y);
            case BossRoster.CastTannenbaum:
                return HitsTannenbaum(originX, originY, aim, x, y);
            case BossRoster.CastSanta:
                return CastGeometry.Hits(
                    new CastShape(CastShapeKind.Lane, 27.5f, 150f),
                    originX, originY, x, y, aim);
            case BossRoster.CastKrampus:
                return CastGeometry.Hits(
                    new CastShape(CastShapeKind.Annulus, 100f, 125f),
                    originX, originY, x, y, aim);
            default:
                return false;
        }
    }

    /// <summary>Disk of radius 150 with three gap sectors, matching the Nerissa telegraph.</summary>
    private static bool HitsMedusa(float originX, float originY, float x, float y)
    {
        var dx = x - originX;
        var dy = y - originY;
        var distSq = dx * dx + dy * dy;
        if (distSq > 150f * 150f)
            return false;
        if (distSq <= 1e-6f)
            return true;

        var ang = MathF.Atan2(dy, dx);
        if (ang < 0f)
            ang += MathF.PI * 2f;
        const int gaps = 3;
        var sector = (MathF.PI * 2f) / gaps;
        var gap = sector / 4f;
        var local = ang % sector;
        return local >= gap && local <= sector - gap;
    }

    /// <summary>Circle radius 45 centered 105 units along aim.</summary>
    private static bool HitsTannenbaum(float originX, float originY, short aim, float x, float y)
    {
        var (ax, ay) = CastGeometry.AimUnit(aim);
        var cx = originX + ax * 105f;
        var cy = originY + ay * 105f;
        var dx = x - cx;
        var dy = y - cy;
        return dx * dx + dy * dy <= 45f * 45f;
    }
}
