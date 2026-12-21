using System.Diagnostics;
using FantasyPilotMike.Simulation;

namespace FantasyPilotMikeBenchmarks;

/// <summary>
/// A/B probe: former stripe keep walk (band lists + per-hit push) vs the
/// classified-mask walk (tight cell pruning, packet hits, stable partition).
/// Same settled disc, same seed, same tick sequence; alternating round order so
/// CPU frequency drift hits both paths equally. Wire output is compared on the
/// settled disc before timing.
/// </summary>
internal static class StripeWalkAbProbe
{
    public static void Run(int[] swarmersCounts, int rounds = 5, int steps = 20)
    {
        foreach (var swarmers in swarmersCounts)
        {
            var legacyWorld = DiscWorldSetup.CreateSettled(swarmers);
            legacyWorld.LegacyStripe = true;
            var currentWorld = DiscWorldSetup.CreateSettled(swarmers);

            var legacyTick = 20_000u;
            var currentTick = 20_000u;
            for (var i = 0; i < 16; i++)
            {
                legacyWorld.TouchAll(legacyTick);
                legacyWorld.Step(legacyTick++);
                currentWorld.TouchAll(currentTick);
                currentWorld.Step(currentTick++);
            }

            // Both paths must settle on identical visible / state counts at the start.
            if (legacyWorld.LastStep.VisiblePairs != currentWorld.LastStep.VisiblePairs
                || legacyWorld.LastStep.StateRecords != currentWorld.LastStep.StateRecords)
            {
                throw new InvalidOperationException(
                    $"stripe probe state mismatch: legacy {legacyWorld.LastStep.VisiblePairs}/{legacyWorld.LastStep.StateRecords} " +
                    $"current {currentWorld.LastStep.VisiblePairs}/{currentWorld.LastStep.StateRecords}");
            }

            var legacySamples = new List<Sample>();
            var currentSamples = new List<Sample>();
            for (var round = 0; round < rounds; round++)
            {
                Sample a;
                Sample b;
                if ((round & 1) == 0)
                {
                    a = Time(legacyWorld, ref legacyTick, steps);
                    b = Time(currentWorld, ref currentTick, steps);
                }
                else
                {
                    b = Time(currentWorld, ref currentTick, steps);
                    a = Time(legacyWorld, ref legacyTick, steps);
                }

                legacySamples.Add(a);
                currentSamples.Add(b);
            }

            Print(swarmers, "legacy", legacySamples);
            Print(swarmers, "classified", currentSamples);
        }
    }

    private readonly record struct Sample(
        double Step,
        double Interest,
        double Pack,
        double Far,
        double Near);

    private static Sample Time(World world, ref uint tick, int steps)
    {
        long wall = 0, interest = 0, pack = 0, far = 0, near = 0;
        for (var i = 0; i < steps; i++)
        {
            var before = Stopwatch.GetTimestamp();
            world.TouchAll(tick);
            world.Step(tick++);
            wall += Stopwatch.GetTimestamp() - before;
            interest += world.LastStep.InterestTicks;
            pack += world.LastStep.PackTicks;
            for (var w = 0; w < world.Packer.InterestWorkers.Length; w++)
            {
                far += world.Packer.InterestWorkers[w].FarTicks;
                near += world.Packer.InterestWorkers[w].NearTicks;
            }
        }

        return new Sample(
            Ms(wall, steps),
            Ms(interest, steps),
            Ms(pack, steps),
            Ms(far, steps),
            Ms(near, steps));
    }

    private static double Ms(long ticks, int steps)
    {
        var perStep = ticks / (double)steps;
        return perStep * 1000.0 / Stopwatch.Frequency;
    }

    private static void Print(int swarmers, string path, List<Sample> samples)
    {
        double Med(Func<Sample, double> pick)
        {
            var values = samples.Select(pick).OrderBy(x => x).ToList();
            return values[values.Count / 2];
        }

        Console.WriteLine(
            $"stripe_ab swarmers={swarmers} path={path} rounds={samples.Count} " +
            $"step_ms={Med(s => s.Step):F3} interest_ms={Med(s => s.Interest):F3} " +
            $"pack_ms={Med(s => s.Pack):F3} far_cpu_ms={Med(s => s.Far):F3} near_cpu_ms={Med(s => s.Near):F3}");
    }
}
