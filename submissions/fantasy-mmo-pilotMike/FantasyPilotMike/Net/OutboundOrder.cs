namespace FantasyPilotMike.Net;

/// <summary>
/// Frame order inside one tick's snapshot. Egress sends this snapshot and nothing between ticks.
/// A resend rides a later snapshot, five ticks after it was first sent.
/// It never opens a new <c>nseg</c> group for the tick still being built.
/// </summary>
public enum OutboundOrder
{
    Reliable = 0,
    State = 1,
    TickEnd = 2,
}
