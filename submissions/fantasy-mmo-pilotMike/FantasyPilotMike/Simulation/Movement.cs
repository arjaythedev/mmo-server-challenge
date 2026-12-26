using FantasyPilotMike.Contracts;
using FantasyPilotMike.Terrain;

namespace FantasyPilotMike.Simulation;

/// <summary>Exact core movement helpers. Matches <c>unit_dir</c> / <c>step_pos</c> in f32.</summary>
public static class Movement
{
    public static (float Dx, float Dy) UnitDir(float dx, float dy)
    {
        var len = MathF.Sqrt(dx * dx + dy * dy);
        if (len > ProtocolConstants.DirectionEpsilon && float.IsFinite(len))
            return (dx / len, dy / len);
        return (0f, 0f);
    }

    public static (float X, float Y) StepPos(float x, float y, float dx, float dy)
    {
        var size = (float)ProtocolConstants.WorldSize;
        var step = ProtocolConstants.StepUnits;
        return (
            Math.Clamp(x + dx * step, 0f, size),
            Math.Clamp(y + dy * step, 0f, size));
    }

    /// <summary>
    /// Core <c>step_terrain</c>. Take the clamped step when that cell allows
    /// <paramref name="layer"/>; otherwise slide on x, otherwise on y, otherwise stay.
    /// </summary>
    public static (float X, float Y) StepTerrain(
        float x,
        float y,
        float dx,
        float dy,
        byte layer,
        TerrainMap terrain)
    {
        var size = (float)ProtocolConstants.WorldSize;
        var step = ProtocolConstants.StepUnits;
        var tx = Math.Clamp(x + dx * step, 0f, size);
        var ty = Math.Clamp(y + dy * step, 0f, size);
        if (terrain.Allows(tx, ty, layer))
            return (tx, ty);

        if (dx != 0f)
        {
            var sx = Math.Clamp(x + dx * step, 0f, size);
            if (terrain.Allows(sx, y, layer))
                return (sx, y);
        }

        if (dy != 0f)
        {
            var sy = Math.Clamp(y + dy * step, 0f, size);
            if (terrain.Allows(x, sy, layer))
                return (x, sy);
        }

        return (x, y);
    }
}
