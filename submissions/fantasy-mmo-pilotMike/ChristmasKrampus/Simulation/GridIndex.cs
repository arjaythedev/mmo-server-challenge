using ChristmasKrampus.Contracts;
using ChristmasKrampus.Net;

namespace ChristmasKrampus.Simulation;

/// <summary>
/// P2 (PLAN.md §3.2, ADR-003): counting sort of all welcomed players into 50-unit cells (200 × 200).
/// Grid position <c>k</c> in cell order holds the slot, its X/Y and its 13-byte STATE record
/// (<c>u32 id, f32 x, f32 y, u8 flags</c>), written once per tick. Cell <c>c</c> covers positions
/// <c>[CellStart[c], CellStart[c + 1])</c>; a row of adjacent cells is one contiguous run, so a viewer's
/// records copy in runs. Written only by worker 0 in P2, read by everyone after barrier B.
/// </summary>
public sealed class GridIndex
{
    public const float CellSize = 50f;
    public const int Size = 200;
    public const int CellCount = Size * Size;

    public GridIndex(int cap)
    {
        Order = new int[cap];
        X = new float[cap];
        Y = new float[cap];
        Records = new byte[cap * ProtocolConstants.StateRecordBytes];
        PosOfSlot = new int[cap];
        _cellOfSlot = new int[cap];
    }

    private readonly int[] _cellOfSlot;
    private readonly int[] _cursor = new int[CellCount];

    /// <summary>First grid position of each cell; <c>CellStart[CellCount]</c> is the live count.</summary>
    public readonly int[] CellStart = new int[CellCount + 1];

    public readonly int[] Order;
    public readonly float[] X;
    public readonly float[] Y;
    public readonly byte[] Records;

    /// <summary>Grid position of a welcomed slot this tick (undefined for others).</summary>
    public readonly int[] PosOfSlot;

    /// <summary>Welcomed players in this tick's grid.</summary>
    public int Live { get; private set; }

    public static int CellOf(float coordinate) => Math.Clamp((int)(coordinate / CellSize), 0, Size - 1);

    /// <summary>Rebuild from every welcomed slot below <paramref name="highWater"/>.</summary>
    public void Build(PlayerTable p, int highWater)
    {
        var counts = _cursor;
        Array.Clear(counts);
        var state = p.State;
        var xs = p.X;
        var ys = p.Y;
        for (var s = 0; s < highWater; s++)
        {
            if (state[s] != SlotState.Welcomed)
                continue;
            var cell = CellOf(ys[s]) * Size + CellOf(xs[s]);
            _cellOfSlot[s] = cell;
            counts[cell]++;
        }

        var acc = 0;
        for (var c = 0; c < CellCount; c++)
        {
            CellStart[c] = acc;
            acc += counts[c];
            counts[c] = CellStart[c];
        }

        CellStart[CellCount] = acc;
        Live = acc;

        const int width = ProtocolConstants.StateRecordBytes;
        for (var s = 0; s < highWater; s++)
        {
            if (state[s] != SlotState.Welcomed)
                continue;
            var at = counts[_cellOfSlot[s]]++;
            Order[at] = s;
            X[at] = xs[s];
            Y[at] = ys[s];
            PosOfSlot[s] = at;
            Wire.WriteStateRecord(Records.AsSpan(at * width, width), p.Id[s], xs[s], ys[s], 0);
        }
    }
}
