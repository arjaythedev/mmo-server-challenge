using System.Numerics;
using System.Runtime.CompilerServices;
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
        bool steady,
        bool legacy);

    internal abstract void CollectKeep(
        World world,
        int selfSlot,
        float sx,
        float sy,
        PortScratch scratch,
        int gen,
        SessionRow session,
        bool legacy);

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
        bool steady,
        bool legacy)
    {
        var sx = world.Soa.X[selfSlot];
        var sy = world.Soa.Y[selfSlot];
        var window = SpatialGrid.NearWindow(sx, sy);
        Span<float> dist = stackalloc float[MaxWidth];
        if (legacy)
        {
            var hit = new NearHitLegacy
            {
                View = view,
                World = world,
                Session = session,
                Scratch = scratch,
                Gen = gen,
                CopyIds = copyIds,
                Steady = steady,
                SelfSlot = selfSlot,
                Scan = session.VisibleScratch,
            };
            ScanWindow(world, window, sx, sy, InterestView.NearR2, dist, ref hit);
            return;
        }

        if (steady)
        {
            var hit = new NearHitGridSteady
            {
                View = view,
                World = world,
                Session = session,
                SelfSlot = selfSlot,
            };
            ScanWindow(world, window, sx, sy, InterestView.NearR2, dist, ref hit);
            return;
        }

        var gridHit = new NearHitGrid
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
            for (var c = window.C0; c <= window.C1; c++)
            {
                var cell = r * SpatialGrid.GridSize + c;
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
        int gen,
        SessionRow session,
        bool legacy)
    {
        scratch.ResetBands();
        Span<float> dist = stackalloc float[MaxWidth];
        if (legacy)
        {
            var hit = new KeepHitLegacy
            {
                World = world,
                SelfSlot = selfSlot,
                Scratch = scratch,
                Gen = gen,
                Session = session,
            };
            CollectKeepWindow(world, sx, sy, dist, ref hit);
            return;
        }

        var gridHit = new KeepHitGrid
        {
            World = world,
            SelfSlot = selfSlot,
            Scratch = scratch,
            Gen = gen,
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

    private struct NearHitLegacy : ILaneHit
    {
        public InterestView View;
        public World World;
        public SessionRow Session;
        public PortScratch Scratch;
        public int Gen;
        public bool CopyIds;
        public bool Steady;
        public int SelfSlot;
        public List<ushort> Scan;

        [MethodImpl(MethodImplOptions.AggressiveInlining)]
        public void OnHit(int index, float d2)
        {
            var slot = World.Soa.Items[index];
            if (slot == SelfSlot)
                return;
            var id = World.Soa.GridId[index];
            var narrow = (ushort)id;
            if (!Steady)
            {
                if (Scratch.Stamp[id] != Gen)
                    Session.PendingInfoIds.Add(narrow);

                Scratch.Stamp[id] = Gen + 1;
                if (CopyIds)
                {
                    Scan.Add(narrow);
                    Scratch.Dist2.Add(d2);
                }
            }

            View.AppendState(Session, narrow);
        }
    }

    private struct NearHitGrid : ILaneHit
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

            Scratch.Stamp[narrow] = Gen + 1;
            if (CopyIds)
            {
                Scan.Add(narrow);
                Scratch.Dist2.Add(d2);
            }

            View.AppendStateGrid(Session, (ushort)index);
        }
    }

    private struct NearHitGridSteady : ILaneHit
    {
        public InterestView View;
        public World World;
        public SessionRow Session;
        public int SelfSlot;

        [MethodImpl(MethodImplOptions.AggressiveInlining)]
        public void OnHit(int index, float d2)
        {
            if (World.Soa.Items[index] == SelfSlot)
                return;
            View.AppendStateGrid(Session, (ushort)index);
        }
    }

    private struct KeepHitLegacy : ILaneHit
    {
        public World World;
        public int SelfSlot;
        public PortScratch Scratch;
        public int Gen;
        public SessionRow Session;

        [MethodImpl(MethodImplOptions.AggressiveInlining)]
        public void OnHit(int index, float d2)
        {
            var slot = World.Soa.Items[index];
            if (slot == SelfSlot)
                return;
            var id = World.Soa.GridId[index];
            var seen = Scratch.Stamp[id];
            // A second cell hit of the same id is already bucketed.
            if (seen == Gen + 1)
                return;
            // Inside the keep radius already. The stamp decides only the 150–155 ring.
            if (d2 > InterestView.EnterR2 && seen != Gen)
                return;
            var narrow = (ushort)id;
            if (seen != Gen)
                Session.PendingInfoIds.Add(narrow);
            Scratch.Stamp[id] = Gen + 1;
            // Near is a prefix of the stamp band, so this order is both the band list
            // and the near-then-far STATE list.
            if (d2 <= InterestView.NearR2)
                PortScratch.Push(ref Scratch.BandNear, ref Scratch.BandNearCount, narrow);
            else if (d2 <= InterestView.StampR2)
                PortScratch.Push(ref Scratch.BandStamp, ref Scratch.BandStampCount, narrow);
            else if (d2 <= InterestView.CoreR2)
                PortScratch.Push(ref Scratch.BandMiddle, ref Scratch.BandMiddleCount, narrow);
            else
                PortScratch.Push(ref Scratch.BandEdge, ref Scratch.BandEdgeCount, narrow);
        }
    }

    private struct KeepHitGrid : ILaneHit
    {
        public World World;
        public int SelfSlot;
        public PortScratch Scratch;
        public int Gen;
        public SessionRow Session;

        [MethodImpl(MethodImplOptions.AggressiveInlining)]
        public void OnHit(int index, float d2)
        {
            var slot = World.Soa.Items[index];
            if (slot == SelfSlot)
                return;
            var narrow = World.Soa.GridNarrow[index];
            var seen = Scratch.Stamp[narrow];
            // A second cell hit of the same id is already bucketed.
            if (seen == Gen + 1)
                return;
            // Inside the keep radius already. The stamp decides only the 150–155 ring.
            if (d2 > InterestView.EnterR2 && seen != Gen)
                return;
            if (seen != Gen)
                Session.PendingInfoIds.Add(narrow);
            Scratch.Stamp[narrow] = Gen + 1;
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
