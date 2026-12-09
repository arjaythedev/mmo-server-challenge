using System.Diagnostics;

namespace FantasyPilotMike.Hosting;

/// <summary>
/// M5 live tick stats. Tick thread records Step/pairs/dgrams; egress actors record mailbox lag.
/// Periodic stdout only — no metrics framework.
/// </summary>
public sealed class TickTelemetry
{
    private const int Window = 512;
    private const int ReportEveryTicks = 20;

    private readonly long[] _stepTicks = new long[Window];
    private readonly long[] _lateTicks = new long[Window];
    private readonly long[] _mailboxTicks = new long[Window];
    private readonly object _mailboxLock = new();

    private int _stepWrite;
    private int _stepCount;
    private int _mailboxWrite;
    private int _mailboxCount;

    private long _dgramsWindow;
    private long _bytesWindow;
    private long _pairsSum;
    private long _stateSum;
    private int _pairsSamples;
    private int _ticksSinceReport;
    private long _lastReportTimestamp = Stopwatch.GetTimestamp();

    private long _ingressHeldPeak;
    private long _ingressPauseCount;

    public void NoteStep(
        long stepDurationTicks,
        long latenessTicks,
        int visiblePairs,
        int stateRecords,
        int datagrams,
        long bytes)
    {
        var i = _stepWrite++ % Window;
        _stepTicks[i] = stepDurationTicks;
        _lateTicks[i] = latenessTicks;
        if (_stepCount < Window)
            _stepCount++;

        _dgramsWindow += datagrams;
        _bytesWindow += bytes;
        _pairsSum += visiblePairs;
        _stateSum += stateRecords;
        _pairsSamples++;
        _ticksSinceReport++;

        if (_ticksSinceReport < ReportEveryTicks)
            return;

        Report();
        _ticksSinceReport = 0;
        _dgramsWindow = 0;
        _bytesWindow = 0;
        _pairsSum = 0;
        _stateSum = 0;
        _pairsSamples = 0;
        _lastReportTimestamp = Stopwatch.GetTimestamp();
    }

    public void NoteMailbox(long enqueueToDequeueTicks)
    {
        lock (_mailboxLock)
        {
            var i = _mailboxWrite++ % Window;
            _mailboxTicks[i] = enqueueToDequeueTicks;
            if (_mailboxCount < Window)
                _mailboxCount++;
        }
    }

    public void NoteIngressPressure(int heldDepth, bool wasPaused)
    {
        if (heldDepth > _ingressHeldPeak)
            Interlocked.Exchange(ref _ingressHeldPeak, heldDepth);
        if (wasPaused)
            Interlocked.Increment(ref _ingressPauseCount);
    }

    private void Report()
    {
        var now = Stopwatch.GetTimestamp();
        var elapsedSec = (now - _lastReportTimestamp) / (double)Stopwatch.Frequency;
        if (elapsedSec <= 0)
            elapsedSec = ReportEveryTicks / 20.0;

        var stepMs = CopyMs(_stepTicks, _stepCount);
        var lateMs = CopyMs(_lateTicks, _stepCount);
        long[] mailboxMs;
        int mailboxCount;
        lock (_mailboxLock)
        {
            mailboxMs = CopyMs(_mailboxTicks, _mailboxCount);
            mailboxCount = _mailboxCount;
        }

        var pairs = _pairsSamples > 0 ? _pairsSum / (double)_pairsSamples : 0;
        var state = _pairsSamples > 0 ? _stateSum / (double)_pairsSamples : 0;
        var dgramsPerSec = _dgramsWindow / elapsedSec;
        var bytesPerSec = _bytesWindow / elapsedSec;
        var heldPeak = Interlocked.Exchange(ref _ingressHeldPeak, 0);
        var pauses = Interlocked.Exchange(ref _ingressPauseCount, 0);

        Console.WriteLine(
            $"tick stats step_ms p50={Pct(stepMs, 0.50):F2} p95={Pct(stepMs, 0.95):F2} p99={Pct(stepMs, 0.99):F2} " +
            $"late_ms p99={Pct(lateMs, 0.99):F2} " +
            $"egress_mb_ms p50={Pct(mailboxMs, 0.50):F2} p99={Pct(mailboxMs, 0.99):F2} (n={mailboxCount}) " +
            $"pairs={pairs:F0} state={state:F0} dgrams/s={dgramsPerSec:F0} bytes/s={bytesPerSec:F0} " +
            $"ingress_held_peak={heldPeak} pauses={pauses}");
    }

    private static long[] CopyMs(long[] src, int count)
    {
        if (count <= 0)
            return Array.Empty<long>();

        var n = Math.Min(count, src.Length);
        var ms = new long[n];
        for (var i = 0; i < n; i++)
            ms[i] = (long)(src[i] * 1000.0 / Stopwatch.Frequency);
        Array.Sort(ms);
        return ms;
    }

    private static double Pct(long[] sortedMs, double p)
    {
        if (sortedMs.Length == 0)
            return 0;
        var idx = (int)Math.Clamp(Math.Ceiling(p * sortedMs.Length) - 1, 0, sortedMs.Length - 1);
        return sortedMs[idx];
    }
}
