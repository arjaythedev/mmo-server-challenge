using ChristmasKrampus.Contracts;
using ChristmasKrampus.Terrain;

namespace ChristmasKrampus.Simulation;

/// <summary>
/// Hotspot path. Period 0 draws u,v into the margin box; later periods
/// jump exactly <see cref="ProtocolConstants.HotspotJump"/> and reflect.
/// A terrain map redraws a cell that allows no hotspot layer, up to 1,000 tries,
/// then snaps to the nearest hotspot-cell center.
/// </summary>
public sealed class HotspotPath
{
    private readonly TerrainMap? _terrain;
    private SplitMix64 _rng;

    public HotspotPath(ulong seed, TerrainMap? terrain = null)
    {
        _terrain = terrain;
        _rng = new SplitMix64(seed);
        PlacePeriod0();
        Period = 0;
    }

    public ulong Period { get; private set; }
    public double X { get; private set; }
    public double Y { get; private set; }

    public void Advance()
    {
        const double lo = ProtocolConstants.HotspotMargin;
        const double hi = ProtocolConstants.WorldSize - ProtocolConstants.HotspotMargin;
        var x0 = X;
        var y0 = Y;
        Period++;
        for (var attempt = 0; attempt < TerrainMap.HotspotTries; attempt++)
        {
            var angle = Math.Tau * _rng.NextF64();
            X = Reflect(x0 + Math.Cos(angle) * ProtocolConstants.HotspotJump, lo, hi);
            Y = Reflect(y0 + Math.Sin(angle) * ProtocolConstants.HotspotJump, lo, hi);
            if (Accepts(X, Y))
                return;
        }

        (X, Y) = SnapToNearest(X, Y, _terrain!);
    }

    public void Seek(ulong period)
    {
        while (Period < period)
            Advance();
    }

    internal static (double X, double Y) SnapToNearest(double x, double y, TerrainMap terrain)
    {
        var bestD = double.MaxValue;
        var bestIndex = int.MaxValue;
        var bestC = 0;
        var bestR = 0;
        var found = false;
        for (var r = 0; r < TerrainMap.GridSize; r++)
        {
            for (var c = 0; c < TerrainMap.GridSize; c++)
            {
                if (!terrain.AllowsHotspotCell(c, r))
                    continue;
                var cx = (c + 0.5) * TerrainMap.CellUnits;
                var cy = (r + 0.5) * TerrainMap.CellUnits;
                var dx = cx - x;
                var dy = cy - y;
                var d = dx * dx + dy * dy;
                var index = r * TerrainMap.GridSize + c;
                if (!found || d < bestD || (d == bestD && index < bestIndex))
                {
                    found = true;
                    bestD = d;
                    bestIndex = index;
                    bestC = c;
                    bestR = r;
                }
            }
        }

        if (!found)
            throw new InvalidOperationException("Terrain map has no hotspot cell.");
        return ((bestC + 0.5) * TerrainMap.CellUnits, (bestR + 0.5) * TerrainMap.CellUnits);
    }

    private void PlacePeriod0()
    {
        const double lo = ProtocolConstants.HotspotMargin;
        const double span = ProtocolConstants.WorldSize - 2 * ProtocolConstants.HotspotMargin;
        for (var attempt = 0; attempt < TerrainMap.HotspotTries; attempt++)
        {
            var u = _rng.NextF64();
            var v = _rng.NextF64();
            X = lo + span * u;
            Y = lo + span * v;
            if (Accepts(X, Y))
                return;
        }

        (X, Y) = SnapToNearest(X, Y, _terrain!);
    }

    private bool Accepts(double x, double y) => _terrain is null || _terrain.AllowsHotspot(x, y);

    private static double Reflect(double v, double lo, double hi)
    {
        var span = hi - lo;
        var t = (v - lo) % (2.0 * span);
        if (t < 0)
            t += 2.0 * span;
        if (t > span)
            t = 2.0 * span - t;
        return lo + t;
    }
}
