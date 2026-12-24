namespace ChristmasKrampus.Visibility;

/// <summary>
/// Visibility engine, called in phase P3 for one viewer (PACKETS.md, interface fixed in K1; K3 replaces the
/// implementation). <see cref="Build"/> appends the viewer's STATE records for this tick to <paramref name="dst"/>
/// as raw 13-byte records (<c>u32 id, f32 x, f32 y, u8 flags</c>), near tier (≤ 50) first, and returns the bytes
/// written (0 when nothing is in view; the caller splits the records into STATE frames per datagram).
/// Players newly in view (they need INFO before their first record, in this tick's reliable prefix) and
/// players that left view (LEAVE) are reported through <paramref name="vs"/>.
/// Reads the grid and record table published at barrier B; writes only the viewer's own state and
/// the caller's scratch.
/// </summary>
public interface IVisibility
{
    int Build(int viewerSlot, uint tick, Span<byte> dst, ref ViewerState vs);
}

/// <summary>
/// Per-viewer visibility state plus the per-call outputs. <see cref="Known"/> persists with the viewer's
/// session; the output arrays are the calling worker's scratch, reset by the caller before each call.
/// </summary>
public struct ViewerState
{
    /// <summary>Slots this viewer has been told about (INFO sent, no LEAVE since), one bit per slot.</summary>
    public ulong[] Known;

    /// <summary>Records at the front of <c>dst</c> that are within 50 units (kept whole if the snapshot must be trimmed).</summary>
    public int NearCount;

    /// <summary>Slots that entered view this call: INFO before STATE.</summary>
    public int[] InfoSlots;
    public int InfoCount;

    /// <summary>Wire ids that left view this call: LEAVE.</summary>
    public uint[] LeaveIds;
    public int LeaveCount;
}
