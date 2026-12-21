using FantasyPilotMike.Contracts;
using FantasyPilotMike.Net;
using FantasyPilotMike.World;

namespace FantasyPilotMike.Simulation;

/// <summary>
/// Plan §7.1 spatial grid bookkeeping. Column buffers live on <see cref="HotSoA"/>.
/// Grid-ordered STATE records live here, one 13-byte record per grid position.
/// </summary>
internal sealed class SpatialIndex
{
    private readonly int[] _cellCounts = new int[SpatialGrid.CellCount];
    private readonly int[] _cellStart = new int[SpatialGrid.CellCount];
    private readonly int[] _cursor = new int[SpatialGrid.CellCount];
    private int[] _gridPos = new int[64];
    private byte[] _records = Array.Empty<byte>();

    internal int[] CellCounts => _cellCounts;
    internal int[] CellStart => _cellStart;
    internal int[] Cursor => _cursor;
    /// <summary>Slot to this tick's grid position. Only valid for welcomed sessions.</summary>
    internal int[] GridPos => _gridPos;
    /// <summary>Encoded STATE records in grid order: <c>GridPos * StateRecordBytes</c>.</summary>
    internal byte[] Records => _records;
    /// <summary>Welcomed sessions in this tick's grid.</summary>
    internal int Live { get; private set; }

    /// <summary>Plan §7.1. Internal for benchmarks.</summary>
    internal void RebuildGrid(World world)
    {
        if (world.PosById.Length < world.Sessions.SlotOf.Length)
            Array.Resize(ref world.PosById, world.Sessions.SlotOf.Length);
        var posById = world.PosById;
        if (world.GridPosById.Length < world.Sessions.SlotOf.Length)
        {
            var oldLen = world.GridPosById.Length;
            var cap = oldLen;
            while (cap < world.Sessions.SlotOf.Length)
                cap *= 2;
            Array.Resize(ref world.GridPosById, cap);
            Array.Fill(world.GridPosById, World.NoGridPos, oldLen, cap - oldLen);
        }

        var gridPosById = world.GridPosById;
        Array.Clear(CellCounts);
        var live = 0;
        for (var i = 0; i < world.Sessions.Count; i++)
        {
            var row = world.Sessions[i];
            if (row.Phase != SessionPhase.Welcomed)
            {
                if (row.PlayerId != 0 && row.PlayerId < gridPosById.Length)
                    gridPosById[row.PlayerId] = World.NoGridPos;
                continue;
            }
            world.Soa.CellOf[i] = SpatialGrid.CellOf(world.Soa.Y[i]) * SpatialGrid.GridSize
                         + SpatialGrid.CellOf(world.Soa.X[i]);
            CellCounts[world.Soa.CellOf[i]]++;
            live++;
        }

        var acc = 0;
        for (var c = 0; c < SpatialGrid.CellCount; c++)
        {
            CellStart[c] = acc;
            acc += CellCounts[c];
            Cursor[c] = 0;
        }

        Live = live;
        world.Soa.EnsureGridCapacity(live);
        if (_gridPos.Length < world.Sessions.Count)
        {
            var cap = _gridPos.Length;
            while (cap < world.Sessions.Count)
                cap *= 2;
            Array.Resize(ref _gridPos, cap);
        }

        const int width = ProtocolConstants.StateRecordBytes;
        var recordBytes = live * width;
        if (_records.Length < recordBytes)
        {
            var cap = _records.Length == 0 ? 16 * width : _records.Length;
            while (cap < recordBytes)
                cap *= 2;
            Array.Resize(ref _records, cap);
        }

        for (var i = 0; i < world.Sessions.Count; i++)
        {
            if (world.Sessions[i].Phase != SessionPhase.Welcomed)
                continue;
            var cell = world.Soa.CellOf[i];
            var at = CellStart[cell] + Cursor[cell]++;
            var id = world.Soa.PlayerId[i];
            var x = world.Soa.X[i];
            var y = world.Soa.Y[i];
            world.Soa.Items[at] = i;
            world.Soa.GridX[at] = x;
            world.Soa.GridY[at] = y;
            world.Soa.GridId[at] = id;
            world.Soa.GridNarrow[at] = (ushort)id;
            world.Soa.GridNarrow[at] = (ushort)id;
            ref var pos = ref posById[id];
            pos.X = x;
            pos.Y = y;
            if (id < gridPosById.Length)
                gridPosById[id] = (ushort)at;
            _gridPos[i] = at;
            Wire.WriteStateRecord(_records.AsSpan(at * width, width), id, x, y, world.Soa.Flags[i]);
        }
    }
}
