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

    /// <summary>Sum of per-session CPU time in <c>BuildNearInterest</c>. Not wall time.</summary>
    public long NearTicks { get; internal set; }

    /// <summary>Sum of per-session CPU time in the near 3×3 cell scan. Not wall time. Subset of <see cref="NearTicks"/>.</summary>
    public long NearCellTicks { get; internal set; }

    /// <summary>Sum of per-session CPU time in the held-id stamp and leave passes. Not wall time. Subset of <see cref="NearTicks"/>.</summary>
    public long NearHeldTicks { get; internal set; }

    /// <summary>Sum of per-session CPU time in <c>BuildInterest</c>. Not wall time.</summary>
    public long FarTicks { get; internal set; }

    /// <summary>Largest STATE record count on one observer this tick.</summary>
    public int StateMax { get; internal set; }

    /// <summary>Largest packed datagram count on one observer this tick.</summary>
    public int DgramMax { get; internal set; }

    public int VisHotCount { get; internal set; }
    public int VisColdCount { get; internal set; }
    public int VisHotMax { get; internal set; }
    public int VisColdMax { get; internal set; }
    public uint VisHotMaxTick { get; internal set; }
    public uint VisColdMaxTick { get; internal set; }
    public bool VisHotMaxStripe { get; internal set; }
    public bool VisColdMaxStripe { get; internal set; }
    public int VisNearMax { get; internal set; }
    public int VisFarMax { get; internal set; }
    public int VisHotNearMax { get; internal set; }
    public int VisHotFarMax { get; internal set; }
    public int BytesHotCount { get; internal set; }
    public int BytesColdCount { get; internal set; }
    public int BytesHotMax { get; internal set; }
    public int BytesColdMax { get; internal set; }
    public uint BytesHotMaxTick { get; internal set; }
    public uint BytesColdMaxTick { get; internal set; }
    public bool BytesHotMaxStripe { get; internal set; }
    public bool BytesColdMaxStripe { get; internal set; }
    internal readonly int[] VisHot = new int[ObserverHist.VisUppers.Length];
    internal readonly int[] VisCold = new int[ObserverHist.VisUppers.Length];
    internal readonly int[] VisNear = new int[ObserverHist.VisUppers.Length];
    internal readonly int[] VisFar = new int[ObserverHist.VisUppers.Length];
    internal readonly int[] VisHotNear = new int[ObserverHist.VisUppers.Length];
    internal readonly int[] VisHotFar = new int[ObserverHist.VisUppers.Length];
    internal readonly int[] BytesHot = new int[ObserverHist.ByteUppers.Length];
    internal readonly int[] BytesCold = new int[ObserverHist.ByteUppers.Length];

    internal void AbsorbProbe(PortScratch scratch)
    {
        NearTicks += scratch.NearTicks;
        NearCellTicks += scratch.NearCellTicks;
        NearHeldTicks += scratch.NearHeldTicks;
        FarTicks += scratch.FarTicks;
        if (scratch.StateMax > StateMax)
            StateMax = scratch.StateMax;
        if (scratch.DgramMax > DgramMax)
            DgramMax = scratch.DgramMax;
        VisHotCount += scratch.VisHotCount;
        VisColdCount += scratch.VisColdCount;
        BytesHotCount += scratch.BytesHotCount;
        BytesColdCount += scratch.BytesColdCount;
        if (scratch.VisHotMax > VisHotMax)
        {
            VisHotMax = scratch.VisHotMax;
            VisHotMaxTick = scratch.VisHotMaxTick;
            VisHotMaxStripe = scratch.VisHotMaxStripe;
        }

        if (scratch.VisColdMax > VisColdMax)
        {
            VisColdMax = scratch.VisColdMax;
            VisColdMaxTick = scratch.VisColdMaxTick;
            VisColdMaxStripe = scratch.VisColdMaxStripe;
        }

        if (scratch.VisNearMax > VisNearMax)
            VisNearMax = scratch.VisNearMax;
        if (scratch.VisFarMax > VisFarMax)
            VisFarMax = scratch.VisFarMax;
        if (scratch.VisHotNearMax > VisHotNearMax)
            VisHotNearMax = scratch.VisHotNearMax;
        if (scratch.VisHotFarMax > VisHotFarMax)
            VisHotFarMax = scratch.VisHotFarMax;
        if (scratch.BytesHotMax > BytesHotMax)
        {
            BytesHotMax = scratch.BytesHotMax;
            BytesHotMaxTick = scratch.BytesHotMaxTick;
            BytesHotMaxStripe = scratch.BytesHotMaxStripe;
        }

        if (scratch.BytesColdMax > BytesColdMax)
        {
            BytesColdMax = scratch.BytesColdMax;
            BytesColdMaxTick = scratch.BytesColdMaxTick;
            BytesColdMaxStripe = scratch.BytesColdMaxStripe;
        }

        ObserverHist.Add(VisHot, scratch.VisHot);
        ObserverHist.Add(VisCold, scratch.VisCold);
        ObserverHist.Add(VisNear, scratch.VisNear);
        ObserverHist.Add(VisFar, scratch.VisFar);
        ObserverHist.Add(VisHotNear, scratch.VisHotNear);
        ObserverHist.Add(VisHotFar, scratch.VisHotFar);
        ObserverHist.Add(BytesHot, scratch.BytesHot);
        ObserverHist.Add(BytesCold, scratch.BytesCold);
    }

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
        NearTicks = 0;
        NearCellTicks = 0;
        NearHeldTicks = 0;
        FarTicks = 0;
        StateMax = 0;
        DgramMax = 0;
        VisHotCount = 0;
        VisColdCount = 0;
        VisHotMax = 0;
        VisColdMax = 0;
        VisHotMaxTick = 0;
        VisColdMaxTick = 0;
        VisHotMaxStripe = false;
        VisColdMaxStripe = false;
        VisNearMax = 0;
        VisFarMax = 0;
        VisHotNearMax = 0;
        VisHotFarMax = 0;
        BytesHotCount = 0;
        BytesColdCount = 0;
        BytesHotMax = 0;
        BytesColdMax = 0;
        BytesHotMaxTick = 0;
        BytesColdMaxTick = 0;
        BytesHotMaxStripe = false;
        BytesColdMaxStripe = false;
        Array.Clear(VisHot);
        Array.Clear(VisCold);
        Array.Clear(VisNear);
        Array.Clear(VisFar);
        Array.Clear(VisHotNear);
        Array.Clear(VisHotFar);
        Array.Clear(BytesHot);
        Array.Clear(BytesCold);
    }
}
