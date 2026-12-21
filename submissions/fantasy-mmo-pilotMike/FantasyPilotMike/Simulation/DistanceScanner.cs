using System.Numerics;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Runtime.Intrinsics;
using System.Runtime.Intrinsics.X86;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.World;

namespace FantasyPilotMike.Simulation;

/// <summary>
/// Cell distance test for interest. One kernel is chosen when the scanner is created:
/// AVX-512, then AVX2, then SSE, then scalar. The walk itself (keep-mask, then the
/// passing lanes in index order, then a scalar tail) is shared. Each kernel is only
/// the lane math, because the intrinsics are different widths.
/// Multiply and add stay separate, not fused, so a distance on the radius matches
/// the scalar <c>d2 &gt; limit</c> check.
/// </summary>
internal abstract class DistanceScanner
{
    internal const int MaxWidth = 16;

    internal static DistanceScanner Create()
    {
        if (Avx512Distance.IsSupported)
            return new DistanceScanner<Avx512Distance>();
        if (Avx2Distance.IsSupported)
            return new DistanceScanner<Avx2Distance>();
        if (SseDistance.IsSupported)
            return new DistanceScanner<SseDistance>();
        return new DistanceScanner<ScalarDistance>();
    }

    internal abstract void ScanNear(
        InterestView view,
        World world,
        int selfSlot,
        SessionRow session,
        PortScratch scratch,
        int gen,
        bool copyIds,
        bool steady);

    internal abstract void CollectKeep(
        World world,
        int selfSlot,
        float sx,
        float sy,
        PortScratch scratch,
        SessionRow session);

    internal abstract void CollectKeepLegacy(
        World world,
        int selfSlot,
        float sx,
        float sy,
        PortScratch scratch,
        SessionRow session);

    /// <summary>Indices whose squared distance is not past <paramref name="limitR2"/>, in order.</summary>
    internal abstract void Collect(
        float[] xs,
        float[] ys,
        int start,
        int end,
        float sx,
        float sy,
        float limitR2,
        List<int> hits,
        List<float> distances);
}

internal interface IDistanceKernel
{
    static abstract bool IsSupported { get; }
    static abstract int Width { get; }

    /// <summary>
    /// Squared distance for <see cref="Width"/> lanes at <paramref name="x"/> and <paramref name="y"/>.
    /// Bit <c>i</c> is set when lane <c>i</c> is still inside the limit, including NaN
    /// (the same lanes scalar <c>d2 &gt; limitR2</c> would keep).
    /// </summary>
    static abstract ulong InsideMask(ref float x, ref float y, float sx, float sy, float limitR2, ref float d2);

    /// <summary>
    /// One stripe keep block: the same squared distances classified into the keep,
    /// enter, near, stamp-band, and core masks. Keep and enter keep NaN lanes (scalar
    /// <c>d2 &gt; limit</c> is false for NaN); the ordered band masks reject NaN.
    /// </summary>
    static abstract void KeepMasks(
        ref float x,
        ref float y,
        float sx,
        float sy,
        float keepR2,
        float nearR2,
        float stampR2,
        float coreR2,
        out ulong keep,
        out ulong near,
        out ulong stamp,
        out ulong core);
}

internal readonly struct ScalarDistance : IDistanceKernel
{
    public static bool IsSupported => true;
    public static int Width => 1;

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    public static ulong InsideMask(ref float x, ref float y, float sx, float sy, float limitR2, ref float d2)
    {
        var dx = x - sx;
        var dy = y - sy;
        var dist = dx * dx + dy * dy;
        d2 = dist;
        return dist > limitR2 ? 0ul : 1ul;
    }

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    public static void KeepMasks(
        ref float x,
        ref float y,
        float sx,
        float sy,
        float keepR2,
        float nearR2,
        float stampR2,
        float coreR2,
        out ulong keep,
        out ulong near,
        out ulong stamp,
        out ulong core)
    {
        var dx = x - sx;
        var dy = y - sy;
        var d2 = dx * dx + dy * dy;
        keep = d2 > keepR2 ? 0ul : 1ul;
        near = d2 <= nearR2 ? 1ul : 0ul;
        stamp = d2 <= stampR2 ? 1ul : 0ul;
        core = d2 <= coreR2 ? 1ul : 0ul;
    }
}

internal readonly struct SseDistance : IDistanceKernel
{
    public static bool IsSupported => Sse.IsSupported;
    public static int Width => Vector128<float>.Count;

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    public static ulong InsideMask(ref float x, ref float y, float sx, float sy, float limitR2, ref float d2)
    {
        var dx = Sse.Subtract(Vector128.LoadUnsafe(ref x), Vector128.Create(sx));
        var dy = Sse.Subtract(Vector128.LoadUnsafe(ref y), Vector128.Create(sy));
        var dist = Sse.Add(Sse.Multiply(dx, dx), Sse.Multiply(dy, dy));
        dist.StoreUnsafe(ref d2);
        var outside = Sse.CompareGreaterThan(dist, Vector128.Create(limitR2));
        var outsideBits = (ulong)Vector128.ExtractMostSignificantBits(outside);
        return (~outsideBits) & ((1ul << Vector128<float>.Count) - 1);
    }

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    public static void KeepMasks(
        ref float x,
        ref float y,
        float sx,
        float sy,
        float keepR2,
        float nearR2,
        float stampR2,
        float coreR2,
        out ulong keep,
        out ulong near,
        out ulong stamp,
        out ulong core)
    {
        var dx = Sse.Subtract(Vector128.LoadUnsafe(ref x), Vector128.Create(sx));
        var dy = Sse.Subtract(Vector128.LoadUnsafe(ref y), Vector128.Create(sy));
        var dist = Sse.Add(Sse.Multiply(dx, dx), Sse.Multiply(dy, dy));
        var all = (1ul << Vector128<float>.Count) - 1;
        keep = (~(ulong)Vector128.ExtractMostSignificantBits(Sse.CompareGreaterThan(dist, Vector128.Create(keepR2)))) & all;
        near = (ulong)Vector128.ExtractMostSignificantBits(Sse.CompareLessThanOrEqual(dist, Vector128.Create(nearR2)));
        stamp = (ulong)Vector128.ExtractMostSignificantBits(Sse.CompareLessThanOrEqual(dist, Vector128.Create(stampR2)));
        core = (ulong)Vector128.ExtractMostSignificantBits(Sse.CompareLessThanOrEqual(dist, Vector128.Create(coreR2)));
    }
}

internal readonly struct Avx2Distance : IDistanceKernel
{
    public static bool IsSupported => Avx2.IsSupported;
    public static int Width => Vector256<float>.Count;

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    public static ulong InsideMask(ref float x, ref float y, float sx, float sy, float limitR2, ref float d2)
    {
        var dx = Avx.Subtract(Vector256.LoadUnsafe(ref x), Vector256.Create(sx));
        var dy = Avx.Subtract(Vector256.LoadUnsafe(ref y), Vector256.Create(sy));
        var dist = Avx.Add(Avx.Multiply(dx, dx), Avx.Multiply(dy, dy));
        dist.StoreUnsafe(ref d2);
        var outside = Avx.CompareGreaterThan(dist, Vector256.Create(limitR2));
        var outsideBits = (ulong)Vector256.ExtractMostSignificantBits(outside);
        return (~outsideBits) & ((1ul << Vector256<float>.Count) - 1);
    }

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    public static void KeepMasks(
        ref float x,
        ref float y,
        float sx,
        float sy,
        float keepR2,
        float nearR2,
        float stampR2,
        float coreR2,
        out ulong keep,
        out ulong near,
        out ulong stamp,
        out ulong core)
    {
        var dx = Avx.Subtract(Vector256.LoadUnsafe(ref x), Vector256.Create(sx));
        var dy = Avx.Subtract(Vector256.LoadUnsafe(ref y), Vector256.Create(sy));
        var dist = Avx.Add(Avx.Multiply(dx, dx), Avx.Multiply(dy, dy));
        var all = (1ul << Vector256<float>.Count) - 1;
        keep = (~(ulong)Vector256.ExtractMostSignificantBits(Avx.CompareGreaterThan(dist, Vector256.Create(keepR2)))) & all;
        near = (ulong)Vector256.ExtractMostSignificantBits(Avx.CompareLessThanOrEqual(dist, Vector256.Create(nearR2)));
        stamp = (ulong)Vector256.ExtractMostSignificantBits(Avx.CompareLessThanOrEqual(dist, Vector256.Create(stampR2)));
        core = (ulong)Vector256.ExtractMostSignificantBits(Avx.CompareLessThanOrEqual(dist, Vector256.Create(coreR2)));
    }
}

internal readonly struct Avx512Distance : IDistanceKernel
{
    public static bool IsSupported => Avx512F.IsSupported;
    public static int Width => Vector512<float>.Count;

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    public static ulong InsideMask(ref float x, ref float y, float sx, float sy, float limitR2, ref float d2)
    {
        var dx = Avx512F.Subtract(Vector512.LoadUnsafe(ref x), Vector512.Create(sx));
        var dy = Avx512F.Subtract(Vector512.LoadUnsafe(ref y), Vector512.Create(sy));
        var dist = Avx512F.Add(Avx512F.Multiply(dx, dx), Avx512F.Multiply(dy, dy));
        dist.StoreUnsafe(ref d2);
        var outside = Avx512F.CompareGreaterThan(dist, Vector512.Create(limitR2));
        var outsideBits = Vector512.ExtractMostSignificantBits(outside);
        return (~outsideBits) & ((1ul << Vector512<float>.Count) - 1);
    }

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    public static void KeepMasks(
        ref float x,
        ref float y,
        float sx,
        float sy,
        float keepR2,
        float nearR2,
        float stampR2,
        float coreR2,
        out ulong keep,
        out ulong near,
        out ulong stamp,
        out ulong core)
    {
        var dx = Avx512F.Subtract(Vector512.LoadUnsafe(ref x), Vector512.Create(sx));
        var dy = Avx512F.Subtract(Vector512.LoadUnsafe(ref y), Vector512.Create(sy));
        var dist = Avx512F.Add(Avx512F.Multiply(dx, dx), Avx512F.Multiply(dy, dy));
        var all = (1ul << Vector512<float>.Count) - 1;
        keep = (~Vector512.ExtractMostSignificantBits(Avx512F.CompareGreaterThan(dist, Vector512.Create(keepR2)))) & all;
        near = Vector512.ExtractMostSignificantBits(Avx512F.CompareLessThanOrEqual(dist, Vector512.Create(nearR2)));
        stamp = Vector512.ExtractMostSignificantBits(Avx512F.CompareLessThanOrEqual(dist, Vector512.Create(stampR2)));
        core = Vector512.ExtractMostSignificantBits(Avx512F.CompareLessThanOrEqual(dist, Vector512.Create(coreR2)));
    }
}

internal sealed class DistanceScanner<TKernel> : DistanceScanner
    where TKernel : struct, IDistanceKernel
{
    static DistanceScanner()
    {
        if ((uint)TKernel.Width - 1 >= (uint)MaxWidth)
            throw new InvalidOperationException($"Distance kernel width {TKernel.Width} is outside 1..{MaxWidth}.");
    }

    internal override void ScanNear(
        InterestView view,
        World world,
        int selfSlot,
        SessionRow session,
        PortScratch scratch,
        int gen,
        bool copyIds,
        bool steady)
    {
        var sx = world.Soa.X[selfSlot];
        var sy = world.Soa.Y[selfSlot];
        var window = SpatialGrid.NearWindow(sx, sy);
        if (steady)
        {
            ScanNearSteady(world, window, sx, sy, session, world.Spatial.GridPos[selfSlot]);
            return;
        }

        if (!copyIds)
        {
            ScanNearBanded(world, window, sx, sy, session, scratch, gen, world.Spatial.GridPos[selfSlot]);
            return;
        }

        Span<float> dist = stackalloc float[MaxWidth];
        var gridHit = new NearHit
        {
            View = view,
            World = world,
            Session = session,
            Scratch = scratch,
            Gen = gen,
            CopyIds = copyIds,
            SelfSlot = selfSlot,
            Scan = session.VisibleScratch,
        };
        ScanWindow(world, window, sx, sy, InterestView.NearR2, dist, ref gridHit);
    }

    private const float NearPruneSlack = 0.05f;

    /// <summary>
    /// Steady near scan: cull rows and columns to the 50-unit disc, then append near
    /// grid positions in bulk against a local state count (capacity reserved per cell).
    /// </summary>
    private void ScanNearSteady(
        World world,
        SpatialGrid.CellWindow window,
        float sx,
        float sy,
        SessionRow session,
        int selfIndex)
    {
        ref var xs0 = ref MemoryMarshal.GetArrayDataReference(world.Soa.GridX);
        ref var ys0 = ref MemoryMarshal.GetArrayDataReference(world.Soa.GridY);
        var cellStart = world.Spatial.CellStart;
        var cellCounts = world.Spatial.CellCounts;
        ref var start0 = ref MemoryMarshal.GetArrayDataReference(cellStart);
        ref var count0 = ref MemoryMarshal.GetArrayDataReference(cellCounts);
        var limitR2 = InterestView.NearR2;
        var width = TKernel.Width;
        Span<float> dist = stackalloc float[MaxWidth];
        var grid = session.StateGrid;
        var n = session.StateCount;
        for (var r = window.R0; r <= window.R1; r++)
        {
            var top = r * SpatialGrid.CellSize;
            var bot = top + SpatialGrid.CellSize;
            var rowDy = sy < top ? top - sy : sy > bot ? sy - bot : 0f;
            if (rowDy > ProtocolConstants.NearRadius + NearPruneSlack)
                continue;
            var rem = limitR2 - rowDy * rowDy;
            var half = MathF.Sqrt(MathF.Max(0f, rem)) + NearPruneSlack;
            var c0 = Math.Max(window.C0, SpatialGrid.CellOf(sx - half));
            var c1 = Math.Min(window.C1, SpatialGrid.CellOf(sx + half));
            var rowBase = r * SpatialGrid.GridSize;
            for (var c = c0; c <= c1; c++)
            {
                var cell = rowBase + c;
                var count = Unsafe.Add(ref count0, cell);
                if (count == 0)
                    continue;
                if (n + count > grid.Length)
                {
                    session.StateCount = n;
                    InterestView.EnsureStateGridCapacity(session, n + count);
                    grid = session.StateGrid;
                }

                var start = Unsafe.Add(ref start0, cell);
                var end = start + count;
                var k = start;
                var last = end - width;
                for (; k <= last; k += width)
                {
                    var bits = TKernel.InsideMask(
                        ref Unsafe.Add(ref xs0, k),
                        ref Unsafe.Add(ref ys0, k),
                        sx,
                        sy,
                        limitR2,
                        ref dist[0]);
                    var selfRel = selfIndex - k;
                    if ((uint)selfRel < (uint)width)
                        bits &= ~(1UL << selfRel);
                    while (bits != 0)
                    {
                        var lane = BitOperations.TrailingZeroCount(bits);
                        bits &= bits - 1;
                        grid[n++] = (ushort)(k + lane);
                    }
                }

                for (; k < end; k++)
                {
                    if (k == selfIndex)
                        continue;
                    var dx = Unsafe.Add(ref xs0, k) - sx;
                    var dy = Unsafe.Add(ref ys0, k) - sy;
                    if (dx * dx + dy * dy > limitR2)
                        continue;
                    grid[n++] = (ushort)k;
                }
            }
        }

        session.StateCount = n;
    }

    /// <summary>
    /// Banded near scan: same disc cull and bulk state append as the steady scan, plus
    /// the generation tag and INFO check the banded turn needs.
    /// </summary>
    private void ScanNearBanded(
        World world,
        SpatialGrid.CellWindow window,
        float sx,
        float sy,
        SessionRow session,
        PortScratch scratch,
        int gen,
        int selfIndex)
    {
        ref var xs0 = ref MemoryMarshal.GetArrayDataReference(world.Soa.GridX);
        ref var ys0 = ref MemoryMarshal.GetArrayDataReference(world.Soa.GridY);
        ref var narrow0 = ref MemoryMarshal.GetArrayDataReference(world.Soa.GridNarrow);
        var cellStart = world.Spatial.CellStart;
        var cellCounts = world.Spatial.CellCounts;
        ref var start0 = ref MemoryMarshal.GetArrayDataReference(cellStart);
        ref var count0 = ref MemoryMarshal.GetArrayDataReference(cellCounts);
        var limitR2 = InterestView.NearR2;
        var width = TKernel.Width;
        Span<float> dist = stackalloc float[MaxWidth];
        var stamp = scratch.Stamp;
        ref var stamp0 = ref MemoryMarshal.GetArrayDataReference(stamp);
        var oldTag = (byte)gen;
        var newTag = (byte)(gen + 1);
        var info = session.PendingInfoIds;
        var grid = session.StateGrid;
        var n = session.StateCount;
        for (var r = window.R0; r <= window.R1; r++)
        {
            var top = r * SpatialGrid.CellSize;
            var bot = top + SpatialGrid.CellSize;
            var rowDy = sy < top ? top - sy : sy > bot ? sy - bot : 0f;
            if (rowDy > ProtocolConstants.NearRadius + NearPruneSlack)
                continue;
            var rem = limitR2 - rowDy * rowDy;
            var half = MathF.Sqrt(MathF.Max(0f, rem)) + NearPruneSlack;
            var c0 = Math.Max(window.C0, SpatialGrid.CellOf(sx - half));
            var c1 = Math.Min(window.C1, SpatialGrid.CellOf(sx + half));
            var rowBase = r * SpatialGrid.GridSize;
            for (var c = c0; c <= c1; c++)
            {
                var cell = rowBase + c;
                var count = Unsafe.Add(ref count0, cell);
                if (count == 0)
                    continue;
                if (n + count > grid.Length)
                {
                    session.StateCount = n;
                    InterestView.EnsureStateGridCapacity(session, n + count);
                    grid = session.StateGrid;
                }

                var start = Unsafe.Add(ref start0, cell);
                var end = start + count;
                var k = start;
                var last = end - width;
                for (; k <= last; k += width)
                {
                    var bits = TKernel.InsideMask(
                        ref Unsafe.Add(ref xs0, k),
                        ref Unsafe.Add(ref ys0, k),
                        sx,
                        sy,
                        limitR2,
                        ref dist[0]);
                    var selfRel = selfIndex - k;
                    if ((uint)selfRel < (uint)width)
                        bits &= ~(1UL << selfRel);
                    while (bits != 0)
                    {
                        var lane = BitOperations.TrailingZeroCount(bits);
                        bits &= bits - 1;
                        var atIndex = k + lane;
                        var narrow = Unsafe.Add(ref narrow0, atIndex);
                        if (Unsafe.Add(ref stamp0, narrow) != oldTag)
                            info.Add(narrow);
                        Unsafe.Add(ref stamp0, narrow) = newTag;
                        grid[n++] = (ushort)atIndex;
                    }
                }

                for (; k < end; k++)
                {
                    if (k == selfIndex)
                        continue;
                    var dx = Unsafe.Add(ref xs0, k) - sx;
                    var dy = Unsafe.Add(ref ys0, k) - sy;
                    if (dx * dx + dy * dy > limitR2)
                        continue;
                    var narrow = Unsafe.Add(ref narrow0, k);
                    if (Unsafe.Add(ref stamp0, narrow) != oldTag)
                        info.Add(narrow);
                    Unsafe.Add(ref stamp0, narrow) = newTag;
                    grid[n++] = (ushort)k;
                }
            }
        }

        session.StateCount = n;
    }

    private void ScanWindow<THit>(
        World world,
        SpatialGrid.CellWindow window,
        float sx,
        float sy,
        float limitR2,
        Span<float> dist,
        ref THit hit)
        where THit : struct, ILaneHit
    {
        for (var r = window.R0; r <= window.R1; r++)
        {
            var top = r * SpatialGrid.CellSize;
            var bot = top + SpatialGrid.CellSize;
            var rowDy = sy < top ? top - sy : sy > bot ? sy - bot : 0f;
            if (rowDy > ProtocolConstants.NearRadius + NearPruneSlack)
                continue;
            var rem = limitR2 - rowDy * rowDy;
            var half = MathF.Sqrt(MathF.Max(0f, rem)) + NearPruneSlack;
            var c0 = Math.Max(window.C0, SpatialGrid.CellOf(sx - half));
            var c1 = Math.Min(window.C1, SpatialGrid.CellOf(sx + half));
            var rowBase = r * SpatialGrid.GridSize;
            for (var c = c0; c <= c1; c++)
            {
                var cell = rowBase + c;
                var start = world.Spatial.CellStart[cell];
                var end = start + world.Spatial.CellCounts[cell];
                Walk(world.Soa.GridX, world.Soa.GridY, start, end, sx, sy, limitR2, dist, ref hit);
            }
        }
    }

    internal override void CollectKeep(
        World world,
        int selfSlot,
        float sx,
        float sy,
        PortScratch scratch,
        SessionRow session)
    {
        EnsureBandStage(scratch, world.Sessions.Count);
        var stride = scratch.BandStride;
        var stage = scratch.BandStage;
        ref var stage0 = ref MemoryMarshal.GetArrayDataReference(stage);
        var stampBase = stride;
        var middleBase = stride * 2;
        var edgeBase = stride * 3;
        var cNear = 0;
        var cStamp = 0;
        var cMiddle = 0;
        var cEdge = 0;
        var seen = scratch.SeenBits;
        ref var seen0 = ref MemoryMarshal.GetArrayDataReference(seen);
        ref var narrow0 = ref MemoryMarshal.GetArrayDataReference(world.Soa.GridNarrow);
        ref var xs0 = ref MemoryMarshal.GetArrayDataReference(world.Soa.GridX);
        ref var ys0 = ref MemoryMarshal.GetArrayDataReference(world.Soa.GridY);
        var cellStart = world.Spatial.CellStart;
        var cellCounts = world.Spatial.CellCounts;
        ref var start0 = ref MemoryMarshal.GetArrayDataReference(cellStart);
        ref var count0 = ref MemoryMarshal.GetArrayDataReference(cellCounts);
        var selfIndex = world.Spatial.GridPos[selfSlot];
        var info = session.PendingInfoIds;
        var window = SpatialGrid.Window(sx, sy);
        const float pruneSlack = 0.05f;
        var keepR2 = InterestView.KeepR2;
        var enterR2 = InterestView.EnterR2;
        var nearR2 = InterestView.NearR2;
        var stampR2 = InterestView.StampR2;
        var coreR2 = InterestView.CoreR2;
        var width = TKernel.Width;
        for (var r = window.R0; r <= window.R1; r++)
        {
            var top = r * SpatialGrid.CellSize;
            var bot = top + SpatialGrid.CellSize;
            var rowDy = sy < top ? top - sy : sy > bot ? sy - bot : 0f;
            if (rowDy > ProtocolConstants.KeepRadius + pruneSlack)
                continue;
            var rem = keepR2 - rowDy * rowDy;
            var half = MathF.Sqrt(MathF.Max(0f, rem)) + pruneSlack;
            var c0 = Math.Max(window.C0, SpatialGrid.CellOf(sx - half));
            var c1 = Math.Min(window.C1, SpatialGrid.CellOf(sx + half));
            var rowBase = r * SpatialGrid.GridSize;
            for (var c = c0; c <= c1; c++)
            {
                var cell = rowBase + c;
                var count = Unsafe.Add(ref count0, cell);
                if (count == 0)
                    continue;
                var start = Unsafe.Add(ref start0, cell);
                var end = start + count;
                var k = start;
                var last = end - width;
                for (; k <= last; k += width)
                {
                    TKernel.KeepMasks(
                        ref Unsafe.Add(ref xs0, k),
                        ref Unsafe.Add(ref ys0, k),
                        sx,
                        sy,
                        keepR2,
                        nearR2,
                        stampR2,
                        coreR2,
                        out var keepMask,
                        out var nearMask,
                        out var stampMask,
                        out var coreMask);
                    if (keepMask == 0)
                        continue;
                    var selfRel = selfIndex - k;
                    if ((uint)selfRel < (uint)width)
                        keepMask &= ~(1UL << selfRel);
                    var accepted = keepMask;
                    var bits = keepMask;
                    while (bits != 0)
                    {
                        var lane = BitOperations.TrailingZeroCount(bits);
                        bits &= bits - 1;
                        var index = k + lane;
                        var narrow = Unsafe.Add(ref narrow0, index);
                        var word = narrow >> 6;
                        var bit = 1UL << (narrow & 63);
                        ref var wordRef = ref Unsafe.Add(ref seen0, word);
                        var seenWord = wordRef;
                        if ((seenWord & bit) == 0)
                        {
                            // New id: only inside the 150 enter radius (NaN enters, as scalar).
                            var dx = Unsafe.Add(ref xs0, index) - sx;
                            var dy = Unsafe.Add(ref ys0, index) - sy;
                            if (dx * dx + dy * dy > enterR2)
                            {
                                accepted &= ~(1UL << lane);
                                continue;
                            }
                            info.Add(narrow);
                        }
                        else
                        {
                            wordRef = seenWord & ~bit;
                        }
                    }

                    if (accepted == 0)
                        continue;
                    var bandBits = accepted & nearMask;
                    while (bandBits != 0)
                    {
                        var lane = BitOperations.TrailingZeroCount(bandBits);
                        bandBits &= bandBits - 1;
                        Unsafe.Add(ref stage0, cNear++) = (ushort)(k + lane);
                    }

                    bandBits = accepted & (stampMask & ~nearMask);
                    while (bandBits != 0)
                    {
                        var lane = BitOperations.TrailingZeroCount(bandBits);
                        bandBits &= bandBits - 1;
                        Unsafe.Add(ref stage0, stampBase + cStamp++) = (ushort)(k + lane);
                    }

                    bandBits = accepted & (coreMask & ~stampMask);
                    while (bandBits != 0)
                    {
                        var lane = BitOperations.TrailingZeroCount(bandBits);
                        bandBits &= bandBits - 1;
                        Unsafe.Add(ref stage0, middleBase + cMiddle++) = (ushort)(k + lane);
                    }

                    bandBits = accepted & ~coreMask;
                    while (bandBits != 0)
                    {
                        var lane = BitOperations.TrailingZeroCount(bandBits);
                        bandBits &= bandBits - 1;
                        Unsafe.Add(ref stage0, edgeBase + cEdge++) = (ushort)(k + lane);
                    }
                }

                for (; k < end; k++)
                {
                    var dx = Unsafe.Add(ref xs0, k) - sx;
                    var dy = Unsafe.Add(ref ys0, k) - sy;
                    var d2 = dx * dx + dy * dy;
                    if (d2 > keepR2 || k == selfIndex)
                        continue;
                    var narrow = Unsafe.Add(ref narrow0, k);
                    var word = narrow >> 6;
                    var bit = 1UL << (narrow & 63);
                    ref var wordRef = ref Unsafe.Add(ref seen0, word);
                    var seenWord = wordRef;
                    if ((seenWord & bit) == 0)
                    {
                        if (d2 > enterR2)
                            continue;
                        info.Add(narrow);
                    }
                    else
                    {
                        wordRef = seenWord & ~bit;
                    }

                    if (d2 <= nearR2)
                        Unsafe.Add(ref stage0, cNear++) = (ushort)k;
                    else if (d2 <= stampR2)
                        Unsafe.Add(ref stage0, stampBase + cStamp++) = (ushort)k;
                    else if (d2 <= coreR2)
                        Unsafe.Add(ref stage0, middleBase + cMiddle++) = (ushort)k;
                    else
                        Unsafe.Add(ref stage0, edgeBase + cEdge++) = (ushort)k;
                }
            }
        }

        scratch.BandNearCount = cNear;
        scratch.BandStampCount = cStamp;
        scratch.BandMiddleCount = cMiddle;
        scratch.BandEdgeCount = cEdge;
    }

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    private static void EnsureBandStage(PortScratch scratch, int live)
    {
        if (live <= scratch.BandStride)
            return;
        GrowBandStage(scratch, live);
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    private static void GrowBandStage(PortScratch scratch, int live)
    {
        var stride = scratch.BandStride;
        while (stride < live)
            stride *= 2;
        scratch.BandStride = stride;
        scratch.BandStage = new ushort[4 * stride];
    }

    internal override void CollectKeepLegacy(
        World world,
        int selfSlot,
        float sx,
        float sy,
        PortScratch scratch,
        SessionRow session)
    {
        scratch.ResetBands();
        Span<float> dist = stackalloc float[MaxWidth];
        var gridHit = new KeepHit
        {
            World = world,
            SelfSlot = selfSlot,
            Scratch = scratch,
            Session = session,
        };
        CollectKeepWindow(world, sx, sy, dist, ref gridHit);
    }

    private void CollectKeepWindow<THit>(
        World world,
        float sx,
        float sy,
        Span<float> dist,
        ref THit hit)
        where THit : struct, ILaneHit
    {
        var window = SpatialGrid.Window(sx, sy);
        for (var r = window.R0; r <= window.R1; r++)
        {
            var top = r * SpatialGrid.CellSize;
            var bot = top + SpatialGrid.CellSize;
            var rowDy = sy < top ? top - sy : sy > bot ? sy - bot : 0f;
            if (rowDy > ProtocolConstants.KeepRadius)
                continue;
            var half = MathF.Sqrt(MathF.Max(0f, InterestView.KeepR2 - rowDy * rowDy));
            var c0 = Math.Max(window.C0, SpatialGrid.CellOf(sx - half) - 1);
            var c1 = Math.Min(window.C1, SpatialGrid.CellOf(sx + half) + 1);
            for (var c = c0; c <= c1; c++)
            {
                var cell = r * SpatialGrid.GridSize + c;
                var start = world.Spatial.CellStart[cell];
                var end = start + world.Spatial.CellCounts[cell];
                Walk(world.Soa.GridX, world.Soa.GridY, start, end, sx, sy, InterestView.KeepR2, dist, ref hit);
            }
        }
    }

    internal override void Collect(
        float[] xs,
        float[] ys,
        int start,
        int end,
        float sx,
        float sy,
        float limitR2,
        List<int> hits,
        List<float> distances)
    {
        var hit = new IndexHit { Hits = hits, Distances = distances };
        Span<float> dist = stackalloc float[MaxWidth];
        Walk(xs, ys, start, end, sx, sy, limitR2, dist, ref hit);
    }

    private void Walk<THit>(
        float[] xs,
        float[] ys,
        int start,
        int end,
        float sx,
        float sy,
        float limitR2,
        Span<float> dist,
        ref THit hit)
        where THit : struct, ILaneHit
    {
        var width = TKernel.Width;
        var k = start;
        var last = end - width;
        for (; k <= last; k += width)
        {
            var bits = TKernel.InsideMask(ref xs[k], ref ys[k], sx, sy, limitR2, ref dist[0]);
            while (bits != 0)
            {
                var lane = BitOperations.TrailingZeroCount(bits);
                bits &= bits - 1;
                hit.OnHit(k + lane, dist[lane]);
            }
        }

        for (; k < end; k++)
        {
            if (ScalarDistance.InsideMask(ref xs[k], ref ys[k], sx, sy, limitR2, ref dist[0]) == 0)
                continue;
            hit.OnHit(k, dist[0]);
        }
    }

    private interface ILaneHit
    {
        void OnHit(int index, float d2);
    }

    private struct NearHit : ILaneHit
    {
        public InterestView View;
        public World World;
        public SessionRow Session;
        public PortScratch Scratch;
        public int Gen;
        public bool CopyIds;
        public int SelfSlot;
        public List<ushort> Scan;

        [MethodImpl(MethodImplOptions.AggressiveInlining)]
        public void OnHit(int index, float d2)
        {
            var slot = World.Soa.Items[index];
            if (slot == SelfSlot)
                return;
            var narrow = World.Soa.GridNarrow[index];
            if (Scratch.Stamp[narrow] != Gen)
                Session.PendingInfoIds.Add(narrow);

            Scratch.Stamp[narrow] = (byte)(Gen + 1);
            if (CopyIds)
            {
                Scan.Add(narrow);
                Scratch.Dist2.Add(d2);
            }

            View.AppendStateGrid(Session, (ushort)index);
        }
    }

    private struct KeepHit : ILaneHit
    {
        public World World;
        public int SelfSlot;
        public PortScratch Scratch;
        public SessionRow Session;

        [MethodImpl(MethodImplOptions.AggressiveInlining)]
        public void OnHit(int index, float d2)
        {
            var slot = World.Soa.Items[index];
            if (slot == SelfSlot)
                return;
            var narrow = World.Soa.GridNarrow[index];
            var bits = Scratch.SeenBits;
            var word = narrow >> 6;
            var mask = 1UL << (narrow & 63);
            var wasVisible = bits[word] & mask;
            if (wasVisible == 0)
            {
                // Inside the keep radius already; an id not in the previous visible
                // set enters only inside the 150 ring.
                if (d2 > InterestView.EnterR2)
                    return;
                Session.PendingInfoIds.Add(narrow);
            }
            else
            {
                // Old visible id: clear its mark so the leave pass skips it.
                bits[word] &= ~mask;
            }
            // Bands hold grid positions: STATE copies the encoded record at that position.
            // Near is a prefix of the stamp band, so this order is both the band list
            // and the near-then-far STATE list.
            var pos = (ushort)index;
            if (d2 <= InterestView.NearR2)
                PortScratch.Push(ref Scratch.BandNear, ref Scratch.BandNearCount, pos);
            else if (d2 <= InterestView.StampR2)
                PortScratch.Push(ref Scratch.BandStamp, ref Scratch.BandStampCount, pos);
            else if (d2 <= InterestView.CoreR2)
                PortScratch.Push(ref Scratch.BandMiddle, ref Scratch.BandMiddleCount, pos);
            else
                PortScratch.Push(ref Scratch.BandEdge, ref Scratch.BandEdgeCount, pos);
        }
    }

    private struct IndexHit : ILaneHit
    {
        public List<int> Hits;
        public List<float> Distances;

        public void OnHit(int index, float d2)
        {
            Hits.Add(index);
            Distances.Add(d2);
        }
    }
}
