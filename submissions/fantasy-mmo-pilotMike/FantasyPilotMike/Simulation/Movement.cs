using FantasyPilotMike.Contracts;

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
}
