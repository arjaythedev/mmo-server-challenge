using System.Numerics;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Runtime.Intrinsics;
using ChristmasKrampus.Contracts;
using ChristmasKrampus.Simulation;

namespace ChristmasKrampus.Visibility;

/// <summary>
/// Visibility engine (K3; design in <c>docs/visibility-findings.md</c> §3: exact per-viewer walk, no H1, H2 bitset).
/// <list type="bullet">
/// <item>Every tick (near tier): the cells that can hold a player within 50 units, every player within 50 gets a
/// record (and INFO first if not yet known).</item>
/// <item>On the viewer's stripe tick (<c>(tick &amp; 3) == (id &amp; 3)</c>): the cells that can hold a player
/// within the keep radius, hysteresis enter ≤ 150 / keep ≤ KEEP_RADIUS (155 default) against the known bit,
/// records for everyone kept, and LEAVE for every known slot not kept (moved away, closed, or gone).</item>
/// </list>
/// Never a record beyond the keep radius: off-stripe ticks emit only the ≤ 50 tier.
/// <para>How it is cheap. The window is trimmed per cell row to the circle (radius + a 0.5 unit margin), so a
/// row of cells is one contiguous run of the cell-ordered grid and the 9×9 corners are never read. The distance
/// test runs eight candidates at a time (<see cref="Vector256"/>) and yields bit masks; hits that are adjacent in
/// grid order are copied as one run of 13-byte records (the old server's run-copy). Per hit the only extra work is
/// the known-bit test (INFO) and, on stripe ticks, one OR into the seen scratch.</para>
/// <para>Output order equals v0 (K1): near records in grid order, then far records in grid order; INFO in grid
/// order; LEAVE in slot order. One instance per worker (it owns the scratch); no allocation per call.</para>
/// </summary>
public sealed class GridVisibility : IVisibility
{
    private const float NearR = ProtocolConstants.NearRadius;
    private const float NearR2 = NearR * NearR;
    private const float EnterR2 = ProtocolConstants.EnterRadius * ProtocolConstants.EnterRadius;
    private const int Width = ProtocolConstants.StateRecordBytes;

    /// <summary>Slack on the cell window so float rounding at a cell edge can never drop a candidate.</summary>
    private const float Margin = 0.5f;

    private readonly World _world;
    private readonly float _keepR;
    private readonly float _keepR2;
    private readonly ulong[] _seen;
    private readonly int[] _farRuns;

    public GridVisibility(World world)
    {
        _world = world;
        _keepR = world.Config.KeepRadius;
        _keepR2 = _keepR * _keepR;
        _seen = new ulong[Words(world.Config.SlotCap)];
        _farRuns = new int[2 * world.Config.SlotCap + 2];
    }

    /// <summary>Length of a viewer's <see cref="ViewerState.Known"/> array for a slot cap.</summary>
    public static int Words(int cap) => (cap + 63) >> 6;

    public int Build(int viewerSlot, uint tick, Span<byte> dst, ref ViewerState vs)
    {
        var players = _world.Players;
        var grid = _world.Grid;
        var sx = players.X[viewerSlot];
        var sy = players.Y[viewerSlot];
        var stripe = (tick & 3) == (players.Id[viewerSlot] & 3);
        var w = new Walk
        {
            Dst = dst,
            Records = grid.Records,
            Order = grid.Order,
            Known = vs.Known,
            Seen = _seen,
            Info = vs.InfoSlots,
            InfoCount = vs.InfoCount,
            FarRuns = _farRuns,
            Self = grid.PosOfSlot[viewerSlot],
            Stripe = stripe,
            NearRunEnd = -1,
            FarRunEnd = -1,
        };

        Window(ref w, grid, sx, sy, stripe ? _keepR : NearR);
        w.FlushNear();
        w.FlushFar();

        var near = w.NearOut;
        var o = near * Width;
        var records = grid.Records;
        for (var i = 0; i < w.FarRunCount; i++)
        {
            var a = _farRuns[2 * i];
            var n = (_farRuns[2 * i + 1] - a) * Width;
            records.AsSpan(a * Width, n).CopyTo(dst.Slice(o));
            o += n;
        }

        vs.InfoCount = w.InfoCount;
        if (stripe)
            Leaves(vs.Known, ref vs, players);

        vs.NearCount = near;
        return o;
    }

    /// <summary>Walk the cell rows that can hold a player within <paramref name="reach"/> units, each trimmed to the circle.</summary>
    private void Window(ref Walk w, GridIndex grid, float sx, float sy, float reach)
    {
        var r = reach + Margin;
        var rr = r * r;
        var r0 = GridIndex.CellOf(sy - r);
        var r1 = GridIndex.CellOf(sy + r);
        var gx = grid.X;
        var gy = grid.Y;
        var starts = grid.CellStart;
        var vsx = Vector256.Create(sx);
        var vsy = Vector256.Create(sy);
        var keepR2 = _keepR2;
        for (var row = r0; row <= r1; row++)
        {
            var top = row * GridIndex.CellSize;
            var dy = MathF.Max(0f, MathF.Max(top - sy, sy - (top + GridIndex.CellSize)) - Margin);
            var h2 = rr - dy * dy;
            if (h2 < 0f)
                continue;
            var hw = MathF.Sqrt(h2) + Margin;
            var c0 = GridIndex.CellOf(sx - hw);
            var c1 = GridIndex.CellOf(sx + hw);
            var a = starts[row * GridIndex.Size + c0];
            var b = starts[row * GridIndex.Size + c1 + 1];
            if (a < b)
                Range(ref w, gx, gy, a, b, sx, sy, vsx, vsy, keepR2);
        }
    }

    /// <summary>Classify grid positions <c>[a, b)</c> eight at a time and hand the hit masks on.</summary>
    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    private static void Range(ref Walk w, float[] gx, float[] gy, int a, int b, float sx, float sy,
        Vector256<float> vsx, Vector256<float> vsy, float keepR2)
    {
        ref var x0 = ref MemoryMarshal.GetArrayDataReference(gx);
        ref var y0 = ref MemoryMarshal.GetArrayDataReference(gy);
        var vNear = Vector256.Create(NearR2);
        var k = a;
        if (!w.Stripe)
        {
            for (; k + 8 <= b; k += 8)
            {
                var dx = Vector256.LoadUnsafe(ref x0, (nuint)k) - vsx;
                var dy = Vector256.LoadUnsafe(ref y0, (nuint)k) - vsy;
                var d2 = dx * dx + dy * dy;
                var near = Vector256.LessThanOrEqual(d2, vNear).ExtractMostSignificantBits();
                if (near != 0)
                    w.Hits(k, near, 0);
            }

            if (k < b)
            {
                uint near = 0;
                for (var i = 0; k + i < b; i++)
                {
                    var dx = Unsafe.Add(ref x0, k + i) - sx;
                    var dy = Unsafe.Add(ref y0, k + i) - sy;
                    if (dx * dx + dy * dy <= NearR2)
                        near |= 1u << i;
                }

                if (near != 0)
                    w.Hits(k, near, 0);
            }

            return;
        }

        var vEnter = Vector256.Create(EnterR2);
        var vKeep = Vector256.Create(keepR2);
        for (; k + 8 <= b; k += 8)
        {
            var dx = Vector256.LoadUnsafe(ref x0, (nuint)k) - vsx;
            var dy = Vector256.LoadUnsafe(ref y0, (nuint)k) - vsy;
            var d2 = dx * dx + dy * dy;
            var keep = Vector256.LessThanOrEqual(d2, vKeep).ExtractMostSignificantBits();
            if (keep == 0)
                continue;
            var near = Vector256.LessThanOrEqual(d2, vNear).ExtractMostSignificantBits();
            var enter = Vector256.LessThanOrEqual(d2, vEnter).ExtractMostSignificantBits();
            w.Classify(k, near, enter, keep);
        }

        if (k < b)
        {
            uint near = 0, enter = 0, keep = 0;
            for (var i = 0; k + i < b; i++)
            {
                var dx = Unsafe.Add(ref x0, k + i) - sx;
                var dy = Unsafe.Add(ref y0, k + i) - sy;
                var d2 = dx * dx + dy * dy;
                if (d2 <= keepR2)
                    keep |= 1u << i;
                if (d2 <= EnterR2)
                    enter |= 1u << i;
                if (d2 <= NearR2)
                    near |= 1u << i;
            }

            if (keep != 0)
                w.Classify(k, near, enter, keep);
        }
    }

    /// <summary>Known but not kept this stripe: LEAVE, clear the bit. Clears the seen scratch as it goes.</summary>
    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    private void Leaves(ulong[] known, ref ViewerState vs, PlayerTable players)
    {
        var words = Words(_world.HighWater);
        var seen = _seen;
        for (var w = 0; w < words; w++)
        {
            var gone = known[w] & ~seen[w];
            seen[w] = 0;
            if (gone == 0)
                continue;
            known[w] &= ~gone;
            while (gone != 0)
            {
                var bit = BitOperations.TrailingZeroCount(gone);
                gone &= gone - 1;
                vs.LeaveIds[vs.LeaveCount++] = players.Id[(w << 6) + bit];
            }
        }
    }

    /// <summary>One viewer's walk: the output cursors, the open record runs and the bitsets.</summary>
    private ref struct Walk
    {
        public Span<byte> Dst;
        public byte[] Records;
        public int[] Order;
        public ulong[] Known;
        public ulong[] Seen;
        public int[] Info;
        public int InfoCount;
        public int[] FarRuns;
        public int FarRunCount;
        public int Self;
        public bool Stripe;

        /// <summary>Near records written to <see cref="Dst"/> so far.</summary>
        public int NearOut;
        private int _nearRunStart;
        public int NearRunEnd;
        private int _farRunStart;
        public int FarRunEnd;

        /// <summary>Stripe tick: near hits, far hits (enter, or keep band when already known), then <see cref="Hits"/>.</summary>
        [MethodImpl(MethodImplOptions.AggressiveInlining)]
        public void Classify(int k, uint near, uint enter, uint keep)
        {
            var far = enter & ~near;
            var band = keep & ~enter;
            if (band != 0)
            {
                ref var order = ref MemoryMarshal.GetArrayDataReference(Order);
                var known = Known;
                while (band != 0)
                {
                    var i = BitOperations.TrailingZeroCount(band);
                    band &= band - 1;
                    var s = Unsafe.Add(ref order, k + i);
                    if ((known[s >> 6] & (1UL << s)) != 0)
                        far |= 1u << i;
                }
            }

            Hits(k, near, far);
        }

        /// <summary>Hits at grid positions <c>k + bit</c>: extend the record runs, then INFO / seen per hit.</summary>
        [MethodImpl(MethodImplOptions.AggressiveInlining)]
        public void Hits(int k, uint near, uint far)
        {
            if ((uint)(Self - k) < 8u)
            {
                var me = ~(1u << (Self - k));
                near &= me;
                far &= me;
            }

            if (near != 0)
                NearRuns(k, near);
            if (far != 0)
                FarRunsAdd(k, far);

            var m = near | far;
            ref var order = ref MemoryMarshal.GetArrayDataReference(Order);
            ref var known = ref MemoryMarshal.GetArrayDataReference(Known);
            if (Stripe)
            {
                ref var seen = ref MemoryMarshal.GetArrayDataReference(Seen);
                while (m != 0)
                {
                    var i = BitOperations.TrailingZeroCount(m);
                    m &= m - 1;
                    var s = Unsafe.Add(ref order, k + i);
                    var wi = s >> 6;
                    var bit = 1UL << s;
                    Unsafe.Add(ref seen, wi) |= bit;
                    ref var kw = ref Unsafe.Add(ref known, wi);
                    if ((kw & bit) == 0)
                    {
                        kw |= bit;
                        Info[InfoCount++] = s;
                    }
                }
            }
            else
            {
                while (m != 0)
                {
                    var i = BitOperations.TrailingZeroCount(m);
                    m &= m - 1;
                    var s = Unsafe.Add(ref order, k + i);
                    var bit = 1UL << s;
                    ref var kw = ref Unsafe.Add(ref known, s >> 6);
                    if ((kw & bit) == 0)
                    {
                        kw |= bit;
                        Info[InfoCount++] = s;
                    }
                }
            }
        }

        private void NearRuns(int k, uint m)
        {
            while (m != 0)
            {
                var i = BitOperations.TrailingZeroCount(m);
                var len = BitOperations.TrailingZeroCount(~(m >> i));
                m &= ~(((1u << len) - 1) << i);
                var s = k + i;
                if (s != NearRunEnd)
                {
                    FlushNear();
                    _nearRunStart = s;
                }

                NearRunEnd = s + len;
            }
        }

        private void FarRunsAdd(int k, uint m)
        {
            while (m != 0)
            {
                var i = BitOperations.TrailingZeroCount(m);
                var len = BitOperations.TrailingZeroCount(~(m >> i));
                m &= ~(((1u << len) - 1) << i);
                var s = k + i;
                if (s != FarRunEnd)
                {
                    FlushFar();
                    _farRunStart = s;
                }

                FarRunEnd = s + len;
            }
        }

        /// <summary>Copy the open near run to the output (one block copy for the whole run).</summary>
        public void FlushNear()
        {
            if (NearRunEnd < 0)
                return;
            var n = NearRunEnd - _nearRunStart;
            Records.AsSpan(_nearRunStart * Width, n * Width).CopyTo(Dst.Slice(NearOut * Width));
            NearOut += n;
            NearRunEnd = -1;
        }

        /// <summary>Close the open far run (copied after all near records once the walk is done).</summary>
        public void FlushFar()
        {
            if (FarRunEnd < 0)
                return;
            FarRuns[2 * FarRunCount] = _farRunStart;
            FarRuns[2 * FarRunCount + 1] = FarRunEnd;
            FarRunCount++;
            FarRunEnd = -1;
        }
    }
}
