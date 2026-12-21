using System.Diagnostics;
using FantasyPilotMike.Simulation;

namespace FantasyPilotMikeBenchmarks;

/// <summary>
/// M1 gate for the history AOI (docs/history-aoi-plan.md): the same moving world drives both the
/// real interest path (<c>World.Step</c>) and the <see cref="HistoryAoi"/> prototype.
/// 40% chasers start after a staggered delay (0-100 ticks) and walk 3,000 units to a pad,
/// then stop; of the rest, half wander (direction change every 10-40 ticks) and half stand.
/// Prints per 60-tick window: pairs, current far+near CPU, history CPU, and INFO+LEAVE per tick
/// for each (current path from sampled viewers' visible-list diffs, scaled; history from its enters/leaves).
/// </summary>
internal static class HistoryTransitProbe
{
    private const int Warm = 24;
    private const int Window = 60;
    private const int Ticks = 720;
    private const int Sample = 20;

    public static void Run(int swarmers)
    {
        var world = DiscWorldSetup.CreateSettled(swarmers);
        var tick = 20_000u;
        var aoi = new HistoryAoi();
        var scratch = new byte[1 << 20];
        var rng = new Random(5);

        var count = world.Sessions.Count;
        var delay = new int[count];
        var targetX = new float[count];
        var targetY = new float[count];
        var mode = new byte[count]; // 0 stand, 1 chase, 2 wander
        var nextTurn = new int[count];
        var chasers = (int)(swarmers * 0.4);
        for (var i = 0; i < count; i++)
        {
            var id = world.Soa.PlayerId[i];
            if (id >= 2 && id - 2 < chasers)
            {
                mode[i] = 1;
                delay[i] = rng.Next(0, 100);
                var a = rng.NextDouble() * Math.PI * 2;
                var r = Math.Sqrt(rng.NextDouble()) * 300.0;
                targetX[i] = 8000f + (float)(Math.Cos(a) * r);
                targetY[i] = 5000f + (float)(Math.Sin(a) * r);
            }
            else if (id >= 2)
            {
                mode[i] = (byte)(rng.Next(2) == 0 ? 2 : 0);
            }
        }

        var mark = new int[1 << 16];
        var gen = 0;
        var prev = new Dictionary<int, ushort[]>();

        for (var t = -Warm; t < Ticks; t++, tick++)
        {
            for (var i = 0; i < count; i++)
            {
                switch (mode[i])
                {
                    case 1 when t >= delay[i]:
                    {
                        var dx = targetX[i] - world.Soa.X[i];
                        var dy = targetY[i] - world.Soa.Y[i];
                        var len = MathF.Sqrt(dx * dx + dy * dy);
                        if (len < 5f)
                        {
                            world.Soa.Dx[i] = 0f;
                            world.Soa.Dy[i] = 0f;
                            mode[i] = 0;
                        }
                        else
                        {
                            world.Soa.Dx[i] = dx / len;
                            world.Soa.Dy[i] = dy / len;
                        }

                        break;
                    }
                    case 2 when t >= nextTurn[i]:
                    {
                        var a = rng.NextDouble() * Math.PI * 2;
                        world.Soa.Dx[i] = (float)Math.Cos(a);
                        world.Soa.Dy[i] = (float)Math.Sin(a);
                        nextTurn[i] = t + rng.Next(10, 41);
                        break;
                    }
                }
            }

            world.TouchAll(tick);
            world.Step(tick);
            world.AckAllForBench(tick);

            var soa = world.Soa;
            var live = world.WelcomedCount;
            var h0 = Stopwatch.GetTimestamp();
            aoi.BeginTick(tick, world.Spatial.CellStart, world.Spatial.CellCounts, soa.GridX, soa.GridY,
                soa.GridId, world.Spatial.Records, live);
            var begin = Stopwatch.GetTimestamp() - h0;
            long hist = begin;
            long hEnter = 0, hLeave = 0;
            for (var g = 0; g < live; g++)
            {
                var a = Stopwatch.GetTimestamp();
                if (HistoryAoi.IsSurveyTick(tick, soa.GridId[g]))
                {
                    var r = aoi.Survey(g, scratch);
                    hEnter += r.Enter;
                    hLeave += r.Leave;
                }
                else
                {
                    aoi.Near(g, scratch);
                }

                hist += Stopwatch.GetTimestamp() - a;
            }

            long cur = 0;
            for (var w = 0; w < world.Packer.InterestWorkers.Length; w++)
                cur += world.Packer.InterestWorkers[w].FarTicks + world.Packer.InterestWorkers[w].NearTicks;

            long cInfo = 0, cLeave = 0;
            for (var i = 0; i < count; i += Sample)
            {
                if (world.Sessions[i].Phase != SessionPhase.Welcomed)
                    continue;
                var now = world.Sessions[i].Visible.ToArray();
                if (prev.TryGetValue(i, out var before))
                {
                    var g1 = ++gen;
                    foreach (var id in before)
                        mark[id] = g1;
                    foreach (var id in now)
                        if (mark[id] != g1)
                            cInfo++;
                    var g2 = ++gen;
                    foreach (var id in now)
                        mark[id] = g2;
                    foreach (var id in before)
                        if (mark[id] != g2)
                            cLeave++;
                }

                prev[i] = now;
            }

            if (t < 0)
                continue;

            samples.Add(new Row(t, world.Stats.VisiblePairs, ToMs(cur), ToMs(hist), cInfo * Sample, cLeave * Sample, hEnter, hLeave));
            if (samples.Count == Window)
            {
                Flush(swarmers);
                samples.Clear();
            }
        }
    }

    private static readonly List<Row> samples = [];

    private readonly record struct Row(int Tick, int Pairs, double Cur, double Hist, long CInfo, long CLeave, long HEnter, long HLeave);

    private static double ToMs(long ticks) => ticks * 1000.0 / Stopwatch.Frequency;

    private static void Flush(int swarmers)
    {
        double Mean(Func<Row, double> f) => samples.Average(f);
        var cur = Mean(r => r.Cur);
        var hist = Mean(r => r.Hist);
        Console.WriteLine(
            $"transit n={swarmers} t={samples[0].Tick,4}-{samples[^1].Tick,4} pairs={Mean(r => r.Pairs) / 1e6:F2}M " +
            $"cur_far+near_cpu_ms={cur:F1} hist_cpu_ms={hist:F1} ratio={hist / cur:F2} " +
            $"cur_info+leave/tick={Mean(r => r.CInfo + r.CLeave):F0} hist_enter+leave/tick={Mean(r => r.HEnter + r.HLeave):F0}");
    }
}
