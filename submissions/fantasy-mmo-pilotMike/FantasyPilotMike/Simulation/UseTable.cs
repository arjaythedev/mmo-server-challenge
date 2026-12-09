namespace FantasyPilotMike.Simulation;

/// <summary>
/// Frozen USE outcomes from <c>data/core.json</c>. Roll matches the reference
/// cumulative <c>u &lt; acc</c> loop over weight/total.
/// </summary>
public static class UseTable
{
    public static readonly (uint Weight, ulong Reward)[] Outcomes =
    [
        (600, 1),
        (250, 5),
        (100, 25),
        (40, 100),
        (9, 1_000),
        (1, 10_000),
    ];

    public const uint TotalWeight = 1000;

    /// <summary>Outcome index for a uniform draw <paramref name="u"/> in [0, 1).</summary>
    public static int Roll(double u)
    {
        var total = (double)TotalWeight;
        var acc = 0.0;
        for (var i = 0; i < Outcomes.Length; i++)
        {
            acc += Outcomes[i].Weight / total;
            if (u < acc)
                return i;
        }

        return Outcomes.Length - 1;
    }

    public static ulong Reward(int outcomeIndex) => Outcomes[outcomeIndex].Reward;
}
