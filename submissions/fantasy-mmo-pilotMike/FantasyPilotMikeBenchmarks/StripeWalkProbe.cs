using System.Diagnostics;
using FantasyPilotMike.Simulation;

namespace FantasyPilotMikeBenchmarks;

/// <summary>
/// Stripe keep-walk probe: the classified, staged keep walk on a settled disc.
/// Same seed, crowd, and tick sequence each round; prints step, interest, pack,
/// far CPU, and near CPU medians.
/// </summary>
internal static class StripeWalkProbe
{
    public static void Run(int[] swarmersCounts, int rounds = 5, int steps = 20)
    {
        foreach (var swarmers in swarmersCounts)
        {
            var world = DiscWorldSetup.CreateSettled(swarmers);
            var tick = 20_000u;
            for (var i = 0; i < 16; i++)
            {
                world.TouchAll(tick);
                world.Step(tick++);
            }

            var samples = new List<Sample>();
            for (var round = 0; round < rounds; round++)
                samples.Add(Time(world, ref tick, steps));

            Print(swarmers, samples);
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

    private static void Print(int swarmers, List<Sample> samples)
    {
        double Med(Func<Sample, double> pick)
        {
            var values = samples.Select(pick).OrderBy(x => x).ToList();
            return values[values.Count / 2];
        }

        Console.WriteLine(
            $"stripe_probe swarmers={swarmers} path=classified rounds={samples.Count} " +
            $"step_ms={Med(s => s.Step):F3} interest_ms={Med(s => s.Interest):F3} " +
            $"pack_ms={Med(s => s.Pack):F3} far_cpu_ms={Med(s => s.Far):F3} near_cpu_ms={Med(s => s.Near):F3}");
    }
}
