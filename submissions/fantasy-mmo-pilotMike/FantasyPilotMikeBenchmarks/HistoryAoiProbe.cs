using System.Diagnostics;
using FantasyPilotMike.Simulation;

namespace FantasyPilotMikeBenchmarks;

/// <summary>
/// CPU cost of the history-AOI prototype on the same settled-disc crowd the stripe/near probes use.
/// Single thread, all viewers, one tick: survey viewers (id&amp;3 == tick&amp;3) walk 150, the rest walk 50.
/// The comparable real figure is far_cpu_ms + near_cpu_ms from <c>--stripe-probe</c>
/// (summed over interest workers, includes hysteresis, INFO/LEAVE and the visible-list copy).
/// </summary>
internal static class HistoryAoiProbe
{
    public static void Run(int[] counts, int rounds = 5, int steps = 20)
    {
        foreach (var swarmers in counts)
        {
            var world = DiscWorldSetup.CreateSettled(swarmers);
            var tick = 20_000u;
            for (var i = 0; i < 16; i++)
            {
                world.TouchAll(tick);
                world.Step(tick++);
            }

            var aoi = new HistoryAoi();
            var scratch = new byte[1 << 20];
            var samples = new List<(double begin, double survey, double near, long rec, long enter, long leave)>();
            for (var round = 0; round < rounds; round++)
            {
                long begin = 0, survey = 0, near = 0, rec = 0, enter = 0, leave = 0;
                for (var s = 0; s < steps; s++)
                {
                    world.TouchAll(tick);
                    world.Step(tick);
                    var soa = world.Soa;
                    var live = world.WelcomedCount;
                    var t0 = Stopwatch.GetTimestamp();
                    aoi.BeginTick(tick, world.Spatial.CellStart, world.Spatial.CellCounts, soa.GridX, soa.GridY,
                        soa.GridId, world.Spatial.Records, live);
                    var t1 = Stopwatch.GetTimestamp();
                    long surveyTicks = 0, nearTicks = 0;
                    for (var g = 0; g < live; g++)
                    {
                        var a = Stopwatch.GetTimestamp();
                        if (HistoryAoi.IsSurveyTick(tick, soa.GridId[g]))
                        {
                            var r = aoi.Survey(g, scratch);
                            rec += r.Records;
                            enter += r.Enter;
                            leave += r.Leave;
                            surveyTicks += Stopwatch.GetTimestamp() - a;
                        }
                        else
                        {
                            rec += aoi.Near(g, scratch);
                            nearTicks += Stopwatch.GetTimestamp() - a;
                        }
                    }

                    begin += t1 - t0;
                    survey += surveyTicks;
                    near += nearTicks;
                    tick++;
                }

                samples.Add((Ms(begin, steps), Ms(survey, steps), Ms(near, steps), rec / steps, enter / steps, leave / steps));
            }

            double Med(Func<(double begin, double survey, double near, long rec, long enter, long leave), double> f) =>
                samples.Select(f).OrderBy(x => x).ElementAt(samples.Count / 2);
            Console.WriteLine(
                $"history_aoi_probe swarmers={swarmers} live={world.WelcomedCount} begin_ms={Med(s => s.begin):F3} " +
                $"survey_cpu_ms={Med(s => s.survey):F3} near_cpu_ms={Med(s => s.near):F3} " +
                $"total_cpu_ms={Med(s => s.begin + s.survey + s.near):F3} records/tick={Med(s => s.rec):F0} " +
                $"enter/tick={Med(s => s.enter):F0} leave/tick={Med(s => s.leave):F0}");
        }
    }

    private static double Ms(long ticks, int steps) => ticks / (double)steps * 1000.0 / Stopwatch.Frequency;
}
