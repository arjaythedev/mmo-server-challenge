using FantasyPilotMike.Contracts;

namespace FantasyPilotMike.Simulation;

/// <summary>
/// One port's finished snapshot for this tick. Empty until M0 packs real datagrams.
/// </summary>
public readonly record struct PortBatch(int PortIndex);

/// <summary>
/// Sole mutator of world state. The dedicated tick thread calls <see cref="Step"/>
/// and then hands the returned batches to the egress actors.
/// Actors never call into this type, and this type never sends a socket datagram.
/// Phase order is the contract in Plan.md section 7. Bodies are empty until their milestone.
/// </summary>
public sealed class World
{
    // Placeholder. M0 flips two batch sets so the next Step cannot overwrite a buffer egress still holds.
    private readonly PortBatch[] _batches = CreateBatches();

    public PortBatch[] Step(uint tick)
    {
        DrainIngress();
        CloseExpiredSessions(tick);
        ApplyInputsThenMove(tick);
        RebuildGrid();
        AdvanceHotspot(tick);
        return SnapshotAndPack(tick);
    }

    private static PortBatch[] CreateBatches()
    {
        var batches = new PortBatch[ProtocolConstants.PortCount];
        for (int i = 0; i < batches.Length; i++)
            batches[i] = new PortBatch(i);
        return batches;
    }

    private void DrainIngress()
    {
    }

    private void CloseExpiredSessions(uint tick)
    {
        _ = tick;
    }

    private void ApplyInputsThenMove(uint tick)
    {
        _ = tick;
    }

    private void RebuildGrid()
    {
    }

    private void AdvanceHotspot(uint tick)
    {
        _ = tick;
    }

    private PortBatch[] SnapshotAndPack(uint tick)
    {
        _ = tick;
        return _batches;
    }
}
