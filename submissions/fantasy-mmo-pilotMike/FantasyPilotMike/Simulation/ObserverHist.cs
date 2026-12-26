namespace FantasyPilotMike.Simulation;

/// <summary>
/// Fixed buckets for per-observer visible-set size and packed bytes.
/// Percentiles reported from these are bucket ceilings, not exact ranks.
/// The exact max is tracked separately.
/// </summary>
internal static class ObserverHist
{
    internal static readonly int[] VisUppers = [8, 16, 32, 64, 128, 256, 512, 1024, 2048, 4096, 8192, 16384];
    internal static readonly int[] ByteUppers = [64, 128, 256, 512, 1024, 2048, 4096, 8192, 16384, 32768, 65536, 131072];

    internal static int Bucket(int value, int[] uppers)
    {
        for (var i = 0; i < uppers.Length - 1; i++)
        {
            if (value <= uppers[i])
                return i;
        }

        return uppers.Length - 1;
    }

    internal static void Add(int[] dst, int[] src)
    {
        for (var i = 0; i < dst.Length; i++)
            dst[i] += src[i];
    }

    internal static int Percentile(int[] buckets, int[] uppers, int total, double p)
    {
        if (total <= 0)
            return 0;
        var need = (int)Math.Ceiling(p * total);
        if (need < 1)
            need = 1;
        var cum = 0;
        for (var i = 0; i < buckets.Length; i++)
        {
            cum += buckets[i];
            if (cum >= need)
                return uppers[i];
        }

        return uppers[^1];
    }

    internal static int PercentileSum(int[] hot, int[] cold, int[] uppers, double p)
    {
        var total = 0;
        for (var i = 0; i < hot.Length; i++)
            total += hot[i] + cold[i];
        if (total <= 0)
            return 0;
        var need = (int)Math.Ceiling(p * total);
        if (need < 1)
            need = 1;
        var cum = 0;
        for (var i = 0; i < hot.Length; i++)
        {
            cum += hot[i] + cold[i];
            if (cum >= need)
                return uppers[i];
        }

        return uppers[^1];
    }
}
