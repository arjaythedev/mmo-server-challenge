using System.Numerics;
using System.Runtime.CompilerServices;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.World;

namespace FantasyPilotMike.Simulation;

/// <summary>
/// PROTOTYPE (not wired into the tick): history-based area of interest, after the
/// zero-set designs in the top PRs (#20 <c>fan.rs</c> history mode, Snow Man's Land, DOORBUSTER).
/// <para>
/// There is no per-viewer visible list. A viewer's "was visible" set is recomputed from a
/// 5-deep ring of positions: on its survey tick (every 4th, staggered by id) the set within
/// 150 now (C) is compared with the set that was within 150 four ticks ago (P). Enter = C \ P,
/// leave = P \ C. Both sets are walked together over the grid:
/// a cell wholly inside both circles is a block copy with no per-player work, a cell wholly outside
/// both is skipped, and only cells the circle edge crosses are tested per player. Grid order
/// puts a row of such cells in one contiguous run of 13-byte records.
/// </para>
/// <para>
/// Wire rules it relies on (docs/CORE.md): near (&lt;=50) every tick; 50-155 at least every 4th
/// tick; enter/leave may lag 4 ticks; no position past 155. Positions go out only for C
/// (&lt;=150 now) so nothing past 155 is ever sent. Leavers are those in P not in C; relative
/// motion is at most 2 x 5 x 4 = 40 units, so a leaver is within 190 now and the 11x11 window
/// (ring 5) always contains it.
/// </para>
/// Not covered yet: the 150/155 hysteresis ADR-009 keeps (this design leaves at 150), the 255-record
/// cap, INFO/LEAVE framing, session close, teleports, and slot/id recycling. See
/// PerformancePlan.md "History AOI prototype".
/// </summary>
internal sealed class HistoryAoi
{
    public const int RingDepth = 5;
    public const int SurveyRing = 5;
    public const float SurveyRadius = 150f;
    public const float NearRadius = 50f;
    private const float Unseen = 1e9f;
    private const int Record = ProtocolConstants.StateRecordBytes;

    private readonly float[][] _histX = new float[RingDepth][];
    private readonly float[][] _histY = new float[RingDepth][];
    private readonly float[] _newMinX = new float[SpatialGrid.CellCount];
    private readonly float[] _newMaxX = new float[SpatialGrid.CellCount];
    private readonly float[] _newMinY = new float[SpatialGrid.CellCount];
    private readonly float[] _newMaxY = new float[SpatialGrid.CellCount];
    private readonly float[] _oldMinX = new float[SpatialGrid.CellCount];
    private readonly float[] _oldMaxX = new float[SpatialGrid.CellCount];
    private readonly float[] _oldMinY = new float[SpatialGrid.CellCount];
    private readonly float[] _oldMaxY = new float[SpatialGrid.CellCount];

    private int _idCap;
    private int _cur;
    private int _old;
    private int[] _cellStart = [];
    private int[] _cellCount = [];
    private float[] _gx = [];
    private float[] _gy = [];
    private uint[] _gid = [];
    private byte[] _records = [];

    public readonly record struct Result(int Records, int Enter, int Leave);

    public HistoryAoi()
    {
        for (var i = 0; i < RingDepth; i++)
        {
            _histX[i] = [];
            _histY[i] = [];
        }
    }

    /// <summary>
    /// Takes this tick's grid (counting-sorted by cell) and updates the ring and the per-cell
    /// bounding boxes, new and four ticks old. O(live players).
    /// </summary>
    public void BeginTick(
        uint tick,
        int[] cellStart,
        int[] cellCount,
        float[] gx,
        float[] gy,
        uint[] gid,
        byte[] records,
        int live)
    {
        _cellStart = cellStart;
        _cellCount = cellCount;
        _gx = gx;
        _gy = gy;
        _gid = gid;
        _records = records;
        _cur = (int)(tick % RingDepth);
        _old = (int)((tick + 1) % RingDepth); // t - 4 in a ring of 5

        uint maxId = 0;
        for (var i = 0; i < live; i++)
            if (gid[i] > maxId)
                maxId = gid[i];
        EnsureIds((int)maxId + 1);

        var curX = _histX[_cur];
        var curY = _histY[_cur];
        for (var i = 0; i < live; i++)
        {
            var id = gid[i];
            curX[id] = gx[i];
            curY[id] = gy[i];
        }

        var oldX = _histX[_old];
        var oldY = _histY[_old];
        for (var c = 0; c < SpatialGrid.CellCount; c++)
        {
            var n = cellCount[c];
            if (n == 0)
                continue;
            var start = cellStart[c];
            float nMinX = float.MaxValue, nMaxX = float.MinValue, nMinY = float.MaxValue, nMaxY = float.MinValue;
            float oMinX = float.MaxValue, oMaxX = float.MinValue, oMinY = float.MaxValue, oMaxY = float.MinValue;
            for (var i = start; i < start + n; i++)
            {
                var x = gx[i];
                var y = gy[i];
                nMinX = MathF.Min(nMinX, x);
                nMaxX = MathF.Max(nMaxX, x);
                nMinY = MathF.Min(nMinY, y);
                nMaxY = MathF.Max(nMaxY, y);
                var id = gid[i];
                var ox = oldX[id];
                var oy = oldY[id];
                oMinX = MathF.Min(oMinX, ox);
                oMaxX = MathF.Max(oMaxX, ox);
                oMinY = MathF.Min(oMinY, oy);
                oMaxY = MathF.Max(oMaxY, oy);
            }

            _newMinX[c] = nMinX;
            _newMaxX[c] = nMaxX;
            _newMinY[c] = nMinY;
            _newMaxY[c] = nMaxY;
            _oldMinX[c] = oMinX;
            _oldMaxX[c] = oMaxX;
            _oldMinY[c] = oMinY;
            _oldMaxY[c] = oMaxY;
        }
    }

    private void EnsureIds(int needed)
    {
        if (needed <= _idCap)
            return;
        var cap = Math.Max(needed, _idCap * 2);
        for (var r = 0; r < RingDepth; r++)
        {
            var nx = new float[cap];
            var ny = new float[cap];
            Array.Fill(nx, Unseen);
            Array.Fill(ny, Unseen);
            _histX[r].CopyTo(nx, 0);
            _histY[r].CopyTo(ny, 0);
            _histX[r] = nx;
            _histY[r] = ny;
        }

        _idCap = cap;
    }

    /// <summary>True on this viewer's survey tick.</summary>
    public static bool IsSurveyTick(uint tick, uint viewerId) => (tick & 3) == (viewerId & 3);

    /// <summary>
    /// Survey tick: everything within 150 now (<c>Records</c>, copied to <paramref name="scratch"/>
    /// while it fits), plus who entered and who left since four ticks ago.
    /// </summary>
    public Result Survey(int viewerGrid, Span<byte> scratch)
    {
        var id = _gid[viewerGrid];
        var vx = _gx[viewerGrid];
        var vy = _gy[viewerGrid];
        var ox = _histX[_old][id];
        var oy = _histY[_old][id];
        var hasOld = ox < Unseen / 2;

        var cx = SpatialGrid.CellOf(vx);
        var cy = SpatialGrid.CellOf(vy);
        var c0 = Math.Max(cx - SurveyRing, 0);
        var c1 = Math.Min(cx + SurveyRing, SpatialGrid.GridSize - 1);
        var r0 = Math.Max(cy - SurveyRing, 0);
        var r1 = Math.Min(cy + SurveyRing, SpatialGrid.GridSize - 1);
        const float r2 = SurveyRadius * SurveyRadius;

        var records = 0;
        var enter = 0;
        var leave = 0;
        var outPos = 0;
        var oldX = _histX[_old];
        var oldY = _histY[_old];

        for (var row = r0; row <= r1; row++)
        {
            // A run of block cells in one grid row is contiguous in grid order.
            var runStart = -1;
            var runEnd = -1;
            for (var col = c0; col <= c1; col++)
            {
                var cell = row * SpatialGrid.GridSize + col;
                var n = _cellCount[cell];
                if (n == 0)
                    continue;

                var newState = Classify(cell, vx, vy, r2, false);
                var oldState = hasOld ? Classify(cell, ox, oy, r2, true) : CellState.Outside;
                if (newState == CellState.Outside && oldState == CellState.Outside)
                {
                    continue;
                }

                var start = _cellStart[cell];
                if (newState == CellState.Inside && oldState == CellState.Inside)
                {
                    records += n;
                    if (runStart >= 0 && runEnd == start)
                    {
                        runEnd = start + n;
                    }
                    else
                    {
                        outPos = Flush(scratch, outPos, runStart, runEnd);
                        runStart = start;
                        runEnd = start + n;
                    }

                    continue;
                }

                for (var i = start; i < start + n; i++)
                {
                    var pid = _gid[i];
                    var dx = _gx[i] - vx;
                    var dy = _gy[i] - vy;
                    var inNow = dx * dx + dy * dy <= r2;
                    var odx = oldX[pid] - ox;
                    var ody = oldY[pid] - oy;
                    var inOld = hasOld && odx * odx + ody * ody <= r2;
                    if (inNow)
                    {
                        records++;
                        outPos = CopyOne(scratch, outPos, i);
                        if (!inOld)
                            enter++;
                    }
                    else if (inOld)
                    {
                        leave++;
                    }
                }
            }

            outPos = Flush(scratch, outPos, runStart, runEnd);
        }

        return new Result(records, enter, leave);
    }

    /// <summary>Non-survey tick: everyone within 50 now, every tick.</summary>
    public int Near(int viewerGrid, Span<byte> scratch)
    {
        var vx = _gx[viewerGrid];
        var vy = _gy[viewerGrid];
        var cx = SpatialGrid.CellOf(vx);
        var cy = SpatialGrid.CellOf(vy);
        var c0 = Math.Max(cx - SpatialGrid.NearCellRing, 0);
        var c1 = Math.Min(cx + SpatialGrid.NearCellRing, SpatialGrid.GridSize - 1);
        var r0 = Math.Max(cy - SpatialGrid.NearCellRing, 0);
        var r1 = Math.Min(cy + SpatialGrid.NearCellRing, SpatialGrid.GridSize - 1);
        const float r2 = NearRadius * NearRadius;

        var records = 0;
        var outPos = 0;
        for (var row = r0; row <= r1; row++)
        {
            var runStart = -1;
            var runEnd = -1;
            for (var col = c0; col <= c1; col++)
            {
                var cell = row * SpatialGrid.GridSize + col;
                var n = _cellCount[cell];
                if (n == 0)
                    continue;
                var state = Classify(cell, vx, vy, r2, false);
                if (state == CellState.Outside)
                    continue;
                var start = _cellStart[cell];
                if (state == CellState.Inside)
                {
                    records += n;
                    if (runStart >= 0 && runEnd == start)
                    {
                        runEnd = start + n;
                    }
                    else
                    {
                        outPos = Flush(scratch, outPos, runStart, runEnd);
                        runStart = start;
                        runEnd = start + n;
                    }

                    continue;
                }

                for (var i = start; i < start + n; i++)
                {
                    var dx = _gx[i] - vx;
                    var dy = _gy[i] - vy;
                    if (dx * dx + dy * dy > r2)
                        continue;
                    records++;
                    outPos = CopyOne(scratch, outPos, i);
                }
            }

            outPos = Flush(scratch, outPos, runStart, runEnd);
        }

        return records;
    }

    private enum CellState : byte
    {
        Outside,
        Edge,
        Inside,
    }

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    private CellState Classify(int cell, float px, float py, float r2, bool old)
    {
        float minX, maxX, minY, maxY;
        if (old)
        {
            minX = _oldMinX[cell];
            maxX = _oldMaxX[cell];
            minY = _oldMinY[cell];
            maxY = _oldMaxY[cell];
        }
        else
        {
            minX = _newMinX[cell];
            maxX = _newMaxX[cell];
            minY = _newMinY[cell];
            maxY = _newMaxY[cell];
        }

        var nx = MathF.Max(MathF.Max(minX - px, px - maxX), 0f);
        var ny = MathF.Max(MathF.Max(minY - py, py - maxY), 0f);
        if (nx * nx + ny * ny > r2)
            return CellState.Outside;
        var fx = MathF.Max(MathF.Abs(minX - px), MathF.Abs(maxX - px));
        var fy = MathF.Max(MathF.Abs(minY - py), MathF.Abs(maxY - py));
        return fx * fx + fy * fy <= r2 ? CellState.Inside : CellState.Edge;
    }

    private int Flush(Span<byte> scratch, int outPos, int runStart, int runEnd)
    {
        if (runStart < 0)
            return outPos;
        var bytes = (runEnd - runStart) * Record;
        if (outPos + bytes > scratch.Length)
            return outPos;
        _records.AsSpan(runStart * Record, bytes).CopyTo(scratch[outPos..]);
        return outPos + bytes;
    }

    private int CopyOne(Span<byte> scratch, int outPos, int gridIndex)
    {
        if (outPos + Record > scratch.Length)
            return outPos;
        _records.AsSpan(gridIndex * Record, Record).CopyTo(scratch[outPos..]);
        return outPos + Record;
    }
}
