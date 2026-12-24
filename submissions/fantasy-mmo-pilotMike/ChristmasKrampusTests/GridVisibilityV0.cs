using System.Numerics;
using System.Runtime.CompilerServices;
using ChristmasKrampus.Contracts;
using ChristmasKrampus.Simulation;
using ChristmasKrampus.Visibility;

namespace ChristmasKrampusTests;

/// <summary>
/// Visibility v0 (K1), kept verbatim in the tests as the reference and benchmark baseline for K3.
/// <list type="bullet">
/// <item>Every tick: the 3×3 cell block around the viewer, every player within 50 gets a record (and INFO first
/// if not yet known).</item>
/// <item>On the viewer's stripe tick (<c>(tick &amp; 3) == (id &amp; 3)</c>): the 9×9 block, hysteresis enter ≤ 150 /
/// keep ≤ KEEP_RADIUS (155 default) against the known bit, records for everyone kept, and LEAVE for every known
/// slot not kept (moved away, closed, or gone).</item>
/// </list>
/// Never a record beyond the keep radius: off-stripe ticks emit only the ≤ 50 tier. Each row of a block is one
/// contiguous run of the cell-ordered grid. One instance per worker (it owns the seen scratch).
/// </summary>
public sealed class GridVisibilityV0 : IVisibility
{
    private const float NearR2 = ProtocolConstants.NearRadius * ProtocolConstants.NearRadius;
    private const float EnterR2 = ProtocolConstants.EnterRadius * ProtocolConstants.EnterRadius;
    private const int NearRing = 1;
    private const int FarRing = 4;

    private readonly World _world;
    private readonly float _keepR2;
    private readonly ulong[] _seen;
    private readonly int[] _farPos;

    public GridVisibilityV0(World world)
    {
        _world = world;
        _keepR2 = world.Config.KeepRadius * world.Config.KeepRadius;
        _seen = new ulong[Words(world.Config.SlotCap)];
        _farPos = new int[world.Config.SlotCap];
    }

    public static int Words(int cap) => (cap + 63) >> 6;

    public int Build(int viewerSlot, uint tick, Span<byte> dst, ref ViewerState vs)
    {
        var players = _world.Players;
        var grid = _world.Grid;
        var known = vs.Known;
        var sx = players.X[viewerSlot];
        var sy = players.Y[viewerSlot];
        var stripe = (tick & 3) == (players.Id[viewerSlot] & 3);
        var ring = stripe ? FarRing : NearRing;
        var cx = GridIndex.CellOf(sx);
        var cy = GridIndex.CellOf(sy);
        var c0 = Math.Max(cx - ring, 0);
        var c1 = Math.Min(cx + ring, GridIndex.Size - 1);
        var r0 = Math.Max(cy - ring, 0);
        var r1 = Math.Min(cy + ring, GridIndex.Size - 1);
        var keepR2 = _keepR2;
        var order = grid.Order;
        var gx = grid.X;
        var gy = grid.Y;
        var records = grid.Records;
        var seen = _seen;
        var near = 0;
        var far = 0;
        const int width = ProtocolConstants.StateRecordBytes;

        for (var r = r0; r <= r1; r++)
        {
            var rowStart = grid.CellStart[r * GridIndex.Size + c0];
            var rowEnd = grid.CellStart[r * GridIndex.Size + c1 + 1];
            for (var k = rowStart; k < rowEnd; k++)
            {
                var s = order[k];
                if (s == viewerSlot)
                    continue;
                var dx = gx[k] - sx;
                var dy = gy[k] - sy;
                var d2 = dx * dx + dy * dy;
                var was = (known[s >> 6] & (1UL << s)) != 0;
                if (d2 <= NearR2)
                {
                    records.AsSpan(k * width, width).CopyTo(dst.Slice(near * width));
                    near++;
                }
                else if (!stripe || d2 > (was ? keepR2 : EnterR2))
                {
                    continue;
                }
                else
                {
                    _farPos[far++] = k;
                }

                if (!was)
                {
                    known[s >> 6] |= 1UL << s;
                    vs.InfoSlots[vs.InfoCount++] = s;
                }

                if (stripe)
                    seen[s >> 6] |= 1UL << s;
            }
        }

        var o = near * width;
        for (var i = 0; i < far; i++)
        {
            records.AsSpan(_farPos[i] * width, width).CopyTo(dst.Slice(o));
            o += width;
        }

        if (stripe)
            Leaves(known, ref vs, players);

        vs.NearCount = near;
        return o;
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
}
