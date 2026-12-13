namespace FantasyPilotMike.Simulation;

/// <summary>One reliable chunk queued for (re)send until acked or the session closes.</summary>
internal readonly record struct OutboundReliable(
    uint Seq,
    byte[] Body,
    int Length,
    uint FirstSentTick,
    bool Pooled,
    uint CreatedTick = 0,
    uint InitialSendTick = 0,
    int LayerRejectFrames = 0,
    int ChunksAhead = 0,
    bool SlowNoted = false,
    bool Due = false,
    long IncludedInGeneration = 0);
