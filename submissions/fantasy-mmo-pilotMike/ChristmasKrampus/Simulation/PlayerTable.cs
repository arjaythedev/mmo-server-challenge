namespace ChristmasKrampus.Simulation;

/// <summary>Slot lifecycle (Plan.md §8). Stored per slot in <see cref="PlayerTable.State"/>.</summary>
public static class SlotState
{
    public const byte Free = 0;
    /// <summary>Cookie checked, session row allocated, no game HELLO yet. Not in the grid.</summary>
    public const byte Connected = 1;
    /// <summary>Game HELLO applied: spawned, named, in the grid and the snapshot.</summary>
    public const byte Welcomed = 2;
    /// <summary>BYE, timeout, malformed frame or backlog. Off the grid; LEAVE fans out; freed later.</summary>
    public const byte Closing = 3;
}

/// <summary>
/// Global hot state, SoA, preallocated to the slot cap (PLAN.md §3.1). Slot <c>s</c> belongs to worker
/// <c>s % N</c>, which is the only writer of that slot's columns (P1, and P2 for joins on worker 0).
/// Other workers read X/Y/Id/Name only after the barrier that publishes them.
/// </summary>
public sealed class PlayerTable
{
    /// <summary>Bytes per name entry: <c>u8 n</c> + up to 16 bytes (sanitized names are ≤ 16).</summary>
    public const int NameStride = 17;

    public PlayerTable(int cap)
    {
        Cap = cap;
        X = new float[cap];
        Y = new float[cap];
        Dx = new float[cap];
        Dy = new float[cap];
        Layer = new byte[cap];
        Flags = new byte[cap];
        Unlocked = new byte[cap];
        Id = new uint[cap];
        State = new byte[cap];
        LastMoveSeq = new uint[cap];
        Names = new byte[cap * NameStride];
    }

    public int Cap { get; }

    public readonly float[] X;
    public readonly float[] Y;
    public readonly float[] Dx;
    public readonly float[] Dy;
    public readonly byte[] Layer;
    public readonly byte[] Flags;
    /// <summary>Layer unlock mask (the map's <c>free</c> mask for every core-only player).</summary>
    public readonly byte[] Unlocked;
    /// <summary>Monotonic wire player id; 0 until welcomed.</summary>
    public readonly uint[] Id;
    public readonly byte[] State;
    public readonly uint[] LastMoveSeq;
    public readonly byte[] Names;

    /// <summary>The <c>str</c> bytes (<c>u8 n</c> + name) of slot <paramref name="slot"/>.</summary>
    public ReadOnlySpan<byte> NameStr(int slot) =>
        Names.AsSpan(slot * NameStride, 1 + Names[slot * NameStride]);
}
