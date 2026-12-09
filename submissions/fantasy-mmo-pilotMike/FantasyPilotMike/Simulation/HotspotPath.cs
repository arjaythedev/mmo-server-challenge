using FantasyPilotMike.Contracts;

namespace FantasyPilotMike.Simulation;

/// <summary>
/// Open-map hotspot path. Period 0 draws u,v into the margin box; later periods
/// jump exactly <see cref="ProtocolConstants.HotspotJump"/> and reflect.
/// </summary>
public sealed class HotspotPath
{
    private SplitMix64 _rng;

    public HotspotPath(ulong seed)
    {
        _rng = new SplitMix64(seed);
        var u = _rng.NextF64();
        var v = _rng.NextF64();
        X = ProtocolConstants.HotspotMargin + (ProtocolConstants.WorldSize - 2 * ProtocolConstants.HotspotMargin) * u;
        Y = ProtocolConstants.HotspotMargin + (ProtocolConstants.WorldSize - 2 * ProtocolConstants.HotspotMargin) * v;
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
        var angle = Math.Tau * _rng.NextF64();
        X = Reflect(x0 + Math.Cos(angle) * ProtocolConstants.HotspotJump, lo, hi);
        Y = Reflect(y0 + Math.Sin(angle) * ProtocolConstants.HotspotJump, lo, hi);
    }

    public void Seek(ulong period)
    {
        while (Period < period)
            Advance();
    }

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
