using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;

namespace FantasyPilotMike.Hosting;

/// <summary>
/// One compact line on stdout every 5 s (STDOUT_STATS=0 disables). The official harness keeps the tail of
/// the server's stdout, so this is how a run explains itself. Everything here is read-only and cheap:
/// the tick thread only adds two numbers per tick; the rest runs on a timer thread.
/// </summary>
internal static unsafe class StdoutStats
{
    private static readonly bool Enabled = Environment.GetEnvironmentVariable("STDOUT_STATS") != "0";
    private static readonly object Gate = new();
    private static readonly List<float> StepMs = new(128);
    private static readonly List<float> LateMs = new(128);
    private static Func<int> _players = () => 0;
    private static Timer? _timer;
    private static long _gsoOff;
    private static long _tickSkipped;

    private static long _lastSyscalls, _lastDatagrams, _lastFailed, _lastIngress;
    private static long _lastRel, _lastState, _lastEnd, _lastRelB, _lastStateB, _lastEndB;
    private static int _gc0, _gc1, _gc2;
    private static TimeSpan _gcPause;
    private static long _lastTs;
    private static Dictionary<int, (string Name, long Run, long Wait)> _threads = new();
    private static long[]? _cpuPrev;
    private static long _softNetTx, _softNetRx;
    private static long[] _udpPrev = new long[4];

    /// <summary>Called when the first sendmmsg error turns UDP GSO off for the process.</summary>
    internal static void NoteGsoOff(int errno)
    {
        if (Interlocked.Increment(ref _gsoOff) == 1)
            Console.WriteLine($"gso disabled errno={errno}");
    }

    /// <summary>Late-tick catch-up skipped this many tick indices since the last stats line.</summary>
    internal static void NoteSkipped(int count)
    {
        if (!Enabled || count <= 0)
            return;
        Interlocked.Add(ref _tickSkipped, count);
    }

    internal static void NoteStep(long stepTicks, long lateTicks)
    {
        if (!Enabled)
            return;
        var f = 1000f / Stopwatch.Frequency;
        lock (Gate)
        {
            StepMs.Add(stepTicks * f);
            LateMs.Add(lateTicks * f);
        }
    }

    internal static void Start(Func<int> players)
    {
        if (!Enabled || _timer is not null)
            return;
        _players = players;
        _lastTs = Stopwatch.GetTimestamp();
        _gcPause = GC.GetTotalPauseDuration();
        _timer = new Timer(_ => Emit(), null, 5000, 5000);
    }

    private static float Pct(List<float> v, double p)
    {
        if (v.Count == 0)
            return 0;
        v.Sort();
        return v[Math.Min(v.Count - 1, (int)(p * v.Count))];
    }

    private static void Emit()
    {
        try
        {
            var now = Stopwatch.GetTimestamp();
            var secs = Math.Max(0.001, (now - _lastTs) / (double)Stopwatch.Frequency);
            _lastTs = now;
            float s50, s95, s99, l99;
            lock (Gate)
            {
                s50 = Pct(StepMs, 0.5); s95 = Pct(StepMs, 0.95); s99 = Pct(StepMs, 0.99); l99 = Pct(LateMs, 0.99);
                StepMs.Clear(); LateMs.Clear();
            }

            var c = GameMetrics.SnapshotSend();
            var sb = new StringBuilder(512);
            var ci = CultureInfo.InvariantCulture;
            var tickSkipped = Interlocked.Exchange(ref _tickSkipped, 0);
            sb.Append(ci, $"stats players={_players()} step_ms={s50:F0}/{s95:F0}/{s99:F0} late99={l99:F0} tick_skip={tickSkipped}");
            sb.Append(ci, $" dgram/s={(c.Datagrams - _lastDatagrams) / secs:F0} sendmmsg/s={(c.Syscalls - _lastSyscalls) / secs:F0}");
            sb.Append(ci, $" rel/state/end={(c.Rel - _lastRel) / secs:F0}/{(c.State - _lastState) / secs:F0}/{(c.End - _lastEnd) / secs:F0}");
            sb.Append(ci, $" MB/s={((c.RelB - _lastRelB) + (c.StateB - _lastStateB) + (c.EndB - _lastEndB)) / secs / 1e6:F0}");
            sb.Append(ci, $" in/s={(c.Ingress - _lastIngress) / secs:F0} send_fail={c.Failed - _lastFailed} gso_off={Interlocked.Read(ref _gsoOff)}");
            (_lastSyscalls, _lastDatagrams, _lastFailed, _lastIngress) = (c.Syscalls, c.Datagrams, c.Failed, c.Ingress);
            (_lastRel, _lastState, _lastEnd, _lastRelB, _lastStateB, _lastEndB) = (c.Rel, c.State, c.End, c.RelB, c.StateB, c.EndB);

            var g0 = GC.CollectionCount(0); var g1 = GC.CollectionCount(1); var g2 = GC.CollectionCount(2);
            var pause = GC.GetTotalPauseDuration();
            sb.Append(ci, $" gc={g0 - _gc0}/{g1 - _gc1}/{g2 - _gc2} gc_pause_ms={(pause - _gcPause).TotalMilliseconds:F0}");
            (_gc0, _gc1, _gc2, _gcPause) = (g0, g1, g2, pause);

            if (OperatingSystem.IsLinux())
            {
                AppendMemory(sb);
                AppendThreads(sb, secs);
                AppendHost(sb, secs);
                AppendNic(sb);
            }

            Console.WriteLine(sb.ToString());
        }
        catch (Exception)
        {
            // Diagnostics must never take the server down.
        }
    }

    // Per thread class: cpu% and run-queue wait% of one core, from /proc/self/task/*/schedstat.
    private static void AppendThreads(StringBuilder sb, double secs)
    {
        var next = new Dictionary<int, (string, long, long)>();
        var cls = new Dictionary<string, (double Run, double Wait, int N)>();
        foreach (var dir in Directory.EnumerateDirectories("/proc/self/task"))
        {
            if (!int.TryParse(Path.GetFileName(dir), out var tid))
                continue;
            string name, stat;
            try
            {
                name = File.ReadAllText(dir + "/comm").Trim();
                stat = File.ReadAllText(dir + "/schedstat");
            }
            catch (IOException) { continue; }

            var f = stat.Split(' ');
            if (f.Length < 2 || !long.TryParse(f[0], out var run) || !long.TryParse(f[1], out var wait))
                continue;
            next[tid] = (name, run, wait);
            if (!_threads.TryGetValue(tid, out var prev))
                continue;
            var key = Class(name);
            cls.TryGetValue(key, out var a);
            cls[key] = (a.Run + (run - prev.Run), a.Wait + (wait - prev.Wait), a.N + 1);
        }

        _threads = next;
        sb.Append(" thr[");
        var first = true;
        foreach (var (key, v) in cls.OrderBy(k => k.Key, StringComparer.Ordinal))
        {
            var run = v.Run / 1e9 / secs * 100;
            var wait = v.Wait / 1e9 / secs * 100;
            if (run < 5 && wait < 5)
                continue;
            if (!first) sb.Append(' ');
            first = false;
            sb.Append(CultureInfo.InvariantCulture, $"{key}x{v.N}:{run:F0}%+{wait:F0}%w");
        }

        sb.Append(']');
    }

    private static string Class(string name) =>
        name.StartsWith("fantasy-tick", StringComparison.Ordinal) ? "tick"
        : name.StartsWith("egress", StringComparison.Ordinal) ? "egress"
        : name.StartsWith("ingress", StringComparison.Ordinal) ? "ingress"
        : name.Contains("TP Worker", StringComparison.Ordinal) ? "pool"
        : name.Contains("GC", StringComparison.Ordinal) ? "gc"
        : name.StartsWith("akka", StringComparison.Ordinal) ? "akka"
        : "other";

    // Host: busiest/softirq-heaviest CPU, UDP out/err deltas, NET_TX/NET_RX softirq deltas.
    private static void AppendHost(StringBuilder sb, double secs)
    {
        var ci = CultureInfo.InvariantCulture;
        var cpus = new List<long[]>();
        foreach (var line in File.ReadLines("/proc/stat"))
        {
            if (!line.StartsWith("cpu", StringComparison.Ordinal) || line.StartsWith("cpu ", StringComparison.Ordinal))
                continue;
            var f = line.Split(' ', StringSplitOptions.RemoveEmptyEntries);
            // user nice system idle iowait irq softirq steal
            var v = new long[8];
            for (var i = 0; i < 8 && i + 1 < f.Length; i++)
                v[i] = long.Parse(f[i + 1], ci);
            cpus.Add(v);
        }

        var flat = cpus.SelectMany(x => x).ToArray();
        if (_cpuPrev is { } prev && prev.Length == flat.Length)
        {
            double irqMax = 0, steal = 0;
            var irqs = new StringBuilder();
            for (var c = 0; c < cpus.Count; c++)
            {
                var d = new long[8];
                long tot = 0;
                for (var i = 0; i < 8; i++) { d[i] = flat[c * 8 + i] - prev[c * 8 + i]; tot += d[i]; }
                if (tot == 0) continue;
                var irq = (d[5] + d[6]) * 100.0 / tot;
                irqMax = Math.Max(irqMax, irq);
                steal = Math.Max(steal, d[7] * 100.0 / tot);
                irqs.Append(ci, $"{irq:F0}/");
            }

            sb.Append(ci, $" cpu_irq%={irqs.ToString().TrimEnd('/')} steal_max={steal:F0}");
        }

        _cpuPrev = flat;

        foreach (var line in File.ReadLines("/proc/net/snmp"))
        {
            if (!line.StartsWith("Udp:", StringComparison.Ordinal) || line.Contains("InDatagrams", StringComparison.Ordinal))
                continue;
            var f = line.Split(' ', StringSplitOptions.RemoveEmptyEntries);
            // Udp: InDatagrams NoPorts InErrors OutDatagrams RcvbufErrors SndbufErrors
            var cur = new[] { long.Parse(f[3], ci), long.Parse(f[5], ci), long.Parse(f[6], ci), long.Parse(f[1], ci) };
            sb.Append(ci, $" udp_in_err={cur[0] - _udpPrev[0]} rcvbuf_err={cur[1] - _udpPrev[1]} sndbuf_err={cur[2] - _udpPrev[2]}");
            _udpPrev = cur;
            break;
        }

        long tx = 0, rx = 0;
        foreach (var line in File.ReadLines("/proc/softirqs"))
        {
            var t = line.TrimStart();
            var isTx = t.StartsWith("NET_TX:", StringComparison.Ordinal);
            if (!isTx && !t.StartsWith("NET_RX:", StringComparison.Ordinal))
                continue;
            long sum = 0;
            foreach (var p in t.Split(' ', StringSplitOptions.RemoveEmptyEntries).Skip(1))
                sum += long.Parse(p, ci);
            if (isTx) tx = sum; else rx = sum;
        }

        if (_softNetTx != 0)
            sb.Append(ci, $" softirq_tx/s={(tx - _softNetTx) / secs:F0} rx/s={(rx - _softNetRx) / secs:F0}");
        (_softNetTx, _softNetRx) = (tx, rx);
    }

    // Process and host memory: RSS and its peak, the GC heap, and what the host still has free.
    private static void AppendMemory(StringBuilder sb)
    {
        long rss = 0, hwm = 0, avail = 0;
        foreach (var line in File.ReadLines("/proc/self/status"))
        {
            if (line.StartsWith("VmRSS:", StringComparison.Ordinal)) rss = Kb(line);
            else if (line.StartsWith("VmHWM:", StringComparison.Ordinal)) hwm = Kb(line);
        }

        foreach (var line in File.ReadLines("/proc/meminfo"))
        {
            if (!line.StartsWith("MemAvailable:", StringComparison.Ordinal))
                continue;
            avail = Kb(line);
            break;
        }

        var heap = GC.GetGCMemoryInfo().HeapSizeBytes;
        sb.Append(CultureInfo.InvariantCulture,
            $" rss_mb={rss / 1024} hwm_mb={hwm / 1024} heap_mb={heap >> 20} mem_avail_mb={avail / 1024}");
    }

    private static long Kb(string line)
    {
        var f = line.Split(' ', StringSplitOptions.RemoveEmptyEntries);
        return f.Length > 1 && long.TryParse(f[1], out var v) ? v : 0;
    }

    // NIC counters through SIOCETHTOOL, the same ioctl `ethtool -S` uses. No binary, no root.
    // On ENA the *_allowance_exceeded counters say whether the instance is being throttled.
    [DllImport("libc", SetLastError = true)] private static extern int socket(int domain, int type, int protocol);
    [DllImport("libc", SetLastError = true)] private static extern int ioctl(int fd, nuint request, nint arg);

    private static bool _nicInit, _nicPrimed;
    private static int _nicFd = -1;
    private static string _nicDev = "";
    private static string[] _nicNames = [];
    private static int[] _allowIdx = [];
    private static int[] _stopIdx = [];
    private static ulong[] _nicPrev = [];

    private static bool Ethtool(byte[] buf)
    {
        var ifr = stackalloc byte[40];
        new Span<byte>(ifr, 40).Clear();
        var name = Encoding.ASCII.GetBytes(_nicDev);
        for (var i = 0; i < Math.Min(15, name.Length); i++)
            ifr[i] = name[i];
        fixed (byte* b = buf)
        {
            *(nint*)(ifr + 16) = (nint)b;
            return ioctl(_nicFd, 0x8946, (nint)ifr) == 0;
        }
    }

    private static void InitNic()
    {
        _nicInit = true;
        try
        {
            foreach (var line in File.ReadLines("/proc/net/route").Skip(1))
            {
                var f = line.Split('\t', StringSplitOptions.RemoveEmptyEntries);
                if (f.Length > 1 && f[1] == "00000000")
                {
                    _nicDev = f[0];
                    break;
                }
            }

            if (_nicDev.Length == 0)
                return;
            _nicFd = socket(2, 2, 0);
            if (_nicFd < 0)
                return;

            var drv = new byte[196];
            BitConverter.TryWriteBytes(drv, 0x03u); // ETHTOOL_GDRVINFO
            if (!Ethtool(drv))
                return;
            var driver = Encoding.ASCII.GetString(drv, 4, 32).TrimEnd('\0');
            var n = BitConverter.ToInt32(drv, 180);
            if (n <= 0 || n > 4096)
            {
                Console.WriteLine($"nic dev={_nicDev} driver={driver} stats=0");
                return;
            }

            var str = new byte[12 + n * 32];
            BitConverter.TryWriteBytes(str, 0x1bu); // ETHTOOL_GSTRINGS
            BitConverter.TryWriteBytes(str.AsSpan(4), 1u); // ETH_SS_STATS
            BitConverter.TryWriteBytes(str.AsSpan(8), (uint)n);
            if (!Ethtool(str))
                return;
            _nicNames = new string[n];
            var allow = new List<int>();
            var stop = new List<int>();
            for (var i = 0; i < n; i++)
            {
                _nicNames[i] = Encoding.ASCII.GetString(str, 12 + i * 32, 32).TrimEnd('\0');
                if (_nicNames[i].EndsWith("allowance_exceeded", StringComparison.Ordinal))
                    allow.Add(i);
                else if (_nicNames[i].EndsWith("queue_stop", StringComparison.Ordinal))
                    stop.Add(i);
            }

            _allowIdx = allow.ToArray();
            _stopIdx = stop.ToArray();
            _nicPrev = new ulong[n];
            Console.WriteLine(
                $"nic dev={_nicDev} driver={driver} stats={n} allowance_counters={_allowIdx.Length} tx_queues_stop={_stopIdx.Length}");
        }
        catch (Exception)
        {
            _nicNames = [];
        }
    }

    private static void AppendNic(StringBuilder sb)
    {
        if (!_nicInit)
            InitNic();
        var n = _nicNames.Length;
        if (n == 0)
            return;
        var buf = new byte[8 + n * 8];
        BitConverter.TryWriteBytes(buf, 0x1du); // ETHTOOL_GSTATS
        BitConverter.TryWriteBytes(buf.AsSpan(4), (uint)n);
        if (!Ethtool(buf))
            return;
        var cur = new ulong[n];
        for (var i = 0; i < n; i++)
            cur[i] = BitConverter.ToUInt64(buf, 8 + i * 8);
        if (!_nicPrimed)
        {
            _nicPrimed = true; // first read: counters are totals since boot, not a delta
            _nicPrev = cur;
            return;
        }

        if (_allowIdx.Length > 0)
        {
            sb.Append(" nic_throttled[");
            for (var k = 0; k < _allowIdx.Length; k++)
            {
                var i = _allowIdx[k];
                var label = _nicNames[i].Replace("_allowance_exceeded", "", StringComparison.Ordinal);
                if (k > 0) sb.Append(' ');
                sb.Append(CultureInfo.InvariantCulture, $"{label}={cur[i] - _nicPrev[i]}");
            }

            sb.Append(']');
        }

        if (_stopIdx.Length > 0)
        {
            ulong stops = 0;
            foreach (var i in _stopIdx)
                stops += cur[i] - _nicPrev[i];
            sb.Append(CultureInfo.InvariantCulture, $" txq_stop={stops}");
        }

        _nicPrev = cur;
    }
}
