using FantasyPilotMike.Hosting;

namespace FantasyPilotMike.Simulation;

/// <summary>Last-<see cref="World.Step"/> observations for tests, benches, and telemetry.</summary>
public sealed class StepStats
{
    internal GameMetrics.TickCounts TickCounts;

    /// <summary>Sum of visible-set sizes across welcomed observers after the last step.</summary>
    public int VisiblePairs { get; internal set; }

    /// <summary>Sum of STATE records written this tick (after far-tier stripe skips).</summary>
    public int StateRecords { get; internal set; }

    /// <summary>Packed datagrams this tick whose body is a due reliable chunk. TICK_END may ride the last one.</summary>
    public int ReliableDatagrams { get; internal set; }

    /// <summary>Packed datagrams this tick that carry STATE. TICK_END rides the last one.</summary>
    public int StateDatagrams { get; internal set; }

    /// <summary>Packed datagrams this tick that are TICK_END with no reliable body and no STATE.</summary>
    public int TickEndDatagrams { get; internal set; }

    /// <summary>Bytes in <see cref="ReliableDatagrams"/>.</summary>
    public int ReliableBytes { get; internal set; }

    /// <summary>Bytes in <see cref="StateDatagrams"/>.</summary>
    public int StateBytes { get; internal set; }

    /// <summary>Bytes in <see cref="TickEndDatagrams"/>.</summary>
    public int TickEndBytes { get; internal set; }

    /// <summary>Stopwatch ticks inside the last step, split by phase.</summary>
    public long DrainTicks { get; internal set; }
    public long GridTicks { get; internal set; }
    public long InterestTicks { get; internal set; }
    public long PackTicks { get; internal set; }

    /// <summary>Largest <c>nseg</c> among welcomed sessions this tick.</summary>
    public int MaxNseg { get; internal set; }

    /// <summary>Largest reliable-group chunk count among welcomed sessions this tick.</summary>
    public int MaxReliableChunks { get; internal set; }

    /// <summary>Ports that dropped STATE records to stay within 255 datagrams. One per port, not per session.</summary>
    public int SnapshotOmit { get; internal set; }

    internal void Reset()
    {
        TickCounts = default;
        VisiblePairs = 0;
        StateRecords = 0;
        ReliableDatagrams = 0;
        StateDatagrams = 0;
        TickEndDatagrams = 0;
        ReliableBytes = 0;
        StateBytes = 0;
        TickEndBytes = 0;
        DrainTicks = 0;
        GridTicks = 0;
        InterestTicks = 0;
        PackTicks = 0;
        MaxNseg = 0;
        MaxReliableChunks = 0;
        SnapshotOmit = 0;
    }
}
