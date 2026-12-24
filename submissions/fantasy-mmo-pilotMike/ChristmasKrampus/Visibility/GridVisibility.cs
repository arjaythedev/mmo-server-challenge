using System.Numerics;
using System.Runtime.CompilerServices;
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
/// test runs eight candidates at a time (<see cref="Vector256"/>) and yields bit masks. Each hit costs one pass:
/// its 13-byte record is copied with two overlapping 8-byte moves (near hits to the output, far hits to a
/// scratch that follows the near block with one block copy at the end), one known-bit test for INFO and, on
/// stripe ticks, one OR into the seen scratch. (Measured: per-run block copies lost to this because near and far
/// hits interleave at random inside the 3×3 block, so runs average one or two records there.) The LEAVE diff visits only the bitset words that hold known
/// players (a summary bitset at the end of <see cref="ViewerState.Known"/>), so a sparse viewer pays for its few
/// words, not for <c>cap / 64</c>.</para>
/// <para>Output order equals v0 (K1): near records in grid order, then far records in grid order; INFO in grid
/// order; LEAVE in slot order. One instance per worker (it owns the scratch); no allocation per call.</para>
/// </summary>
public sealed unsafe class GridVisibility : IVisibility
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
    private readonly int _bitWords;
    private readonly int _summaryWords;
    private readonly ulong[] _seen;
    private readonly byte[] _far;

    public GridVisibility(World world)
    {
        _world = world;
        _keepR = world.Config.KeepRadius;
        _keepR2 = _keepR * _keepR;
        _bitWords = BitWords(world.Config.SlotCap);
        _summaryWords = (_bitWords + 63) >> 6;
        _seen = new ulong[_bitWords];
        _far = new byte[world.Config.SlotCap * Width];
    }

    /// <summary>
    /// Length of a viewer's <see cref="ViewerState.Known"/> array for a slot cap: one bit per slot
    /// (<see cref="BitWords"/> words), then a summary with one bit per known word that is non-zero, so the
    /// stripe diff visits only the words that hold known players instead of the whole bitset.
    /// </summary>
    public static int Words(int cap)
    {
        var bits = BitWords(cap);
        return bits + ((bits + 63) >> 6);
    }

    /// <summary>Words of the per-slot part of <see cref="ViewerState.Known"/>.</summary>
    public static int BitWords(int cap) => (cap + 63) >> 6;

    public int Build(int viewerSlot, uint tick, Span<byte> dst, ref ViewerState vs)
    {
        var players = _world.Players;
        var grid = _world.Grid;
        var known = vs.Known;
        var stripe = (tick & 3) == (players.Id[viewerSlot] & 3);
        if (known.Length < _bitWords + _summaryWords || vs.InfoSlots.Length < grid.Live
            || dst.Length < grid.Live * Width)
            throw new ArgumentException("visibility buffers smaller than the slot cap");

        int nearOut, farOut;
        fixed (byte* pd = dst)
        fixed (byte* pf = _far)
        fixed (byte* rec = grid.Records)
        fixed (int* order = grid.Order)
        fixed (ulong* pk = known)
        fixed (ulong* ps = _seen)
        fixed (int* info = vs.InfoSlots)
        fixed (float* gx = grid.X)
        fixed (float* gy = grid.Y)
        fixed (int* starts = grid.CellStart)
        {
            var w = new Walk
            {
                NearDst = pd,
                FarDst = pf,
                Records = rec,
                Order = order,
                Known = pk,
                Summary = pk + _bitWords,
                Seen = ps,
                Info = info,
                InfoCount = vs.InfoCount,
                Self = grid.PosOfSlot[viewerSlot],
                Gx = gx,
                Gy = gy,
                Sx = players.X[viewerSlot],
                Sy = players.Y[viewerSlot],
                KeepR2 = _keepR2,
            };

            if (stripe)
                w.Window(starts, _keepR, true);
            else
                w.Window(starts, NearR, false);
            nearOut = w.NearOut;
            farOut = w.FarOut;
            vs.InfoCount = w.InfoCount;
            if (farOut > 0)
                Buffer.MemoryCopy(pf, pd + nearOut * Width, (long)(dst.Length - nearOut * Width), (long)farOut * Width);
        }

        if (stripe)
            Leaves(known, ref vs, players);

        vs.NearCount = nearOut;
        return (nearOut + farOut) * Width;
    }

    /// <summary>
    /// The stripe diff (H2): every known slot not seen (kept) this stripe gets LEAVE and loses its bit. Only the
    /// words flagged in the summary are visited; every seen bit lies in such a word (a hit is always known), so
    /// clearing <c>seen</c> on those words leaves the scratch all zero for the next viewer.
    /// </summary>
    private void Leaves(ulong[] known, ref ViewerState vs, PlayerTable players)
    {
        var seen = _seen;
        var bitWords = _bitWords;
        var ids = players.Id;
        for (var sw = 0; sw < _summaryWords; sw++)
        {
            var sum = known[bitWords + sw];
            while (sum != 0)
            {
                var sb = BitOperations.TrailingZeroCount(sum);
                sum &= sum - 1;
                var w = (sw << 6) + sb;
                var kw = known[w];
                var gone = kw & ~seen[w];
                seen[w] = 0;
                if (gone == 0)
                    continue;
                kw &= ~gone;
                known[w] = kw;
                if (kw == 0)
                    known[bitWords + sw] &= ~(1UL << sb);
                while (gone != 0)
                {
                    var bit = BitOperations.TrailingZeroCount(gone);
                    gone &= gone - 1;
                    vs.LeaveIds[vs.LeaveCount++] = ids[(w << 6) + bit];
                }
            }
        }
    }

    /// <summary>One viewer's walk over pinned tables: output cursors and bitsets.</summary>
    private ref struct Walk
    {
        public byte* NearDst;
        public byte* FarDst;
        public byte* Records;
        public int* Order;
        public ulong* Known;
        public ulong* Summary;
        public ulong* Seen;
        public int* Info;
        public int InfoCount;
        public int Self;
        public float* Gx;
        public float* Gy;
        public float Sx;
        public float Sy;
        public float KeepR2;
        public int NearOut;
        public int FarOut;

        /// <summary>Walk the cell rows that can hold a player within <paramref name="reach"/> units, each trimmed to the circle.</summary>
        public void Window(int* starts, float reach, bool stripe)
        {
            var sx = Sx;
            var sy = Sy;
            var r = reach + Margin;
            var rr = r * r;
            var r0 = GridIndex.CellOf(sy - r);
            var r1 = GridIndex.CellOf(sy + r);
            for (var row = r0; row <= r1; row++)
            {
                var top = row * GridIndex.CellSize;
                var dy = MathF.Max(0f, MathF.Max(top - sy, sy - (top + GridIndex.CellSize)) - Margin);
                var h2 = rr - dy * dy;
                if (h2 < 0f)
                    continue;
                var hw = MathF.Sqrt(h2) + Margin;
                var a = starts[row * GridIndex.Size + GridIndex.CellOf(sx - hw)];
                var b = starts[row * GridIndex.Size + GridIndex.CellOf(sx + hw) + 1];
                if (a >= b)
                    continue;
                if (stripe)
                    StripeRange(a, b);
                else
                    NearRange(a, b);
            }
        }

        // The hit loops keep every cursor and table pointer in locals and write the cursors back once per row:
        // fields of this ref struct would be reloaded and stored per hit (the JIT cannot rule out aliasing with
        // the record stores), which chains every hit on a store-forward.

        private void NearRange(int a, int b)
        {
            var sx = Sx;
            var sy = Sy;
            var gx = Gx;
            var gy = Gy;
            var rec = Records;
            var order = Order;
            var known = Known;
            var outp = NearDst + NearOut * Width;
            var info = Info;
            var infoCount = InfoCount;
            var self = Self;
            var vsx = Vector256.Create(sx);
            var vsy = Vector256.Create(sy);
            var vNear = Vector256.Create(NearR2);
            var k = a;
            while (k < b)
            {
                uint m;
                if (k + 8 <= b)
                {
                    var dx = Vector256.Load(gx + k) - vsx;
                    var dy = Vector256.Load(gy + k) - vsy;
                    m = Vector256.LessThanOrEqual(dx * dx + dy * dy, vNear).ExtractMostSignificantBits();
                }
                else
                {
                    m = 0;
                    for (var i = 0; k + i < b; i++)
                    {
                        var dx = gx[k + i] - sx;
                        var dy = gy[k + i] - sy;
                        if (dx * dx + dy * dy <= NearR2)
                            m |= 1u << i;
                    }
                }

                if ((uint)(self - k) < 8u)
                    m &= ~(1u << (self - k));
                while (m != 0)
                {
                    var pos = k + BitOperations.TrailingZeroCount(m);
                    m &= m - 1;
                    Copy13(outp, rec + pos * Width);
                    outp += Width;
                    var s = order[pos];
                    var wi = s >> 6;
                    var bit = 1UL << s;
                    if ((known[wi] & bit) == 0)
                    {
                        known[wi] |= bit;
                        Summary[wi >> 6] |= 1UL << wi;
                        info[infoCount++] = s;
                    }
                }

                k += 8;
            }

            NearOut = (int)((outp - NearDst) / Width);
            InfoCount = infoCount;
        }

        private void StripeRange(int a, int b)
        {
            var sx = Sx;
            var sy = Sy;
            var gx = Gx;
            var gy = Gy;
            var rec = Records;
            var order = Order;
            var known = Known;
            var seen = Seen;
            var nearP = NearDst + NearOut * Width;
            var farP = FarDst + FarOut * Width;
            var info = Info;
            var infoCount = InfoCount;
            var self = Self;
            var keepR2 = KeepR2;
            var vsx = Vector256.Create(sx);
            var vsy = Vector256.Create(sy);
            var vNear = Vector256.Create(NearR2);
            var vEnter = Vector256.Create(EnterR2);
            var vKeep = Vector256.Create(keepR2);
            var k = a;
            while (k < b)
            {
                uint near, enter, keep;
                if (k + 8 <= b)
                {
                    var dx = Vector256.Load(gx + k) - vsx;
                    var dy = Vector256.Load(gy + k) - vsy;
                    var d2 = dx * dx + dy * dy;
                    keep = Vector256.LessThanOrEqual(d2, vKeep).ExtractMostSignificantBits();
                    if (keep == 0)
                    {
                        k += 8;
                        continue;
                    }

                    near = Vector256.LessThanOrEqual(d2, vNear).ExtractMostSignificantBits();
                    enter = Vector256.LessThanOrEqual(d2, vEnter).ExtractMostSignificantBits();
                }
                else
                {
                    near = enter = keep = 0;
                    for (var i = 0; k + i < b; i++)
                    {
                        var dx = gx[k + i] - sx;
                        var dy = gy[k + i] - sy;
                        var d2 = dx * dx + dy * dy;
                        if (d2 <= keepR2)
                            keep |= 1u << i;
                        if (d2 <= EnterR2)
                            enter |= 1u << i;
                        if (d2 <= NearR2)
                            near |= 1u << i;
                    }
                }

                // Keep band (enter < d <= keep): a hit only if already known (hysteresis).
                var hits = enter;
                var band = keep & ~enter;
                while (band != 0)
                {
                    var i = BitOperations.TrailingZeroCount(band);
                    band &= band - 1;
                    var s = order[k + i];
                    if ((known[s >> 6] & (1UL << s)) != 0)
                        hits |= 1u << i;
                }

                if ((uint)(self - k) < 8u)
                    hits &= ~(1u << (self - k));
                while (hits != 0)
                {
                    var i = BitOperations.TrailingZeroCount(hits);
                    hits &= hits - 1;
                    var pos = k + i;
                    // Branch-free choice of the near or far cursor (near and far hits interleave at random).
                    var isNear = (nint)((near >> i) & 1);
                    var d = farP + ((nearP - farP) & -isNear);
                    Copy13(d, rec + pos * Width);
                    nearP += Width * isNear;
                    farP += Width * (isNear ^ 1);
                    var s = order[pos];
                    var wi = s >> 6;
                    var bit = 1UL << s;
                    seen[wi] |= bit;
                    if ((known[wi] & bit) == 0)
                    {
                        known[wi] |= bit;
                        Summary[wi >> 6] |= 1UL << wi;
                        info[infoCount++] = s;
                    }
                }

                k += 8;
            }

            NearOut = (int)((nearP - NearDst) / Width);
            FarOut = (int)((farP - FarDst) / Width);
            InfoCount = infoCount;
        }

        /// <summary>Copy one 13-byte record with two overlapping 8-byte moves (never touches a byte outside it).</summary>
        [MethodImpl(MethodImplOptions.AggressiveInlining)]
        private static void Copy13(byte* d, byte* s)
        {
            Unsafe.WriteUnaligned(d, Unsafe.ReadUnaligned<ulong>(s));
            Unsafe.WriteUnaligned(d + 5, Unsafe.ReadUnaligned<ulong>(s + 5));
        }
    }
}
