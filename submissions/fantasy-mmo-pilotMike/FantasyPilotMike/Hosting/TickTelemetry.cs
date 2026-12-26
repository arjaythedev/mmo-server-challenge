using System.Diagnostics;
using FantasyPilotMike.Simulation;

namespace FantasyPilotMike.Hosting;

/// <summary>
/// One-line stdout view of tick latency and <see cref="GameMetrics"/> deltas.
/// The tick thread only stores samples. A timer sorts and prints when logging is on.
/// Meter recording always runs so OTLP stays valid with console logging off.
/// </summary>
public sealed class TickTelemetry : IDisposable
{
    private const int Window = 512;

    private readonly bool _logEnabled;
    private readonly long[] _stepTicks = new long[Window];
    private readonly long[] _lateTicks = new long[Window];
    private readonly long[] _drainTicks = new long[Window];
    private readonly long[] _gridTicks = new long[Window];
    private readonly long[] _interestTicks = new long[Window];
    private readonly long[] _packTicks = new long[Window];
    private readonly long[] _nearTicks = new long[Window];
    private readonly long[] _nearCellTicks = new long[Window];
    private readonly long[] _nearHeldTicks = new long[Window];
    private readonly long[] _farTicks = new long[Window];
    private readonly long[] _mailboxTicks = new long[Window];
    private readonly long[] _sendTicks = new long[Window];
    private readonly Lock _stepLock = new();
    private readonly Lock _egressLock = new();
    private readonly Timer? _timer;

    private int _stepWrite;
    private int _stepCount;
    private int _mailboxWrite;
    private int _mailboxCount;
    private int _sendWrite;
    private int _sendCount;

    private long _dgramsWindow;
    private long _bytesWindow;
    private long _pairsSum;
    private long _stateSum;
    private int _pairsSamples;
    private long _lastReportTimestamp = Stopwatch.GetTimestamp();

    private readonly int[] _visHot = new int[ObserverHist.VisUppers.Length];
    private readonly int[] _visCold = new int[ObserverHist.VisUppers.Length];
    private readonly int[] _visNear = new int[ObserverHist.VisUppers.Length];
    private readonly int[] _visFar = new int[ObserverHist.VisUppers.Length];
    private readonly int[] _visHotNear = new int[ObserverHist.VisUppers.Length];
    private readonly int[] _visHotFar = new int[ObserverHist.VisUppers.Length];
    private readonly int[] _bytesHot = new int[ObserverHist.ByteUppers.Length];
    private readonly int[] _bytesCold = new int[ObserverHist.ByteUppers.Length];
    private readonly int[] _visEngaged = new int[ObserverHist.VisUppers.Length];
    private readonly int[] _visUnengaged = new int[ObserverHist.VisUppers.Length];
    private readonly int[] _bytesEngaged = new int[ObserverHist.ByteUppers.Length];
    private readonly int[] _bytesUnengaged = new int[ObserverHist.ByteUppers.Length];
    private int _visHotCount;
    private int _visColdCount;
    private int _bytesHotCount;
    private int _bytesColdCount;
    private int _visHotMax;
    private int _visColdMax;
    private uint _visHotMaxTick;
    private uint _visColdMaxTick;
    private bool _visHotMaxStripe;
    private bool _visColdMaxStripe;
    private int _visNearMax;
    private int _visFarMax;
    private int _visHotNearMax;
    private int _visHotFarMax;
    private int _bytesHotMax;
    private int _bytesColdMax;
    private uint _bytesHotMaxTick;
    private uint _bytesColdMaxTick;
    private bool _bytesHotMaxStripe;
    private bool _bytesColdMaxStripe;
    private int _visEngagedCount;
    private int _visUnengagedCount;
    private int _bytesEngagedCount;
    private int _bytesUnengagedCount;
    private int _visEngagedMax;
    private int _visUnengagedMax;
    private uint _visEngagedMaxTick;
    private uint _visUnengagedMaxTick;
    private bool _visEngagedMaxStripe;
    private bool _visUnengagedMaxStripe;
    private int _bytesEngagedMax;
    private int _bytesUnengagedMax;
    private uint _bytesEngagedMaxTick;
    private uint _bytesUnengagedMaxTick;
    private bool _bytesEngagedMaxStripe;
    private bool _bytesUnengagedMaxStripe;
    private int _stateMax;
    private int _dgramMax;

    private long _ingressHeldPeak;
    private long _ingressPauseTicks;
    private long _moveDropped;

    private TimeSpan _lastGcPause = GC.GetTotalPauseDuration();
    private long _lastAlloc = GC.GetTotalAllocatedBytes(false);
    private int _lastGen2 = GC.CollectionCount(2);
    private int _disposed;

    public TickTelemetry(bool logEnabled = true)
    {
        _logEnabled = logEnabled;
        if (_logEnabled)
            _timer = new Timer(_ => Report(), null, TimeSpan.FromSeconds(1), TimeSpan.FromSeconds(1));
    }

    public void NoteStep(
        long stepDurationTicks,
        long latenessTicks,
        long drainTicks,
        long gridTicks,
        long interestTicks,
        long packTicks,
        int visiblePairs,
        int stateRecords,
        int datagrams,
        long bytes,
        StepStats stats)
    {
        if (_logEnabled)
        {
            lock (_stepLock)
            {
                var i = _stepWrite++ % Window;
                _stepTicks[i] = stepDurationTicks;
                _lateTicks[i] = latenessTicks;
                _drainTicks[i] = drainTicks;
                _gridTicks[i] = gridTicks;
                _interestTicks[i] = interestTicks;
                _packTicks[i] = packTicks;
                _nearTicks[i] = stats.NearTicks;
                _nearCellTicks[i] = stats.NearCellTicks;
                _nearHeldTicks[i] = stats.NearHeldTicks;
                _farTicks[i] = stats.FarTicks;
                if (_stepCount < Window)
                    _stepCount++;

                _dgramsWindow += datagrams;
                _bytesWindow += bytes;
                _pairsSum += visiblePairs;
                _stateSum += stateRecords;
                _pairsSamples++;

                ObserverHist.Add(_visHot, stats.VisHot);
                ObserverHist.Add(_visCold, stats.VisCold);
                ObserverHist.Add(_visNear, stats.VisNear);
                ObserverHist.Add(_visFar, stats.VisFar);
                ObserverHist.Add(_visHotNear, stats.VisHotNear);
                ObserverHist.Add(_visHotFar, stats.VisHotFar);
                ObserverHist.Add(_bytesHot, stats.BytesHot);
                ObserverHist.Add(_bytesCold, stats.BytesCold);
                ObserverHist.Add(_visEngaged, stats.VisEngaged);
                ObserverHist.Add(_visUnengaged, stats.VisUnengaged);
                ObserverHist.Add(_bytesEngaged, stats.BytesEngaged);
                ObserverHist.Add(_bytesUnengaged, stats.BytesUnengaged);
                _visHotCount += stats.VisHotCount;
                _visColdCount += stats.VisColdCount;
                _bytesHotCount += stats.BytesHotCount;
                _bytesColdCount += stats.BytesColdCount;
                _visEngagedCount += stats.VisEngagedCount;
                _visUnengagedCount += stats.VisUnengagedCount;
                _bytesEngagedCount += stats.BytesEngagedCount;
                _bytesUnengagedCount += stats.BytesUnengagedCount;
                if (stats.VisHotMax > _visHotMax)
                {
                    _visHotMax = stats.VisHotMax;
                    _visHotMaxTick = stats.VisHotMaxTick;
                    _visHotMaxStripe = stats.VisHotMaxStripe;
                }

                if (stats.VisColdMax > _visColdMax)
                {
                    _visColdMax = stats.VisColdMax;
                    _visColdMaxTick = stats.VisColdMaxTick;
                    _visColdMaxStripe = stats.VisColdMaxStripe;
                }

                if (stats.VisNearMax > _visNearMax)
                    _visNearMax = stats.VisNearMax;
                if (stats.VisFarMax > _visFarMax)
                    _visFarMax = stats.VisFarMax;
                if (stats.VisHotNearMax > _visHotNearMax)
                    _visHotNearMax = stats.VisHotNearMax;
                if (stats.VisHotFarMax > _visHotFarMax)
                    _visHotFarMax = stats.VisHotFarMax;
                if (stats.BytesHotMax > _bytesHotMax)
                {
                    _bytesHotMax = stats.BytesHotMax;
                    _bytesHotMaxTick = stats.BytesHotMaxTick;
                    _bytesHotMaxStripe = stats.BytesHotMaxStripe;
                }

                if (stats.BytesColdMax > _bytesColdMax)
                {
                    _bytesColdMax = stats.BytesColdMax;
                    _bytesColdMaxTick = stats.BytesColdMaxTick;
                    _bytesColdMaxStripe = stats.BytesColdMaxStripe;
                }

                if (stats.VisEngagedMax > _visEngagedMax)
                {
                    _visEngagedMax = stats.VisEngagedMax;
                    _visEngagedMaxTick = stats.VisEngagedMaxTick;
                    _visEngagedMaxStripe = stats.VisEngagedMaxStripe;
                }

                if (stats.VisUnengagedMax > _visUnengagedMax)
                {
                    _visUnengagedMax = stats.VisUnengagedMax;
                    _visUnengagedMaxTick = stats.VisUnengagedMaxTick;
                    _visUnengagedMaxStripe = stats.VisUnengagedMaxStripe;
                }

                if (stats.BytesEngagedMax > _bytesEngagedMax)
                {
                    _bytesEngagedMax = stats.BytesEngagedMax;
                    _bytesEngagedMaxTick = stats.BytesEngagedMaxTick;
                    _bytesEngagedMaxStripe = stats.BytesEngagedMaxStripe;
                }

                if (stats.BytesUnengagedMax > _bytesUnengagedMax)
                {
                    _bytesUnengagedMax = stats.BytesUnengagedMax;
                    _bytesUnengagedMaxTick = stats.BytesUnengagedMaxTick;
                    _bytesUnengagedMaxStripe = stats.BytesUnengagedMaxStripe;
                }

                if (stats.StateMax > _stateMax)
                    _stateMax = stats.StateMax;
                if (stats.DgramMax > _dgramMax)
                    _dgramMax = stats.DgramMax;
            }
        }

        GameMetrics.RecordTickDurations(stepDurationTicks, latenessTicks);
        GameMetrics.RecordStepPhases(drainTicks, gridTicks, interestTicks, packTicks);
    }

    public void NoteMailbox(long enqueueToDequeueTicks)
    {
        if (_logEnabled)
        {
            lock (_egressLock)
            {
                var i = _mailboxWrite++ % Window;
                _mailboxTicks[i] = enqueueToDequeueTicks;
                if (_mailboxCount < Window)
                    _mailboxCount++;
            }
        }

        GameMetrics.RecordMailbox(enqueueToDequeueTicks);
    }

    public void NoteSend(long ticks, int syscalls, int datagrams)
    {
        if (_logEnabled)
        {
            lock (_egressLock)
            {
                var i = _sendWrite++ % Window;
                _sendTicks[i] = ticks;
                if (_sendCount < Window)
                    _sendCount++;
            }
        }

        GameMetrics.RecordSend(ticks);
        GameMetrics.NoteSendBatch(syscalls, datagrams);
    }

    public void NoteIngressPressure(int heldDepth, bool wasPaused, long moveDrops)
    {
        if (!_logEnabled)
            return;

        if (heldDepth > Volatile.Read(ref _ingressHeldPeak))
            Interlocked.Exchange(ref _ingressHeldPeak, heldDepth);
        if (wasPaused)
            Interlocked.Increment(ref _ingressPauseTicks);
        if (moveDrops > 0)
            Interlocked.Add(ref _moveDropped, moveDrops);
    }

    public void Dispose()
    {
        if (Interlocked.Exchange(ref _disposed, 1) != 0)
            return;
        _timer?.Dispose();
        if (_logEnabled)
            Report();
    }

    private void Report()
    {
        long[] stepCopy;
        long[] lateCopy;
        long[] drainCopy;
        long[] gridCopy;
        long[] interestCopy;
        long[] packCopy;
        long[] nearCopy;
        long[] nearCellCopy;
        long[] nearHeldCopy;
        long[] farCopy;
        int stepCount;
        long dgrams;
        long bytes;
        long pairsSum;
        long stateSum;
        int pairSamples;
        long elapsedTicks;
        int[] visHotCopy;
        int[] visColdCopy;
        int[] visNearCopy;
        int[] visFarCopy;
        int[] visHotNearCopy;
        int[] visHotFarCopy;
        int[] bytesHotCopy;
        int[] bytesColdCopy;
        int[] visEngagedCopy;
        int[] visUnengagedCopy;
        int[] bytesEngagedCopy;
        int[] bytesUnengagedCopy;
        int visHotCount;
        int visColdCount;
        int bytesHotCount;
        int bytesColdCount;
        int visEngagedCount;
        int visUnengagedCount;
        int bytesEngagedCount;
        int bytesUnengagedCount;
        int visHotMax;
        int visColdMax;
        uint visHotMaxTick;
        uint visColdMaxTick;
        bool visHotMaxStripe;
        bool visColdMaxStripe;
        int visNearMax;
        int visFarMax;
        int visHotNearMax;
        int visHotFarMax;
        int bytesHotMax;
        int bytesColdMax;
        uint bytesHotMaxTick;
        uint bytesColdMaxTick;
        bool bytesHotMaxStripe;
        bool bytesColdMaxStripe;
        int visEngagedMax;
        int visUnengagedMax;
        uint visEngagedMaxTick;
        uint visUnengagedMaxTick;
        bool visEngagedMaxStripe;
        bool visUnengagedMaxStripe;
        int bytesEngagedMax;
        int bytesUnengagedMax;
        uint bytesEngagedMaxTick;
        uint bytesUnengagedMaxTick;
        bool bytesEngagedMaxStripe;
        bool bytesUnengagedMaxStripe;
        int stateMax;
        int dgramMax;

        lock (_stepLock)
        {
            stepCount = _stepCount;
            stepCopy = Copy(_stepTicks, stepCount);
            lateCopy = Copy(_lateTicks, stepCount);
            drainCopy = Copy(_drainTicks, stepCount);
            gridCopy = Copy(_gridTicks, stepCount);
            interestCopy = Copy(_interestTicks, stepCount);
            packCopy = Copy(_packTicks, stepCount);
            nearCopy = Copy(_nearTicks, stepCount);
            nearCellCopy = Copy(_nearCellTicks, stepCount);
            nearHeldCopy = Copy(_nearHeldTicks, stepCount);
            farCopy = Copy(_farTicks, stepCount);
            dgrams = _dgramsWindow;
            bytes = _bytesWindow;
            pairsSum = _pairsSum;
            stateSum = _stateSum;
            pairSamples = _pairsSamples;
            _dgramsWindow = 0;
            _bytesWindow = 0;
            _pairsSum = 0;
            _stateSum = 0;
            _pairsSamples = 0;
            visHotCopy = (int[])_visHot.Clone();
            visColdCopy = (int[])_visCold.Clone();
            visNearCopy = (int[])_visNear.Clone();
            visFarCopy = (int[])_visFar.Clone();
            visHotNearCopy = (int[])_visHotNear.Clone();
            visHotFarCopy = (int[])_visHotFar.Clone();
            bytesHotCopy = (int[])_bytesHot.Clone();
            bytesColdCopy = (int[])_bytesCold.Clone();
            visEngagedCopy = (int[])_visEngaged.Clone();
            visUnengagedCopy = (int[])_visUnengaged.Clone();
            bytesEngagedCopy = (int[])_bytesEngaged.Clone();
            bytesUnengagedCopy = (int[])_bytesUnengaged.Clone();
            Array.Clear(_visHot);
            Array.Clear(_visCold);
            Array.Clear(_visNear);
            Array.Clear(_visFar);
            Array.Clear(_visHotNear);
            Array.Clear(_visHotFar);
            Array.Clear(_bytesHot);
            Array.Clear(_bytesCold);
            Array.Clear(_visEngaged);
            Array.Clear(_visUnengaged);
            Array.Clear(_bytesEngaged);
            Array.Clear(_bytesUnengaged);
            visHotCount = _visHotCount;
            visColdCount = _visColdCount;
            bytesHotCount = _bytesHotCount;
            bytesColdCount = _bytesColdCount;
            visEngagedCount = _visEngagedCount;
            visUnengagedCount = _visUnengagedCount;
            bytesEngagedCount = _bytesEngagedCount;
            bytesUnengagedCount = _bytesUnengagedCount;
            visHotMax = _visHotMax;
            visColdMax = _visColdMax;
            visHotMaxTick = _visHotMaxTick;
            visColdMaxTick = _visColdMaxTick;
            visHotMaxStripe = _visHotMaxStripe;
            visColdMaxStripe = _visColdMaxStripe;
            visNearMax = _visNearMax;
            visFarMax = _visFarMax;
            visHotNearMax = _visHotNearMax;
            visHotFarMax = _visHotFarMax;
            bytesHotMax = _bytesHotMax;
            bytesColdMax = _bytesColdMax;
            bytesHotMaxTick = _bytesHotMaxTick;
            bytesColdMaxTick = _bytesColdMaxTick;
            bytesHotMaxStripe = _bytesHotMaxStripe;
            bytesColdMaxStripe = _bytesColdMaxStripe;
            visEngagedMax = _visEngagedMax;
            visUnengagedMax = _visUnengagedMax;
            visEngagedMaxTick = _visEngagedMaxTick;
            visUnengagedMaxTick = _visUnengagedMaxTick;
            visEngagedMaxStripe = _visEngagedMaxStripe;
            visUnengagedMaxStripe = _visUnengagedMaxStripe;
            bytesEngagedMax = _bytesEngagedMax;
            bytesUnengagedMax = _bytesUnengagedMax;
            bytesEngagedMaxTick = _bytesEngagedMaxTick;
            bytesUnengagedMaxTick = _bytesUnengagedMaxTick;
            bytesEngagedMaxStripe = _bytesEngagedMaxStripe;
            bytesUnengagedMaxStripe = _bytesUnengagedMaxStripe;
            stateMax = _stateMax;
            dgramMax = _dgramMax;
            _visHotCount = 0;
            _visColdCount = 0;
            _bytesHotCount = 0;
            _bytesColdCount = 0;
            _visHotMax = 0;
            _visColdMax = 0;
            _visHotMaxTick = 0;
            _visColdMaxTick = 0;
            _visHotMaxStripe = false;
            _visColdMaxStripe = false;
            _visNearMax = 0;
            _visFarMax = 0;
            _visHotNearMax = 0;
            _visHotFarMax = 0;
            _bytesHotMax = 0;
            _bytesColdMax = 0;
            _bytesHotMaxTick = 0;
            _bytesColdMaxTick = 0;
            _bytesHotMaxStripe = false;
            _bytesColdMaxStripe = false;
            _visEngagedCount = 0;
            _visUnengagedCount = 0;
            _bytesEngagedCount = 0;
            _bytesUnengagedCount = 0;
            _visEngagedMax = 0;
            _visUnengagedMax = 0;
            _visEngagedMaxTick = 0;
            _visUnengagedMaxTick = 0;
            _visEngagedMaxStripe = false;
            _visUnengagedMaxStripe = false;
            _bytesEngagedMax = 0;
            _bytesUnengagedMax = 0;
            _bytesEngagedMaxTick = 0;
            _bytesUnengagedMaxTick = 0;
            _bytesEngagedMaxStripe = false;
            _bytesUnengagedMaxStripe = false;
            _stateMax = 0;
            _dgramMax = 0;
            var now = Stopwatch.GetTimestamp();
            elapsedTicks = now - _lastReportTimestamp;
            _lastReportTimestamp = now;
        }

        long[] mailboxCopy;
        long[] sendCopy;
        int mailboxCount;
        int sendCount;
        lock (_egressLock)
        {
            mailboxCount = _mailboxCount;
            sendCount = _sendCount;
            mailboxCopy = Copy(_mailboxTicks, mailboxCount);
            sendCopy = Copy(_sendTicks, sendCount);
        }

        var stepMs = ToSortedMs(stepCopy);
        var lateMs = ToSortedMs(lateCopy);
        var drainMs = ToSortedMs(drainCopy);
        var gridMs = ToSortedMs(gridCopy);
        var interestMs = ToSortedMs(interestCopy);
        var packMs = ToSortedMs(packCopy);
        var nearMs = ToSortedMs(nearCopy);
        var nearCellMs = ToSortedMs(nearCellCopy);
        var nearHeldMs = ToSortedMs(nearHeldCopy);
        var farMs = ToSortedMs(farCopy);
        var visN = visHotCount + visColdCount;
        var bytesN = bytesHotCount + bytesColdCount;
        var mailboxMs = ToSortedMs(mailboxCopy);
        var sendMs = ToSortedMs(sendCopy);

        var elapsedSec = elapsedTicks / (double)Stopwatch.Frequency;
        if (elapsedSec <= 0)
            elapsedSec = 1;

        var pairs = pairSamples > 0 ? pairsSum / (double)pairSamples : 0;
        var state = pairSamples > 0 ? stateSum / (double)pairSamples : 0;
        var heldPeak = Interlocked.Exchange(ref _ingressHeldPeak, 0);
        var pauses = Interlocked.Exchange(ref _ingressPauseTicks, 0);
        var moveDrop = Interlocked.Exchange(ref _moveDropped, 0);

        var gcPauseMs = (GC.GetTotalPauseDuration() - _lastGcPause).TotalMilliseconds;
        _lastGcPause = GC.GetTotalPauseDuration();
        var alloc = GC.GetTotalAllocatedBytes(false) - _lastAlloc;
        _lastAlloc = GC.GetTotalAllocatedBytes(false);
        var gen2 = GC.CollectionCount(2) - _lastGen2;
        _lastGen2 = GC.CollectionCount(2);

        var w = GameMetrics.ConsumeWindow();
        WinningMax(visHotMax, visHotMaxTick, visHotMaxStripe, visColdMax, visColdMaxTick, visColdMaxStripe,
            out var visMaxTick, out var visMaxStripe);
        WinningMax(bytesHotMax, bytesHotMaxTick, bytesHotMaxStripe, bytesColdMax, bytesColdMaxTick, bytesColdMaxStripe,
            out var bytesMaxTick, out var bytesMaxStripe);

        Console.WriteLine(
            $"tick stats step_ms p50={Pct(stepMs, 0.50):F2} p95={Pct(stepMs, 0.95):F2} p99={Pct(stepMs, 0.99):F2} " +
            $"late_ms p99={Pct(lateMs, 0.99):F2} " +
            $"drain_ms p99={Pct(drainMs, 0.99):F2} grid_ms p99={Pct(gridMs, 0.99):F2} " +
            $"interest_ms p99={Pct(interestMs, 0.99):F2} pack_ms p99={Pct(packMs, 0.99):F2} " +
            $"near_cpu_ms p50={Pct(nearMs, 0.50):F2} p99={Pct(nearMs, 0.99):F2} " +
            $"near_cell_cpu_ms p50={Pct(nearCellMs, 0.50):F2} p99={Pct(nearCellMs, 0.99):F2} " +
            $"near_held_cpu_ms p50={Pct(nearHeldMs, 0.50):F2} p99={Pct(nearHeldMs, 0.99):F2} " +
            $"far_cpu_ms p50={Pct(farMs, 0.50):F2} p99={Pct(farMs, 0.99):F2} " +
            $"egress_mb_ms p50={Pct(mailboxMs, 0.50):F2} p99={Pct(mailboxMs, 0.99):F2} (n={mailboxCount}) " +
            $"send_ms p99={Pct(sendMs, 0.99):F2} (n={sendCount}) " +
            $"send_calls={w.SendSyscalls} send_dgrams={w.SendDatagrams} " +
            $"dgram_rel={w.PackedReliableDatagrams} dgram_state={w.PackedStateDatagrams} dgram_end={w.PackedTickEndDatagrams} " +
            $"bytes_rel={w.PackedReliableBytes} bytes_state={w.PackedStateBytes} bytes_end={w.PackedTickEndBytes} " +
            $"pairs={pairs:F0} state={state:F0} dgrams/s={dgrams / elapsedSec:F0} bytes/s={bytes / elapsedSec:F0} " +
            $"ingress_held_peak={heldPeak} pauses={pauses} move_drop={moveDrop} " +
            $"layer_enq={w.LayerEnqueued} layer_park={w.LayerParked} layer_ooo_drop={w.LayerOooDropped} ooo_max={w.OooMax} " +
            $"rej_q={w.RejectQueued} rej_sent={w.RejectSent} rej_resent={w.RejectResent} rej_skip={w.RejectResendSkipped} " +
            $"rej_hand={w.RejectHandedOff} rej_ack={w.RejectAcked} rej_slow={w.RejectSlow} " +
            $"rej_age_ms p99={w.RejectAgeP99Ms:F0} rej_depth p99={w.RejectDepthP99} " +
            $"nseg_max={w.NsegMax} aged_sent={w.AgedSent} aged_skip={w.AgedSkipped} nseg_trunc={w.NsegTruncated} " +
            $"snapshot_omit={w.SnapshotOmit} slot_replace={w.SlotReplace} " +
            $"gc_pause_ms={gcPauseMs:F2} alloc_B={alloc} ingress_alloc_B={w.IngressAllocBytes} gen2={gen2} udp_fail={w.UdpSendFailed} " +
            $"vis_n={visN} vis_p50={ObserverHist.PercentileSum(visHotCopy, visColdCopy, ObserverHist.VisUppers, 0.50)} " +
            $"vis_p95={ObserverHist.PercentileSum(visHotCopy, visColdCopy, ObserverHist.VisUppers, 0.95)} " +
            $"vis_p99={ObserverHist.PercentileSum(visHotCopy, visColdCopy, ObserverHist.VisUppers, 0.99)} " +
            $"vis_max={Math.Max(visHotMax, visColdMax)} vis_max_tick={visMaxTick} vis_max_stripe={visMaxStripe} " +
            $"vis_hot_n={visHotCount} vis_hot_p99={ObserverHist.Percentile(visHotCopy, ObserverHist.VisUppers, visHotCount, 0.99)} " +
            $"vis_hot_max={visHotMax} vis_cold_n={visColdCount} " +
            $"vis_cold_p99={ObserverHist.Percentile(visColdCopy, ObserverHist.VisUppers, visColdCount, 0.99)} vis_cold_max={visColdMax} " +
            $"vis_near_p99={ObserverHist.Percentile(visNearCopy, ObserverHist.VisUppers, visN, 0.99)} vis_near_max={visNearMax} " +
            $"vis_far_p99={ObserverHist.Percentile(visFarCopy, ObserverHist.VisUppers, visN, 0.99)} vis_far_max={visFarMax} " +
            $"vis_hot_near_p99={ObserverHist.Percentile(visHotNearCopy, ObserverHist.VisUppers, visHotCount, 0.99)} vis_hot_near_max={visHotNearMax} " +
            $"vis_hot_far_p99={ObserverHist.Percentile(visHotFarCopy, ObserverHist.VisUppers, visHotCount, 0.99)} vis_hot_far_max={visHotFarMax} " +
            $"bytes_n={bytesN} bytes_p50={ObserverHist.PercentileSum(bytesHotCopy, bytesColdCopy, ObserverHist.ByteUppers, 0.50)} " +
            $"bytes_p95={ObserverHist.PercentileSum(bytesHotCopy, bytesColdCopy, ObserverHist.ByteUppers, 0.95)} " +
            $"bytes_p99={ObserverHist.PercentileSum(bytesHotCopy, bytesColdCopy, ObserverHist.ByteUppers, 0.99)} " +
            $"bytes_max={Math.Max(bytesHotMax, bytesColdMax)} bytes_max_tick={bytesMaxTick} bytes_max_stripe={bytesMaxStripe} " +
            $"bytes_hot_n={bytesHotCount} bytes_hot_p99={ObserverHist.Percentile(bytesHotCopy, ObserverHist.ByteUppers, bytesHotCount, 0.99)} " +
            $"bytes_hot_max={bytesHotMax} bytes_hot_max_tick={bytesHotMaxTick} bytes_hot_max_stripe={(bytesHotMaxStripe ? 1 : 0)} " +
            $"bytes_cold_n={bytesColdCount} " +
            $"bytes_cold_p99={ObserverHist.Percentile(bytesColdCopy, ObserverHist.ByteUppers, bytesColdCount, 0.99)} bytes_cold_max={bytesColdMax} " +
            $"eng_n={visEngagedCount} eng_vis_p99={ObserverHist.Percentile(visEngagedCopy, ObserverHist.VisUppers, visEngagedCount, 0.99)} " +
            $"eng_vis_max={visEngagedMax} eng_vis_max_tick={visEngagedMaxTick} eng_vis_max_stripe={(visEngagedMaxStripe ? 1 : 0)} " +
            $"eng_bytes_p50={ObserverHist.Percentile(bytesEngagedCopy, ObserverHist.ByteUppers, bytesEngagedCount, 0.50)} " +
            $"eng_bytes_p99={ObserverHist.Percentile(bytesEngagedCopy, ObserverHist.ByteUppers, bytesEngagedCount, 0.99)} " +
            $"eng_bytes_max={bytesEngagedMax} eng_bytes_max_tick={bytesEngagedMaxTick} eng_bytes_max_stripe={(bytesEngagedMaxStripe ? 1 : 0)} " +
            $"uneng_n={visUnengagedCount} uneng_vis_p99={ObserverHist.Percentile(visUnengagedCopy, ObserverHist.VisUppers, visUnengagedCount, 0.99)} " +
            $"uneng_vis_max={visUnengagedMax} uneng_vis_max_tick={visUnengagedMaxTick} uneng_vis_max_stripe={(visUnengagedMaxStripe ? 1 : 0)} " +
            $"uneng_bytes_p50={ObserverHist.Percentile(bytesUnengagedCopy, ObserverHist.ByteUppers, bytesUnengagedCount, 0.50)} " +
            $"uneng_bytes_p99={ObserverHist.Percentile(bytesUnengagedCopy, ObserverHist.ByteUppers, bytesUnengagedCount, 0.99)} " +
            $"uneng_bytes_max={bytesUnengagedMax} uneng_bytes_max_tick={bytesUnengagedMaxTick} uneng_bytes_max_stripe={(bytesUnengagedMaxStripe ? 1 : 0)} " +
            $"state_max={stateMax} dgram_max={dgramMax}");

        foreach (var probe in GameMetrics.DrainProbeLog())
        {
            Console.WriteLine(
                $"layer_reject player={probe.PlayerId} seq={probe.Sequence} created={probe.CreatedTick} " +
                $"ahead={probe.ChunksAhead} ack={probe.AckTick} trimmed={(probe.Trimmed ? 1 : 0)}");
        }
    }

    private static void WinningMax(
        int hot,
        uint hotTick,
        bool hotStripe,
        int cold,
        uint coldTick,
        bool coldStripe,
        out uint tick,
        out int stripe)
    {
        if (hot >= cold)
        {
            tick = hotTick;
            stripe = hotStripe ? 1 : 0;
        }
        else
        {
            tick = coldTick;
            stripe = coldStripe ? 1 : 0;
        }
    }

    private static long[] Copy(long[] src, int count)
    {
        if (count <= 0)
            return Array.Empty<long>();
        var n = Math.Min(count, src.Length);
        var dst = new long[n];
        Array.Copy(src, dst, n);
        return dst;
    }

    private static long[] ToSortedMs(long[] ticks)
    {
        if (ticks.Length == 0)
            return ticks;
        var ms = new long[ticks.Length];
        for (var i = 0; i < ticks.Length; i++)
            ms[i] = (long)(ticks[i] * 1000.0 / Stopwatch.Frequency);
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
