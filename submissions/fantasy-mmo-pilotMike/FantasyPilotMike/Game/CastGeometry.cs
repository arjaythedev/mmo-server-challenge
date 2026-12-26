using FantasyPilotMike.Contracts;

namespace FantasyPilotMike.Game;

/// <summary>
/// Aim units: 0 is +x, positive is counterclockwise, a full circle is 65536 (ADR-013).
/// </summary>
internal enum CastShapeKind : byte
{
    /// <summary>Cone from the origin along aim, out to <see cref="CastShape.Outer"/>.</summary>
    Wedge = 0,

    /// <summary>Capsule along aim: length <see cref="CastShape.Outer"/>, half-width <see cref="CastShape.Inner"/>.</summary>
    Lane = 1,

    /// <summary>Annular sector: distance in [<see cref="CastShape.Inner"/>, <see cref="CastShape.Outer"/>] and within half-angle of aim.</summary>
    Band = 2,

    /// <summary>Disk of radius <see cref="CastShape.Outer"/>. Aim is ignored.</summary>
    Circle = 3,

    /// <summary>Ring between <see cref="CastShape.Inner"/> and <see cref="CastShape.Outer"/>. Aim is ignored.</summary>
    Annulus = 4,
}

/// <summary>One AoE / directed cast shape. Pure geometry; no timer.</summary>
internal readonly struct CastShape
{
    internal CastShape(CastShapeKind kind, float inner, float outer, ushort halfAngle = 0)
    {
        Kind = kind;
        Inner = inner;
        Outer = outer;
        HalfAngle = halfAngle;
    }

    internal CastShapeKind Kind { get; }
    internal float Inner { get; }
    internal float Outer { get; }
    /// <summary>Half-angle in aim units (65536 = full circle). Used by wedge and band.</summary>
    internal ushort HalfAngle { get; }
}

/// <summary>
/// Range checks and shape tests for the one boss. Player bolts and boss telegraphs
/// share <see cref="Hits"/>. Boss-offense fan-out to every observer in 150 waits on
/// the histogram budget (ADR-012); the thin loop still advances the telegraph on the frame.
/// </summary>
internal static class CastGeometry
{
    /// <summary>Player bolt: 22.5° half-angle wedge out to engagement range.</summary>
    internal static readonly CastShape PlayerBolt = new(
        CastShapeKind.Wedge,
        inner: 0f,
        outer: ProtocolConstants.EnterRadius,
        halfAngle: 4096);

    /// <summary>
    /// Euclidean distance to the boss anchor (ADR-015) is within
    /// <see cref="ProtocolConstants.EnterRadius"/>. Kept-visible at 155 is outside.
    /// </summary>
    internal static bool InRange(float x, float y, double bossX, double bossY)
    {
        var dx = x - (float)bossX;
        var dy = y - (float)bossY;
        var r = ProtocolConstants.EnterRadius;
        return dx * dx + dy * dy <= r * r;
    }

    /// <summary>
    /// Whether <paramref name="tx"/>,<paramref name="ty"/> lies in <paramref name="shape"/>
    /// cast from the origin along <paramref name="aim"/>.
    /// </summary>
    internal static bool Hits(in CastShape shape, float ox, float oy, float tx, float ty, short aim)
    {
        var dx = tx - ox;
        var dy = ty - oy;
        var distSq = dx * dx + dy * dy;
        var outer = shape.Outer;
        var outerSq = outer * outer;

        switch (shape.Kind)
        {
            case CastShapeKind.Circle:
                return distSq <= outerSq;

            case CastShapeKind.Annulus:
            {
                var inner = shape.Inner;
                if (distSq > outerSq)
                    return false;
                return distSq >= inner * inner;
            }

            case CastShapeKind.Wedge:
            {
                if (distSq > outerSq)
                    return false;
                if (distSq <= ProtocolConstants.DirectionEpsilon * ProtocolConstants.DirectionEpsilon)
                    return true;
                return AimDelta(AimOf(dx, dy), aim) <= shape.HalfAngle;
            }

            case CastShapeKind.Band:
            {
                var inner = shape.Inner;
                if (distSq > outerSq || distSq < inner * inner)
                    return false;
                if (distSq <= ProtocolConstants.DirectionEpsilon * ProtocolConstants.DirectionEpsilon)
                    return inner <= 0f;
                return AimDelta(AimOf(dx, dy), aim) <= shape.HalfAngle;
            }

            case CastShapeKind.Lane:
            {
                var len = shape.Outer;
                var halfW = shape.Inner;
                if (len <= 0f)
                    return false;
                var (ax, ay) = AimUnit(aim);
                var along = dx * ax + dy * ay;
                if (along < 0f || along > len)
                    return false;
                var px = dx - ax * along;
                var py = dy - ay * along;
                return px * px + py * py <= halfW * halfW;
            }

            default:
                return false;
        }
    }

    /// <summary>Angle of the vector in aim units (i16 range, same wrap as the wire).</summary>
    internal static short AimOf(float dx, float dy)
    {
        var rad = MathF.Atan2(dy, dx);
        var units = rad * (65536f / (MathF.PI * 2f));
        var wrapped = units % 65536f;
        if (wrapped < 0f)
            wrapped += 65536f;
        if (wrapped >= 32768f)
            wrapped -= 65536f;
        return (short)MathF.Round(wrapped);
    }

    internal static ushort AimDelta(short a, short b)
    {
        var d = (ushort)((ushort)a - (ushort)b);
        if (d > 32768)
            d = (ushort)(65536 - d);
        return d;
    }

    internal static (float x, float y) AimUnit(short aim)
    {
        var rad = (ushort)aim * (MathF.PI * 2f / 65536f);
        return (MathF.Cos(rad), MathF.Sin(rad));
    }
}
