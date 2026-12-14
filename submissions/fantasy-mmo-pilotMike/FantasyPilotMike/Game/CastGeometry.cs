using FantasyPilotMike.Contracts;

namespace FantasyPilotMike.Game;

/// <summary>
/// Range checks for the one boss. Shape tests for an aimed cast are the Dec 19 loop.
/// </summary>
internal static class CastGeometry
{
    /// <summary>
    /// Euclidean distance to the hotspot is within <see cref="ProtocolConstants.EnterRadius"/>.
    /// Kept-visible at 155 is outside.
    /// </summary>
    internal static bool InRange(float x, float y, double bossX, double bossY)
    {
        var dx = x - (float)bossX;
        var dy = y - (float)bossY;
        var r = ProtocolConstants.EnterRadius;
        return dx * dx + dy * dy <= r * r;
    }
}
