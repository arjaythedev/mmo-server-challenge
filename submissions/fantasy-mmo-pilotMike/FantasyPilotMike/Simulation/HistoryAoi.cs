using System.Numerics;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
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
    public const int RingDepth = 8;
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

    private uint _tick;
    private uint[] _lastSurvey = [];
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
        _old = (int)((tick + RingDepth - 4) % RingDepth); // t - 4
        _tick = tick;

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

        Array.Resize(ref _lastSurvey, cap);
        _idCap = cap;
    }

    /// <summary>True on this viewer's survey tick.</summary>
    public static bool IsSurveyTick(uint tick, uint viewerId) => (tick & 3) == (viewerId & 3);

    /// <summary>
    /// Survey tick: everything within 150 now (<c>Records</c>, copied to <paramref name="scratch"/>
    /// while it fits), plus who entered and who left since four ticks ago.
    /// </summary>
    public Result Survey(int viewerGrid, Span<byte> scratch)
        => Survey(viewerGrid, scratch, null, null, default);

    /// <summary>
    /// Survey with explicit INFO/LEAVE id lists. <paramref name="nearJoined"/> are ids this viewer was
    /// already told about on off-survey ticks (they count as known). <paramref name="gap"/> is ticks since
    /// The reference is this viewer's actual last survey tick (stored here): 4 ticks normally, up to 7 after a
    /// held batch. Any gap other than 4 walks every cell in the window per player because the cached old boxes
    /// are for gap 4 only. A gap over 7 (or no earlier survey) reads as a newborn viewer: it is told everything.
    /// </summary>
    public Result Survey(
        int viewerGrid,
        Span<byte> scratch,
        List<uint>? enters,
        List<uint>? leaves,
        ReadOnlySpan<uint> nearJoined)
    {
        var id = _gid[viewerGrid];
        var vx = _gx[viewerGrid];
        var vy = _gy[viewerGrid];
        var last = _lastSurvey[id];
        var gap = last == 0 ? 0 : (int)(_tick - (last - 1));
        var hasRef = gap is >= 1 and < RingDepth;
        var oldSlot = hasRef ? (int)((_tick + RingDepth - (uint)gap) % RingDepth) : _old;
        var ox = _histX[oldSlot][id];
        var oy = _histY[oldSlot][id];
        var hasOld = hasRef && ox < Unseen / 2;
        var cached = gap == 4;
        _lastSurvey[id] = _tick + 1;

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
        var oldX = _histX[oldSlot];
        var oldY = _histY[oldSlot];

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
                var oldState = !hasOld ? CellState.Outside : cached ? Classify(cell, ox, oy, r2, true) : CellState.Edge;
                if (newState == CellState.Outside && oldState == CellState.Outside)
                {
                    continue;
                }

                var start = _cellStart[cell];
                if (newState == CellState.Inside && oldState == CellState.Inside && nearJoined.IsEmpty)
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
                        if (!inOld && pid != id && !Contains(nearJoined, pid))
                        {
                            enter++;
                            enters?.Add(pid);
                        }
                    }
                    else if (inOld)
                    {
                        leave++;
                        leaves?.Add(pid);
                    }
                }
            }

            outPos = Flush(scratch, outPos, runStart, runEnd);
        }

        // Ids told on off-survey ticks that are now past 150: leave. (Within 150 they are in the walk above.)
        var curX = _histX[_cur];
        var curY = _histY[_cur];
        foreach (var nj in nearJoined)
        {
            var dx = curX[nj] - vx;
            var dy = curY[nj] - vy;
            if (dx * dx + dy * dy > r2)
            {
                leave++;
                leaves?.Add(nj);
            }
        }

        return new Result(records, enter, leave);
    }

    /// <summary>
    /// Non-survey tick: everyone within 50 now. <paramref name="nearEnters"/> receives ids the viewer
    /// cannot know yet (not within 150 of it at its last survey, and not already in
    /// <paramref name="nearJoined"/>): newborns and long jumps, never ordinary walkers.
    /// </summary>
    public int Near(int viewerGrid, Span<byte> scratch, List<uint>? nearEnters, ReadOnlySpan<uint> nearJoined)
    {
        var vid = _gid[viewerGrid];
        var lsRaw = _lastSurvey[vid];
        var ls = lsRaw == 0 || _tick - (lsRaw - 1) >= RingDepth ? _cur : (int)((lsRaw - 1) % RingDepth);
        var lsx = _histX[ls];
        var lsy = _histY[ls];
        var vlx = lsx[vid];
        var vly = lsy[vid];
        var vValid = lsRaw != 0 && _tick - (lsRaw - 1) < RingDepth && vlx < Unseen / 2;
        var result = NearWalk(viewerGrid, scratch, nearEnters, nearJoined, vid, lsx, lsy, vlx, vly, vValid);
        return result;
    }

    /// <summary>Non-survey tick without id output (probe).</summary>
    public int Near(int viewerGrid, Span<byte> scratch) =>
        NearWalk(viewerGrid, scratch, null, default, 0, [], [], 0f, 0f, false);

    private int NearWalk(
        int viewerGrid,
        Span<byte> scratch,
        List<uint>? nearEnters,
        ReadOnlySpan<uint> nearJoined,
        uint vid,
        float[] lsx,
        float[] lsy,
        float vlx,
        float vly,
        bool vValid)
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
                if (state == CellState.Inside && nearEnters is null)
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
                    if (nearEnters is not null)
                        NoteNear(_gid[i], vid, lsx, lsy, vlx, vly, vValid, nearJoined, nearEnters);
                }
            }

            outPos = Flush(scratch, outPos, runStart, runEnd);
        }

        return records;
    }

    private static bool Contains(ReadOnlySpan<uint> ids, uint id)
    {
        foreach (var x in ids)
            if (x == id)
                return true;
        return false;
    }

    private void NoteNear(
        uint pid, uint vid, float[] lsx, float[] lsy, float vlx, float vly, bool vValid,
        ReadOnlySpan<uint> nearJoined, List<uint> nearEnters)
    {
        if (pid == vid)
            return;
        if (vValid && lsx[pid] < Unseen / 2)
        {
            var dx = lsx[pid] - vlx;
            var dy = lsy[pid] - vly;
            if (dx * dx + dy * dy <= SurveyRadius * SurveyRadius)
                return;
        }

        if (Contains(nearJoined, pid))
            return;
        nearEnters.Add(pid);
    }

    /// <summary>
    /// Who knew <paramref name="subject"/> at its last survey? Walks the 11x11 window around
    /// (<paramref name="x"/>, <paramref name="y"/>), the subject's last position, and keeps viewers
    /// whose last-survey position was within 150 of the subject's position at that tick.
    /// For a closing or teleporting subject: these viewers get a LEAVE now.
    /// Call with the grid of the tick the subject left (the subject itself may already be gone from it).
    /// </summary>
    public void ObserversKnowing(uint subject, float x, float y, List<uint> viewers)
    {
        var cx = SpatialGrid.CellOf(x);
        var cy = SpatialGrid.CellOf(y);
        var c0 = Math.Max(cx - SurveyRing, 0);
        var c1 = Math.Min(cx + SurveyRing, SpatialGrid.GridSize - 1);
        var r0 = Math.Max(cy - SurveyRing, 0);
        var r1 = Math.Min(cy + SurveyRing, SpatialGrid.GridSize - 1);
        for (var row = r0; row <= r1; row++)
        for (var col = c0; col <= c1; col++)
        {
            var cell = row * SpatialGrid.GridSize + col;
            var start = _cellStart[cell];
            for (var i = start; i < start + _cellCount[cell]; i++)
            {
                var v = _gid[i];
                if (v != subject && Knew(v, subject))
                    viewers.Add(v);
            }
        }
    }

    /// <summary>
    /// The viewer's known set at its last survey: everyone within 150 of its last-survey position then.
    /// Used when the viewer itself teleports or leaves the derived protocol (LEAVE them all).
    /// </summary>
    public void KnownSet(uint viewer, List<uint> ids)
    {
        var ls = LastSurveySlot(viewer);
        if (ls < 0)
            return;
        var vx = _histX[ls][viewer];
        var vy = _histY[ls][viewer];
        if (vx >= Unseen / 2)
            return;
        var cx = SpatialGrid.CellOf(vx);
        var cy = SpatialGrid.CellOf(vy);
        var c0 = Math.Max(cx - SurveyRing, 0);
        var c1 = Math.Min(cx + SurveyRing, SpatialGrid.GridSize - 1);
        var r0 = Math.Max(cy - SurveyRing, 0);
        var r1 = Math.Min(cy + SurveyRing, SpatialGrid.GridSize - 1);
        for (var row = r0; row <= r1; row++)
        for (var col = c0; col <= c1; col++)
        {
            var cell = row * SpatialGrid.GridSize + col;
            var start = _cellStart[cell];
            for (var i = start; i < start + _cellCount[cell]; i++)
            {
                var u = _gid[i];
                if (u != viewer && Knew(viewer, u))
                    ids.Add(u);
            }
        }
    }

    /// <summary>
    /// Forget an id's history (after its LEAVEs are queued): it reads as newborn afterwards.
    /// <paramref name="keepCurrent"/> keeps this tick's slot (a teleporter already written by
    /// <see cref="BeginTick"/>); a closed id has no current position, so it clears all of them.
    /// </summary>
    public void Invalidate(uint id, bool keepCurrent = false)
    {
        if (id < (uint)_lastSurvey.Length)
            _lastSurvey[id] = 0;
        // If the id is in this tick's grid, its cell's cached old box no longer bounds it: force per-player tests.
        if (id < (uint)_histX[_cur].Length && _histX[_cur][id] < Unseen / 2)
        {
            var cell = SpatialGrid.CellOf(_histY[_cur][id]) * SpatialGrid.GridSize + SpatialGrid.CellOf(_histX[_cur][id]);
            _oldMaxX[cell] = Unseen;
            _oldMaxY[cell] = Unseen;
        }

        for (var r = 0; r < RingDepth; r++)
        {
            if (id >= _histX[r].Length || (keepCurrent && r == _cur))
                continue;
            _histX[r][id] = Unseen;
            _histY[r][id] = Unseen;
        }
    }

    internal long LastSurveyTick(uint viewer) => viewer < (uint)_lastSurvey.Length ? (long)_lastSurvey[viewer] - 1 : -1;

    private int LastSurveySlot(uint viewer)
    {
        var raw = viewer < (uint)_lastSurvey.Length ? _lastSurvey[viewer] : 0;
        if (raw == 0 || _tick - (raw - 1) >= RingDepth)
            return -1;
        return (int)((raw - 1) % RingDepth);
    }

    /// <summary>True when the viewer's last survey included the subject. For ids already gone from the grid.</summary>
    internal bool Knows(uint viewer, uint subject) => Knew(viewer, subject);

    private bool Knew(uint viewer, uint subject)
    {
        var ls = LastSurveySlot(viewer);
        if (ls < 0)
            return false;
        var xs = _histX[ls];
        var ys = _histY[ls];
        if (viewer >= (uint)xs.Length || subject >= (uint)xs.Length)
            return false;
        if (xs[viewer] >= Unseen / 2 || xs[subject] >= Unseen / 2)
            return false;
        var dx = xs[subject] - xs[viewer];
        var dy = ys[subject] - ys[viewer];
        return dx * dx + dy * dy <= SurveyRadius * SurveyRadius;
    }

    /// <summary>Per-worker buffers for the in-server builders. Not shared between threads.</summary>
    internal sealed class Work
    {
        public ushort[] Near = new ushort[256];
        public int NearN;
        public ushort[] Far3 = new ushort[256];
        public int FarN;
        public readonly List<uint> NearTold = new(16); // pairs: subject, viewer, subject, viewer ...

        public void AddNear(int pos)
        {
            if (NearN == Near.Length)
                Array.Resize(ref Near, Near.Length * 2);
            Near[NearN++] = (ushort)pos;
        }

        public void AddFar3(int pos)
        {
            if (FarN == Far3.Length)
                Array.Resize(ref Far3, Far3.Length * 2);
            Far3[FarN++] = (ushort)pos;
        }
    }

    /// <summary>A survey is overdue when the last one is 6 or more ticks old (the ring holds 8).</summary>
    public bool SurveyOverdue(uint id, uint tick)
    {
        var raw = id < (uint)_lastSurvey.Length ? _lastSurvey[id] : 0;
        return raw != 0 && tick - (raw - 1) >= 6;
    }

    /// <summary>True when an off-survey near hit may be unknown: no usable last survey for this viewer.</summary>
    public bool NearNeedsExact(uint id)
    {
        var raw = id < (uint)_lastSurvey.Length ? _lastSurvey[id] : 0;
        return raw == 0 || _tick - (raw - 1) >= RingDepth;
    }

    /// <summary>
    /// Survey for a live viewer: writes this tick's STATE grid positions into <paramref name="row"/>
    /// (near first, then the rest of 150), queues INFO/LEAVE ids on the row, and consumes
    /// <see cref="SessionRow.NearJoined"/>. The viewer's own record is never written.
    /// </summary>
    internal void BuildSurvey(int g, SessionRow row, Work w)
    {
        var id = _gid[g];
        var vx = _gx[g];
        var vy = _gy[g];
        var last = _lastSurvey[id];
        var gap = last == 0 ? 0 : (int)(_tick - (last - 1));
        var hasRef = gap is >= 1 and < RingDepth;
        var oldSlot = hasRef ? (int)((_tick + RingDepth - (uint)gap) % RingDepth) : _old;
        var oldX = _histX[oldSlot];
        var oldY = _histY[oldSlot];
        var ox = oldX[id];
        var oy = oldY[id];
        var hasOld = hasRef && ox < Unseen / 2;
        var cached = gap == 4;
        _lastSurvey[id] = _tick + 1;

        var nearJoined = CollectionsMarshal.AsSpan(row.NearJoined);
        const float r2 = SurveyRadius * SurveyRadius;
        const float n2 = NearRadius * NearRadius;
        w.NearN = 0;
        w.FarN = 0;

        var cx = SpatialGrid.CellOf(vx);
        var cy = SpatialGrid.CellOf(vy);
        var a0 = Math.Max(cx - 1, 0);
        var a1 = Math.Min(cx + 1, SpatialGrid.GridSize - 1);
        var b0 = Math.Max(cy - 1, 0);
        var b1 = Math.Min(cy + 1, SpatialGrid.GridSize - 1);

        // Pass A: the 3x3 cells hold everything within 50 and are all within 150 of the viewer.
        for (var rowIdx = b0; rowIdx <= b1; rowIdx++)
        for (var col = a0; col <= a1; col++)
        {
            var cell = rowIdx * SpatialGrid.GridSize + col;
            var start = _cellStart[cell];
            var end = start + _cellCount[cell];
            for (var i = start; i < end; i++)
            {
                var pid = _gid[i];
                if (pid == id)
                    continue;
                var dx = _gx[i] - vx;
                var dy = _gy[i] - vy;
                var d2 = dx * dx + dy * dy;
                var odx = oldX[pid] - ox;
                var ody = oldY[pid] - oy;
                var inOld = hasOld && odx * odx + ody * ody <= r2;
                if (d2 <= r2)
                {
                    if (d2 <= n2)
                        w.AddNear(i);
                    else
                        w.AddFar3(i);
                    if (!inOld && !Contains(nearJoined, (ushort)pid))
                        row.PendingInfoIds.Add((ushort)pid);
                }
                else if (inOld)
                {
                    row.PendingLeaveIds.Add((ushort)pid);
                }
            }
        }

        var k = w.NearN + w.FarN;
        InterestView.EnsureStateGridCapacity(row, k);

        // Pass B: the rest of the 11x11 window. Cells wholly inside both circles are block copies.
        var c0 = Math.Max(cx - SurveyRing, 0);
        var c1 = Math.Min(cx + SurveyRing, SpatialGrid.GridSize - 1);
        var r0 = Math.Max(cy - SurveyRing, 0);
        var r1 = Math.Min(cy + SurveyRing, SpatialGrid.GridSize - 1);
        var allowBlock = nearJoined.IsEmpty;
        for (var rowIdx = r0; rowIdx <= r1; rowIdx++)
        {
            var inBand = rowIdx >= b0 && rowIdx <= b1;
            for (var col = c0; col <= c1; col++)
            {
                if (inBand && col >= a0 && col <= a1)
                    continue;
                var cell = rowIdx * SpatialGrid.GridSize + col;
                var n = _cellCount[cell];
                if (n == 0)
                    continue;
                var newState = Classify(cell, vx, vy, r2, false);
                var oldState = !hasOld ? CellState.Outside : cached ? Classify(cell, ox, oy, r2, true) : CellState.Edge;
                if (newState == CellState.Outside && oldState == CellState.Outside)
                    continue;

                var start = _cellStart[cell];
                InterestView.EnsureStateGridCapacity(row, k + n);
                var sg = row.StateGrid;
                if (newState == CellState.Inside && oldState == CellState.Inside && allowBlock)
                {
                    for (var p = start; p < start + n; p++)
                        sg[k++] = (ushort)p;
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
                        sg[k++] = (ushort)i;
                        if (!inOld && !Contains(nearJoined, (ushort)pid))
                            row.PendingInfoIds.Add((ushort)pid);
                    }
                    else if (inOld)
                    {
                        row.PendingLeaveIds.Add((ushort)pid);
                    }
                }
            }
        }

        var curX = _histX[_cur];
        var curY = _histY[_cur];
        foreach (var nj in nearJoined)
        {
            var dx = curX[nj] - vx;
            var dy = curY[nj] - vy;
            if (dx * dx + dy * dy > r2)
                row.PendingLeaveIds.Add(nj);
        }

        row.NearJoined.Clear();

        var grid = row.StateGrid;
        Array.Copy(w.Near, 0, grid, 0, w.NearN);
        Array.Copy(w.Far3, 0, grid, w.NearN, w.FarN);
        row.StateCount = k;
        row.StateNearCount = w.NearN;
    }

    /// <summary>
    /// Off-survey tick: STATE grid positions within 50. In exact mode each hit is checked against the
    /// viewer's last survey and unknown ones get INFO now (newborns and jumpers); otherwise whole cells
    /// inside the disc are block copies.
    /// </summary>
    internal void BuildNear(int g, SessionRow row, Work w, bool exact)
    {
        var id = _gid[g];
        var vx = _gx[g];
        var vy = _gy[g];
        const float n2 = NearRadius * NearRadius;
        var cx = SpatialGrid.CellOf(vx);
        var cy = SpatialGrid.CellOf(vy);
        var c0 = Math.Max(cx - SpatialGrid.NearCellRing, 0);
        var c1 = Math.Min(cx + SpatialGrid.NearCellRing, SpatialGrid.GridSize - 1);
        var r0 = Math.Max(cy - SpatialGrid.NearCellRing, 0);
        var r1 = Math.Min(cy + SpatialGrid.NearCellRing, SpatialGrid.GridSize - 1);

        float[] lsx = [], lsy = [];
        float vlx = 0f, vly = 0f;
        var vValid = false;
        var nearJoined = CollectionsMarshal.AsSpan(row.NearJoined);
        if (exact)
        {
            var raw = _lastSurvey[id];
            if (raw != 0 && _tick - (raw - 1) < RingDepth)
            {
                var ls = (int)((raw - 1) % RingDepth);
                lsx = _histX[ls];
                lsy = _histY[ls];
                vlx = lsx[id];
                vly = lsy[id];
                vValid = vlx < Unseen / 2;
            }
        }

        var k = 0;
        for (var rowIdx = r0; rowIdx <= r1; rowIdx++)
        for (var col = c0; col <= c1; col++)
        {
            var cell = rowIdx * SpatialGrid.GridSize + col;
            var n = _cellCount[cell];
            if (n == 0)
                continue;
            var state = Classify(cell, vx, vy, n2, false);
            if (state == CellState.Outside)
                continue;
            var start = _cellStart[cell];
            InterestView.EnsureStateGridCapacity(row, k + n);
            var sg = row.StateGrid;
            if (state == CellState.Inside && !exact)
            {
                for (var p = start; p < start + n; p++)
                    if (p != g)
                        sg[k++] = (ushort)p;
                continue;
            }

            for (var i = start; i < start + n; i++)
            {
                if (i == g)
                    continue;
                var dx = _gx[i] - vx;
                var dy = _gy[i] - vy;
                if (dx * dx + dy * dy > n2)
                    continue;
                sg[k++] = (ushort)i;
                if (!exact)
                    continue;
                var pid = _gid[i];
                if (vValid && lsx[pid] < Unseen / 2)
                {
                    var kx = lsx[pid] - vlx;
                    var ky = lsy[pid] - vly;
                    if (kx * kx + ky * ky <= SurveyRadius * SurveyRadius)
                        continue;
                }

                if (Contains(nearJoined, (ushort)pid))
                    continue;
                row.PendingInfoIds.Add((ushort)pid);
                row.NearJoined.Add((ushort)pid);
                nearJoined = CollectionsMarshal.AsSpan(row.NearJoined);
                w.NearTold.Add(pid);
                w.NearTold.Add(id);
            }
        }

        row.StateCount = k;
        row.StateNearCount = k;
    }

    private static bool Contains(ReadOnlySpan<ushort> ids, ushort id)
    {
        foreach (var x in ids)
            if (x == id)
                return true;
        return false;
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
