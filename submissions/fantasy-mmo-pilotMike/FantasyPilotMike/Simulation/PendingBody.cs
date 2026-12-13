using FantasyPilotMike.Transport;

namespace FantasyPilotMike.Simulation;

/// <summary>Frames of one ahead-of-cursor reliable body, in wire order. Closed after its commit.</summary>
internal sealed class PendingBody
{
    public List<ReliableInput> Frames { get; } = new(2);
    public bool Closed;
}
