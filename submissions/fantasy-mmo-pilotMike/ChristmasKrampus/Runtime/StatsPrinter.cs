using System.Diagnostics;
using System.Text;
using ChristmasKrampus.Simulation;

namespace ChristmasKrampus.Runtime;

/// <summary>
/// KRAMPUS_STATS=1: every 5 s, one team line and one line per worker, from a background thread (never the tick path).
/// Counters are read racily. Team line: <c>cpu_user_ms</c>/<c>cpu_sys_ms</c> are process user and kernel time
/// (<see cref="Environment.CpuUsage"/>, the same as /proc/self/stat utime/stime), <c>us_pt</c> is CPU µs per
/// player-tick over the window, <c>late</c> the tick-start lateness (mean/max ms, ticks ≥ 1 ms late), <c>p2</c> the serial
/// P2 on worker 0 (mean/max ms), <c>p3_slow</c> the slowest worker's P3 over the mean worker's (per tick, averaged).
/// Worker lines: window means/maxes in ms of P1, barrier A wait, barrier B wait (excluding own P2), P3, P4 and the
/// whole tick, the tick histogram (≤1/2/5/10/20/35/50/&gt;50 ms), and the window's rx/tx/send_fail datagrams.
/// <c>walloc</c> sums the workers' own <c>GC.GetAllocatedBytesForCurrentThread</c>, which excludes this printer.
/// </summary>
internal static class StatsPrinter
{
    public static void Start(Team team, ManualResetEventSlim stop)
    {
        var t = new Thread(() => Run(team, stop)) { IsBackground = true, Name = "krampus-stats" };
        t.Start();
    }

    private sealed class Prev
    {
        public long Ticks, P1, WaitA, WaitB, P3, P4, Tick, Rx, Tx, Fail;
        public readonly long[] Hist = new long[8];
    }

    private static double Ms(long stopwatchTicks) => stopwatchTicks * 1000.0 / Stopwatch.Frequency;

    private static void Run(Team team, ManualResetEventSlim stop)
    {
        var started = Environment.TickCount64;
        var players = team.World.Players;
        var prev = team.Workers.Select(_ => new Prev()).ToArray();
        long prevTicks = 0, prevLate = 0, prevLateTicks = 0, prevP2 = 0, prevSlow = 0, prevMean = 0;
        double prevCpu = 0;
        long[]? fillPrev = null;
        var sb = new StringBuilder(512);
        while (!stop.Wait(5000))
        {
            var welcomed = 0;
            var hw = Math.Min(team.World.HighWater, players.Cap);
            for (var i = 0; i < hw; i++)
            {
                if (players.State[i] == SlotState.Welcomed)
                    welcomed++;
            }

            long walloc = 0, tx = 0, txFail = 0, rx = 0, pool = 0;
            foreach (var w in team.Workers)
            {
                walloc += Volatile.Read(ref w.Stats.ThreadAllocatedBytes);
                tx += Volatile.Read(ref w.Stats.TxDatagrams);
                txFail += Volatile.Read(ref w.Stats.SendFailed);
                rx += Volatile.Read(ref w.Stats.RxDatagrams);
                pool += Volatile.Read(ref w.Stats.PoolAllocated);
            }

            var usage = Environment.CpuUsage;
            var user = usage.UserTime.TotalMilliseconds;
            var sys = usage.PrivilegedTime.TotalMilliseconds;
            var ticks = team.TicksRun;
            var dTicks = Math.Max(1, ticks - prevTicks);
            var cpu = user + sys;
            var usPt = welcomed > 0 ? (cpu - prevCpu) * 1000.0 / ((double)welcomed * dTicks) : 0;
            var late = team.LateSum;
            var lateTicks = team.LateTicks;
            var p2 = team.Phase2Total;
            var slow = team.P3SlowSum;
            var mean = team.P3MeanSum;
            var ratio = mean - prevMean > 0 ? (double)(slow - prevSlow) / (mean - prevMean) : 0;
            var gsoOff = team.World.Io is Transport.SocketIo sio ? sio.GsoOffCount : 0;
            var rawFail = team.World.Io is Transport.SocketIo sio2 ? sio2.RawSendFailed : 0;
            Console.WriteLine(
                $"stats t={(Environment.TickCount64 - started) / 1000.0:F1} ticks={ticks} skipped={team.Clock.Skipped} "
                + $"players={welcomed} workers={team.WorkerCount} gc={GC.CollectionCount(0)}/{GC.CollectionCount(1)}/{GC.CollectionCount(2)} "
                + $"alloc={GC.GetTotalAllocatedBytes(false)} walloc={walloc} pool={pool} cpu_ms={cpu:F0} cpu_user_ms={user:F0} cpu_sys_ms={sys:F0} "
                + $"us_pt={usPt:F2} late={Ms(late - prevLate) / dTicks:F2}/{Ms(team.TakeLateMax()):F2}/{lateTicks - prevLateTicks} "
                + $"p2={Ms(p2 - prevP2) / dTicks:F3}/{Ms(team.TakePhase2Max()):F3} p3_slow={ratio:F2} "
                + $"rx={rx} tx={tx} txfail={txFail} rawfail={rawFail} gso_off={gsoOff}");
            long fT = 0, fS = 0, fB = 0, fR = 0, fSt = 0, fP = 0;
            var fh = new long[9];
            var fl = new long[10];
            foreach (var w in team.Workers)
            {
                var st0 = w.Stats;
                fT += Volatile.Read(ref st0.FillTrains);
                fS += Volatile.Read(ref st0.FillSegs);
                fB += Volatile.Read(ref st0.FillBytes);
                fR += Volatile.Read(ref st0.FillRelBytes);
                fSt += Volatile.Read(ref st0.FillStateBytes);
                fP += Volatile.Read(ref st0.FillPadBytes);
                for (var b = 0; b < 9; b++)
                    fh[b] += Volatile.Read(ref st0.FillSegHist[b]);
                for (var b = 0; b < 10; b++)
                    fl[b] += Volatile.Read(ref st0.FillLastHist[b]);
            }

            if (fillPrev is not null && fT > fillPrev[0])
            {
                var dT = fT - fillPrev[0];
                var dS = fS - fillPrev[1];
                Console.WriteLine(
                    $"stats fill trains={dT} segs_per_train={(double)dS / dT:F3} bytes_per_seg={(double)(fB - fillPrev[2]) / Math.Max(1, dS):F0} "
                    + $"rel_B/train={(double)(fR - fillPrev[3]) / dT:F0} state_B/train={(double)(fSt - fillPrev[4]) / dT:F0} pad_B/train={(double)(fP - fillPrev[5]) / dT:F0} "
                    + $"segs_hist={string.Join('/', fh.Skip(1).Select((v, b) => v - fillPrev[6 + b]))} "
                    + $"last_fill_hist={string.Join('/', fl.Select((v, b) => v - fillPrev[15 + b]))}");
            }

            fillPrev = [fT, fS, fB, fR, fSt, fP, .. fh.Skip(1), 0, .. fl];
            prevTicks = ticks;
            prevCpu = cpu;
            prevLate = late;
            prevLateTicks = lateTicks;
            prevP2 = p2;
            prevSlow = slow;
            prevMean = mean;

            for (var wi = 0; wi < team.Workers.Length; wi++)
            {
                var st = team.Workers[wi].Stats;
                var pv = prev[wi];
                var wt = Volatile.Read(ref st.Ticks);
                var n = Math.Max(1, wt - pv.Ticks);
                long Delta(ref long field, ref long last)
                {
                    var v = Volatile.Read(ref field);
                    var d = v - last;
                    last = v;
                    return d;
                }

                sb.Clear();
                sb.Append($"stats w={wi} cpu={team.WorkerCpus[wi]} ticks={n} ");
                sb.Append($"p1={Ms(Delta(ref st.P1Sum, ref pv.P1)) / n:F2}/{Ms(Interlocked.Exchange(ref st.P1Max, 0)):F2} ");
                sb.Append($"waitA={Ms(Delta(ref st.WaitASum, ref pv.WaitA)) / n:F2}/{Ms(Interlocked.Exchange(ref st.WaitAMax, 0)):F2} ");
                sb.Append($"waitB={Ms(Delta(ref st.WaitBSum, ref pv.WaitB)) / n:F2}/{Ms(Interlocked.Exchange(ref st.WaitBMax, 0)):F2} ");
                sb.Append($"p3={Ms(Delta(ref st.P3Sum, ref pv.P3)) / n:F2}/{Ms(Interlocked.Exchange(ref st.P3Max, 0)):F2} ");
                sb.Append($"p4={Ms(Delta(ref st.P4Sum, ref pv.P4)) / n:F3}/{Ms(Interlocked.Exchange(ref st.P4Max, 0)):F2} ");
                sb.Append($"tick={Ms(Delta(ref st.TickSum, ref pv.Tick)) / n:F2}/{Ms(Interlocked.Exchange(ref st.TickMax, 0)):F2} hist=");
                for (var b = 0; b < 8; b++)
                {
                    var v = Volatile.Read(ref st.TickHist[WorkerStats.HistPad + b]);
                    sb.Append(v - pv.Hist[b]);
                    sb.Append(b < 7 ? '/' : ' ');
                    pv.Hist[b] = v;
                }

                sb.Append($"rx={Delta(ref st.RxDatagrams, ref pv.Rx)} tx={Delta(ref st.TxDatagrams, ref pv.Tx)} ");
                sb.Append($"send_fail={Delta(ref st.SendFailed, ref pv.Fail)}");
                pv.Ticks = wt;
                Console.WriteLine(sb.ToString());
            }
        }
    }
}
