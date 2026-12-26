using System.Diagnostics;
using FantasyPilotMike.Simulation;

namespace FantasyPilotMikeBenchmarks;

/// <summary>
/// Near-tick probe: settled disc steady near ticks (BuildNearSteady) and forced
/// banded near ticks (BuildNearBanded, as during a 4-tick join window). A teleport
/// forces one full walk tick, then the next three ticks run the banded near path.
/// </summary>
internal static class NearWalkProbe
{
    public static void Run(int[] swarmersCounts, int rounds = 5)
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

            var steady = new List<Sample>();
            var banded = new List<Sample>();
            for (var round = 0; round < rounds; round++)
            {
                steady.Add(Time(world, ref tick, 12));
                // TryGetSession takes the session id; session 1 is the center observer.
                if (world.TryGetSession(1, out var snap))
                    world.TrySetPosition(1, snap.X, snap.Y);
                world.TouchAll(tick);
                world.Step(tick++);
                banded.Add(Time(world, ref tick, 3));
            }

            Print(swarmers, "steady", steady);
            Print(swarmers, "banded", banded);
        }
    }

    private readonly record struct Sample(
        double Step,
        double Interest,
        double Near,
        double Cell,
        double Held,
        double Far,
        int Pairs,
        int Records);

    private static Sample Time(World world, ref uint tick, int steps)
    {
        long wall = 0, interest = 0, near = 0, cell = 0, held = 0, far = 0;
        long pairs = 0, records = 0;
        for (var i = 0; i < steps; i++)
        {
            var before = Stopwatch.GetTimestamp();
            world.TouchAll(tick);
            world.Step(tick++);
            wall += Stopwatch.GetTimestamp() - before;
            interest += world.LastStep.InterestTicks;
            near += world.LastStep.NearTicks;
            cell += world.LastStep.NearCellTicks;
            held += world.LastStep.NearHeldTicks;
            far += world.LastStep.FarTicks;
            pairs += world.LastStep.VisiblePairs;
            records += world.LastStep.StateRecords;
        }

        return new Sample(
            Ms(wall, steps),
            Ms(interest, steps),
            Ms(near, steps),
            Ms(cell, steps),
            Ms(held, steps),
            Ms(far, steps),
            (int)(pairs / steps),
            (int)(records / steps));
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
            $"near_probe swarmers={swarmers} path={path} rounds={samples.Count} " +
            $"step_ms={Med(s => s.Step):F3} interest_ms={Med(s => s.Interest):F3} " +
            $"near_cpu_ms={Med(s => s.Near):F3} near_cell_ms={Med(s => s.Cell):F3} " +
            $"near_held_ms={Med(s => s.Held):F3} far_cpu_ms={Med(s => s.Far):F3} " +
            $"pairs={Med(s => s.Pairs):F0} state={Med(s => s.Records):F0}");
    }
}
