namespace FantasyPilotMike.Simulation;

/// <summary>
/// One player's position, indexed by player id. Eight bytes, no padding: the same
/// layout as an interleaved (x, y) float pair, so one cache line serves both axes.
/// </summary>
internal struct Pos
{
    public float X;
    public float Y;
}
