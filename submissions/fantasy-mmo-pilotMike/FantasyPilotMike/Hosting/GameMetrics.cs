using System.Collections.Concurrent;
using System.Diagnostics.Metrics;
using FantasyPilotMike.Contracts;

namespace FantasyPilotMike.Hosting;

/// <summary>
/// Process-wide meters for the LAYER reject funnel.
/// The tick thread flushes once per Step. Ingress and egress increment with
/// Interlocked. Instruments carry no session, player, or sequence tags.
/// </summary>
public static class GameMetrics
{
    public const string MeterName = "FantasyPilotMike";

    private static readonly Meter Meter = new(MeterName, "1.0.0");

    private static readonly double[] AgeEdges = [50, 100, 250, 500, 1000, 2000, 5000];
    private static readonly double[] DepthEdges = [1, 2, 4, 8, 16, 32, 64, 128, 256];

    private static readonly Histogram<double> StepMs = CreateMsHistogram("tick_step_ms");
    private static readonly Histogram<double> LateMs = CreateMsHistogram("tick_lateness_ms");
    private static readonly Histogram<double> MailboxMs = CreateMsHistogram("egress_mailbox_ms");
    private static readonly Histogram<double> SendMs = CreateMsHistogram("egress_send_ms");
    private static readonly Histogram<double> DrainMs = CreateMsHistogram("tick_drain_ms");
    private static readonly Histogram<double> GridMs = CreateMsHistogram("tick_grid_ms");
    private static readonly Histogram<double> InterestMs = CreateMsHistogram("tick_interest_ms");
    private static readonly Histogram<double> PackMs = CreateMsHistogram("tick_pack_ms");
    private static readonly Histogram<double> RejectAgeMs = Meter.CreateHistogram<double>(
        "reject_age_ms",
        unit: "ms",
        description: "LAYER REJECT apply tick to cumulative ack.",
        advice: new InstrumentAdvice<double> { HistogramBucketBoundaries = AgeEdges });
    private static readonly Histogram<int> RejectDepth = Meter.CreateHistogram<int>(
        "reject_outbound_depth",
        description: "Unacked reliable sequences ahead of a new LAYER REJECT chunk.",
        advice: new InstrumentAdvice<int>
        {
            HistogramBucketBoundaries = [1, 2, 4, 8, 16, 32, 64, 128, 256],
        });
    private static readonly Histogram<long> RejectUnackedBytes = Meter.CreateHistogram<long>(
        "reject_unacked_bytes",
        unit: "By",
        description: "Unacked reliable bytes when a LAYER REJECT chunk is queued.");
    private static readonly Histogram<int> NsegMaxHist = Meter.CreateHistogram<int>(
        "tick_nseg_max",
        description: "Largest nseg in the tick, before the wire byte cast.",
        advice: new InstrumentAdvice<int>
        {
            HistogramBucketBoundaries = [1, 2, 4, 8, 16, 32, 64, 128, 256],
        });

    private static long _layerEnqueued;
    private static long _layerDuplicate;
    private static long _layerOooBuffered;
    private static long _layerOooDropped;
    private static long _oooEvictRecvAdvance;
    private static long _layerParked;
    private static long _layerApplied;
    private static long _layerDroppedClosing;
    private static long _rejectQueued;
    private static long _rejectPacked;
    private static long _rejectSent;
    private static long _rejectResent;
    private static long _rejectResendSkipped;
    private static long _rejectHandedOff;
    private static long _rejectAcked;
    private static long _rejectDroppedUnacked;
    private static long _rejectSlow;
    private static long _nsegTruncated;
    private static long _agedSent;
    private static long _agedSkipped;
    private static long _snapshotOmit;
    private static long _slotReplace;
    private static long _ingressDatagrams;
    private static long _ingressAllocBytes;
    private static long _moveDropped;
    private static long _reliablePauses;
    internal readonly record struct SendSnapshot(
        long Syscalls, long Datagrams, long Failed, long Ingress,
        long Rel, long State, long End, long RelB, long StateB, long EndB);

    /// <summary>Cumulative send and pack counters for <see cref="StdoutStats"/>.</summary>
    internal static SendSnapshot SnapshotSend() => new(
        Volatile.Read(ref _sendSyscalls), Volatile.Read(ref _sendDatagrams),
        Volatile.Read(ref _udpSendFailed), Volatile.Read(ref _ingressDatagrams),
        Volatile.Read(ref _packedReliableDatagrams), Volatile.Read(ref _packedStateDatagrams),
        Volatile.Read(ref _packedTickEndDatagrams), Volatile.Read(ref _packedReliableBytes),
        Volatile.Read(ref _packedStateBytes), Volatile.Read(ref _packedTickEndBytes));

    private static long _udpSendFailed;
    private static long _sendSyscalls;
    private static long _sendDatagrams;
    private static long _packedReliableDatagrams;
    private static long _packedStateDatagrams;
    private static long _packedTickEndDatagrams;
    private static long _packedReliableBytes;
    private static long _packedStateBytes;
    private static long _packedTickEndBytes;
    private static int _heldDepth;
    private static int _oooMaxWindow;
    private static int _oooMaxLifetime;
    private static int _nsegMaxWindow;
    private static int _nsegMaxLifetime;

    private static readonly long[] AgeBuckets = new long[AgeEdges.Length + 1];
    private static readonly long[] DepthBuckets = new long[DepthEdges.Length + 1];
    private static readonly long[] AgeMarked = new long[AgeEdges.Length + 1];
    private static readonly long[] DepthMarked = new long[DepthEdges.Length + 1];

    private static long _markLayerEnqueued;
    private static long _markLayerDuplicate;
    private static long _markLayerOooBuffered;
    private static long _markLayerOooDropped;
    private static long _markOooEvict;
    private static long _markLayerParked;
    private static long _markLayerApplied;
    private static long _markLayerDroppedClosing;
    private static long _markRejectQueued;
    private static long _markRejectPacked;
    private static long _markRejectSent;
    private static long _markRejectResent;
    private static long _markRejectResendSkipped;
    private static long _markRejectHandedOff;
    private static long _markRejectAcked;
    private static long _markRejectDropped;
    private static long _markRejectSlow;
    private static long _markNsegTruncated;
    private static long _markAgedSent;
    private static long _markAgedSkipped;
    private static long _markSnapshotOmit;
    private static long _markSlotReplace;
    private static long _markIngressDatagrams;
    private static long _markIngressAllocBytes;
    private static long _markMoveDropped;
    private static long _markReliablePauses;
    private static long _markUdpSendFailed;
    private static long _markSendSyscalls;
    private static long _markSendDatagrams;
    private static long _markPackedReliableDatagrams;
    private static long _markPackedStateDatagrams;
    private static long _markPackedTickEndDatagrams;
    private static long _markPackedReliableBytes;
    private static long _markPackedStateBytes;
    private static long _markPackedTickEndBytes;

    static GameMetrics()
    {
        Counter("layer_enqueued", () => Volatile.Read(ref _layerEnqueued));
        Counter("layer_duplicate", () => Volatile.Read(ref _layerDuplicate));
        Counter("layer_ooo_buffered", () => Volatile.Read(ref _layerOooBuffered));
        Counter("layer_ooo_dropped", () => Volatile.Read(ref _layerOooDropped));
        Counter("ooo_evict_recv_advance", () => Volatile.Read(ref _oooEvictRecvAdvance));
        Counter("layer_parked", () => Volatile.Read(ref _layerParked));
        Counter("layer_applied", () => Volatile.Read(ref _layerApplied));
        Counter("layer_dropped_closing", () => Volatile.Read(ref _layerDroppedClosing));
        Counter("reject_queued", () => Volatile.Read(ref _rejectQueued));
        Counter("reject_packed", () => Volatile.Read(ref _rejectPacked));
        Counter("reject_sent", () => Volatile.Read(ref _rejectSent));
        Counter("reject_resent", () => Volatile.Read(ref _rejectResent));
        Counter("reject_resend_skipped", () => Volatile.Read(ref _rejectResendSkipped));
        Counter("reject_handed_off", () => Volatile.Read(ref _rejectHandedOff));
        Counter("reject_acked", () => Volatile.Read(ref _rejectAcked));
        Counter("reject_dropped_unacked", () => Volatile.Read(ref _rejectDroppedUnacked));
        Counter("reject_age_over_2000ms", () => Volatile.Read(ref _rejectSlow));
        Counter("nseg_truncated", () => Volatile.Read(ref _nsegTruncated));
        Counter("aged_sent", () => Volatile.Read(ref _agedSent));
        Counter("aged_skipped", () => Volatile.Read(ref _agedSkipped));
        Counter("snapshot_omit", () => Volatile.Read(ref _snapshotOmit));
        Counter("slot_replace", () => Volatile.Read(ref _slotReplace));
        Counter("ingress_datagrams", () => Volatile.Read(ref _ingressDatagrams));
        Counter("ingress_alloc_bytes", () => Volatile.Read(ref _ingressAllocBytes), "By");
        Counter("move_dropped", () => Volatile.Read(ref _moveDropped));
        Counter("reliable_pauses", () => Volatile.Read(ref _reliablePauses));
        Counter("udp_send_failed", () => Volatile.Read(ref _udpSendFailed));
        Counter("egress_send_syscalls", () => Volatile.Read(ref _sendSyscalls));
        Counter("egress_send_datagrams", () => Volatile.Read(ref _sendDatagrams));
        Counter("packed_dgrams_reliable", () => Volatile.Read(ref _packedReliableDatagrams));
        Counter("packed_dgrams_state", () => Volatile.Read(ref _packedStateDatagrams));
        Counter("packed_dgrams_tick_end", () => Volatile.Read(ref _packedTickEndDatagrams));
        Counter("packed_bytes_reliable", () => Volatile.Read(ref _packedReliableBytes), "By");
        Counter("packed_bytes_state", () => Volatile.Read(ref _packedStateBytes), "By");
        Counter("packed_bytes_tick_end", () => Volatile.Read(ref _packedTickEndBytes), "By");
        Meter.CreateObservableGauge(
            "ingress_held_depth",
            () => Volatile.Read(ref _heldDepth),
            description: "High-water of datagrams held while the reliable lane is paused.");
        Meter.CreateObservableGauge(
            "ooo_depth_max",
            () => Volatile.Read(ref _oooMaxLifetime),
            description: "Largest out-of-order buffer seen since process start.");
        Meter.CreateObservableGauge(
            "nseg_max_lifetime",
            () => Volatile.Read(ref _nsegMaxLifetime),
            description: "Largest nseg seen since process start, before the wire byte cast.");
    }

    internal static long RejectQueued => Volatile.Read(ref _rejectQueued);
    internal static long RejectSent => Volatile.Read(ref _rejectSent);
    internal static long RejectResent => Volatile.Read(ref _rejectResent);
    internal static long RejectAcked => Volatile.Read(ref _rejectAcked);

    /// <summary>One LAYER REJECT chunk, logged once when it is acked or still unacked after 2 seconds.</summary>
    internal readonly record struct LayerRejectProbe(
        uint PlayerId,
        uint Sequence,
        uint CreatedTick,
        int ChunksAhead,
        uint AckTick,
        bool Trimmed);

    private static readonly ConcurrentQueue<LayerRejectProbe> ProbeLog = new();

    internal static void ResetForTests()
    {
        Set(ref _layerEnqueued, ref _markLayerEnqueued);
        Set(ref _layerDuplicate, ref _markLayerDuplicate);
        Set(ref _layerOooBuffered, ref _markLayerOooBuffered);
        Set(ref _layerOooDropped, ref _markLayerOooDropped);
        Set(ref _oooEvictRecvAdvance, ref _markOooEvict);
        Set(ref _layerParked, ref _markLayerParked);
        Set(ref _layerApplied, ref _markLayerApplied);
        Set(ref _layerDroppedClosing, ref _markLayerDroppedClosing);
        Set(ref _rejectQueued, ref _markRejectQueued);
        Set(ref _rejectPacked, ref _markRejectPacked);
        Set(ref _rejectSent, ref _markRejectSent);
        Set(ref _rejectResent, ref _markRejectResent);
        Set(ref _rejectResendSkipped, ref _markRejectResendSkipped);
        Set(ref _rejectHandedOff, ref _markRejectHandedOff);
        Set(ref _rejectAcked, ref _markRejectAcked);
        Set(ref _rejectDroppedUnacked, ref _markRejectDropped);
        Set(ref _rejectSlow, ref _markRejectSlow);
        Set(ref _nsegTruncated, ref _markNsegTruncated);
        Set(ref _agedSent, ref _markAgedSent);
        Set(ref _agedSkipped, ref _markAgedSkipped);
        Set(ref _snapshotOmit, ref _markSnapshotOmit);
        Set(ref _slotReplace, ref _markSlotReplace);
        Set(ref _ingressDatagrams, ref _markIngressDatagrams);
        Set(ref _ingressAllocBytes, ref _markIngressAllocBytes);
        Set(ref _moveDropped, ref _markMoveDropped);
        Set(ref _reliablePauses, ref _markReliablePauses);
        Set(ref _udpSendFailed, ref _markUdpSendFailed);
        Set(ref _sendSyscalls, ref _markSendSyscalls);
        Set(ref _sendDatagrams, ref _markSendDatagrams);
        Set(ref _packedReliableDatagrams, ref _markPackedReliableDatagrams);
        Set(ref _packedStateDatagrams, ref _markPackedStateDatagrams);
        Set(ref _packedTickEndDatagrams, ref _markPackedTickEndDatagrams);
        Set(ref _packedReliableBytes, ref _markPackedReliableBytes);
        Set(ref _packedStateBytes, ref _markPackedStateBytes);
        Set(ref _packedTickEndBytes, ref _markPackedTickEndBytes);
        Volatile.Write(ref _heldDepth, 0);
        Volatile.Write(ref _oooMaxWindow, 0);
        Volatile.Write(ref _oooMaxLifetime, 0);
        Volatile.Write(ref _nsegMaxWindow, 0);
        Volatile.Write(ref _nsegMaxLifetime, 0);
        Array.Clear(AgeBuckets);
        Array.Clear(DepthBuckets);
        Array.Clear(AgeMarked);
        Array.Clear(DepthMarked);
        while (ProbeLog.TryDequeue(out _))
        {
        }
    }

    internal static void NoteLayerEnqueued() => Interlocked.Increment(ref _layerEnqueued);

    internal static void NoteIngressDatagram() => Interlocked.Increment(ref _ingressDatagrams);

    internal static void NoteIngressAlloc(int bytes)
    {
        if (bytes > 0)
            Interlocked.Add(ref _ingressAllocBytes, bytes);
    }

    internal static void NoteMoveDropped() => Interlocked.Increment(ref _moveDropped);

    internal static void NoteReliablePause() => Interlocked.Increment(ref _reliablePauses);

    internal static void NoteHeldDepth(int depth) => Raise(ref _heldDepth, depth);

    internal static void NoteUdpSendFailed(int count = 1)
    {
        if (count > 0)
            Interlocked.Add(ref _udpSendFailed, count);
    }

    internal static void NoteSendBatch(int syscalls, int datagrams)
    {
        if (syscalls > 0)
            Interlocked.Add(ref _sendSyscalls, syscalls);
        if (datagrams > 0)
            Interlocked.Add(ref _sendDatagrams, datagrams);
    }

    internal static void NoteSlotReplace() => Interlocked.Increment(ref _slotReplace);

    internal static void NoteRejectHandedOff(int frames)
    {
        if (frames > 0)
            Interlocked.Add(ref _rejectHandedOff, frames);
    }

    internal static void NoteRejectDropped(int frames)
    {
        if (frames > 0)
            Interlocked.Add(ref _rejectDroppedUnacked, frames);
    }

    internal static void NoteLayerRejectProbe(LayerRejectProbe probe) => ProbeLog.Enqueue(probe);

    internal static LayerRejectProbe[] ProbeLogForTests() => ProbeLog.ToArray();

    internal static List<LayerRejectProbe> DrainProbeLog()
    {
        var drained = new List<LayerRejectProbe>();
        while (ProbeLog.TryDequeue(out var probe))
            drained.Add(probe);
        return drained;
    }

    internal static void NoteRejectAcked(int frames, uint createdTick, uint ackTick)
    {
        if (frames <= 0)
            return;
        Interlocked.Add(ref _rejectAcked, frames);
        var ageMs = (ackTick - createdTick) * (double)ProtocolConstants.TickIntervalMs;
        RejectAgeMs.Record(ageMs);
        Interlocked.Increment(ref AgeBuckets[Bucket(ageMs, AgeEdges)]);
        if (ageMs > 2000)
            Interlocked.Add(ref _rejectSlow, frames);
    }

    internal static void RecordRejectChunk(int depthAhead, long unackedBytes)
    {
        RejectDepth.Record(depthAhead);
        RejectUnackedBytes.Record(unackedBytes);
        Interlocked.Increment(ref DepthBuckets[Bucket(depthAhead, DepthEdges)]);
    }

    internal static void RecordTickDurations(long stepTicks, long latenessTicks)
    {
        StepMs.Record(TicksToMs(stepTicks));
        LateMs.Record(TicksToMs(latenessTicks));
    }

    internal static void RecordMailbox(long ticks) => MailboxMs.Record(TicksToMs(ticks));

    internal static void RecordSend(long ticks) => SendMs.Record(TicksToMs(ticks));

    internal static void RecordStepPhases(long drainTicks, long gridTicks, long interestTicks, long packTicks)
    {
        DrainMs.Record(TicksToMs(drainTicks));
        GridMs.Record(TicksToMs(gridTicks));
        InterestMs.Record(TicksToMs(interestTicks));
        PackMs.Record(TicksToMs(packTicks));
    }

    internal static void NoteOooDepth(int depth)
    {
        Raise(ref _oooMaxWindow, depth);
        Raise(ref _oooMaxLifetime, depth);
    }

    internal static void FlushTick(in TickCounts counts)
    {
        Add(ref _layerDuplicate, counts.LayerDuplicate);
        Add(ref _layerOooBuffered, counts.LayerOooBuffered);
        Add(ref _layerOooDropped, counts.LayerOooDropped);
        Add(ref _oooEvictRecvAdvance, counts.OooEvictRecvAdvance);
        Add(ref _layerParked, counts.LayerParked);
        Add(ref _layerApplied, counts.LayerApplied);
        Add(ref _layerDroppedClosing, counts.LayerDroppedClosing);
        Add(ref _rejectQueued, counts.RejectQueued);
        Add(ref _rejectPacked, counts.RejectPacked);
        Add(ref _rejectSent, counts.RejectSent);
        Add(ref _rejectResent, counts.RejectResent);
        Add(ref _rejectResendSkipped, counts.RejectResendSkipped);
        Add(ref _nsegTruncated, counts.NsegTruncated);
        Add(ref _agedSent, counts.AgedSent);
        Add(ref _agedSkipped, counts.AgedSkipped);
        Add(ref _snapshotOmit, counts.SnapshotOmit);
        Add(ref _packedReliableDatagrams, counts.ReliableDatagrams);
        Add(ref _packedStateDatagrams, counts.StateDatagrams);
        Add(ref _packedTickEndDatagrams, counts.TickEndDatagrams);
        Add(ref _packedReliableBytes, counts.ReliableBytes);
        Add(ref _packedStateBytes, counts.StateBytes);
        Add(ref _packedTickEndBytes, counts.TickEndBytes);
        NsegMaxHist.Record(counts.MaxNseg);
        Raise(ref _nsegMaxWindow, counts.MaxNseg);
        Raise(ref _nsegMaxLifetime, counts.MaxNseg);
    }

    internal static Window ConsumeWindow()
    {
        var age = DeltaBuckets(AgeBuckets, AgeMarked);
        var depth = DeltaBuckets(DepthBuckets, DepthMarked);
        return new Window
        {
            LayerEnqueued = Delta(ref _layerEnqueued, ref _markLayerEnqueued),
            LayerDuplicate = Delta(ref _layerDuplicate, ref _markLayerDuplicate),
            LayerOooBuffered = Delta(ref _layerOooBuffered, ref _markLayerOooBuffered),
            LayerOooDropped = Delta(ref _layerOooDropped, ref _markLayerOooDropped),
            OooEvictRecvAdvance = Delta(ref _oooEvictRecvAdvance, ref _markOooEvict),
            LayerParked = Delta(ref _layerParked, ref _markLayerParked),
            LayerApplied = Delta(ref _layerApplied, ref _markLayerApplied),
            LayerDroppedClosing = Delta(ref _layerDroppedClosing, ref _markLayerDroppedClosing),
            RejectQueued = Delta(ref _rejectQueued, ref _markRejectQueued),
            RejectPacked = Delta(ref _rejectPacked, ref _markRejectPacked),
            RejectSent = Delta(ref _rejectSent, ref _markRejectSent),
            RejectResent = Delta(ref _rejectResent, ref _markRejectResent),
            RejectResendSkipped = Delta(ref _rejectResendSkipped, ref _markRejectResendSkipped),
            RejectHandedOff = Delta(ref _rejectHandedOff, ref _markRejectHandedOff),
            RejectAcked = Delta(ref _rejectAcked, ref _markRejectAcked),
            RejectDroppedUnacked = Delta(ref _rejectDroppedUnacked, ref _markRejectDropped),
            RejectSlow = Delta(ref _rejectSlow, ref _markRejectSlow),
            NsegTruncated = Delta(ref _nsegTruncated, ref _markNsegTruncated),
            AgedSent = Delta(ref _agedSent, ref _markAgedSent),
            AgedSkipped = Delta(ref _agedSkipped, ref _markAgedSkipped),
            SnapshotOmit = Delta(ref _snapshotOmit, ref _markSnapshotOmit),
            SlotReplace = Delta(ref _slotReplace, ref _markSlotReplace),
            IngressDatagrams = Delta(ref _ingressDatagrams, ref _markIngressDatagrams),
            IngressAllocBytes = Delta(ref _ingressAllocBytes, ref _markIngressAllocBytes),
            MoveDropped = Delta(ref _moveDropped, ref _markMoveDropped),
            ReliablePauses = Delta(ref _reliablePauses, ref _markReliablePauses),
            UdpSendFailed = Delta(ref _udpSendFailed, ref _markUdpSendFailed),
            SendSyscalls = Delta(ref _sendSyscalls, ref _markSendSyscalls),
            SendDatagrams = Delta(ref _sendDatagrams, ref _markSendDatagrams),
            PackedReliableDatagrams = Delta(ref _packedReliableDatagrams, ref _markPackedReliableDatagrams),
            PackedStateDatagrams = Delta(ref _packedStateDatagrams, ref _markPackedStateDatagrams),
            PackedTickEndDatagrams = Delta(ref _packedTickEndDatagrams, ref _markPackedTickEndDatagrams),
            PackedReliableBytes = Delta(ref _packedReliableBytes, ref _markPackedReliableBytes),
            PackedStateBytes = Delta(ref _packedStateBytes, ref _markPackedStateBytes),
            PackedTickEndBytes = Delta(ref _packedTickEndBytes, ref _markPackedTickEndBytes),
            OooMax = Interlocked.Exchange(ref _oooMaxWindow, 0),
            NsegMax = Interlocked.Exchange(ref _nsegMaxWindow, 0),
            RejectAgeP99Ms = Percentile(age, AgeEdges, 0.99),
            RejectDepthP99 = (long)Percentile(depth, DepthEdges, 0.99),
        };
    }

    private static Histogram<double> CreateMsHistogram(string name) =>
        Meter.CreateHistogram<double>(
            name,
            unit: "ms",
            advice: new InstrumentAdvice<double>
            {
                HistogramBucketBoundaries = [0.05, 0.1, 0.5, 1, 2, 5, 10, 20, 50, 100],
            });

    private static void Counter(string name, Func<long> read, string? unit = null) =>
        Meter.CreateObservableCounter(name, read, unit: unit);

    private static void Set(ref long value, ref long mark)
    {
        Volatile.Write(ref value, 0);
        Volatile.Write(ref mark, 0);
    }

    private static void Add(ref long target, int delta)
    {
        if (delta != 0)
            Interlocked.Add(ref target, delta);
    }

    private static long Delta(ref long value, ref long mark)
    {
        var now = Volatile.Read(ref value);
        var prev = Interlocked.Exchange(ref mark, now);
        return now - prev;
    }

    private static long[] DeltaBuckets(long[] values, long[] marked)
    {
        var delta = new long[values.Length];
        for (var i = 0; i < values.Length; i++)
        {
            var now = Volatile.Read(ref values[i]);
            var prev = Interlocked.Exchange(ref marked[i], now);
            delta[i] = now - prev;
        }

        return delta;
    }

    private static void Raise(ref int target, int value)
    {
        var cur = Volatile.Read(ref target);
        while (value > cur)
        {
            var prev = Interlocked.CompareExchange(ref target, value, cur);
            if (prev == cur)
                return;
            cur = prev;
        }
    }

    private static int Bucket(double value, double[] edges)
    {
        for (var i = 0; i < edges.Length; i++)
        {
            if (value <= edges[i])
                return i;
        }

        return edges.Length;
    }

    private static double Percentile(long[] buckets, double[] edges, double p)
    {
        long total = 0;
        foreach (var n in buckets)
            total += n;
        if (total <= 0)
            return 0;

        var target = (long)Math.Ceiling(p * total);
        long cum = 0;
        for (var i = 0; i < buckets.Length; i++)
        {
            cum += buckets[i];
            if (cum >= target)
                return i < edges.Length ? edges[i] : edges[^1];
        }

        return edges[^1];
    }

    private static double TicksToMs(long ticks) => ticks * 1000.0 / System.Diagnostics.Stopwatch.Frequency;

    internal struct TickCounts
    {
        public int LayerDuplicate;
        public int LayerOooBuffered;
        public int LayerOooDropped;
        public int OooEvictRecvAdvance;
        public int LayerParked;
        public int LayerApplied;
        public int LayerDroppedClosing;
        public int RejectQueued;
        public int RejectPacked;
        public int RejectSent;
        public int RejectResent;
        public int RejectResendSkipped;
        public int NsegTruncated;
        public int AgedSent;
        public int AgedSkipped;
        public int SnapshotOmit;
        public int MaxNseg;
        public int ReliableDatagrams;
        public int StateDatagrams;
        public int TickEndDatagrams;
        public int ReliableBytes;
        public int StateBytes;
        public int TickEndBytes;
    }

    internal struct Window
    {
        public long LayerEnqueued;
        public long LayerDuplicate;
        public long LayerOooBuffered;
        public long LayerOooDropped;
        public long OooEvictRecvAdvance;
        public long LayerParked;
        public long LayerApplied;
        public long LayerDroppedClosing;
        public long RejectQueued;
        public long RejectPacked;
        public long RejectSent;
        public long RejectResent;
        public long RejectResendSkipped;
        public long RejectHandedOff;
        public long RejectAcked;
        public long RejectDroppedUnacked;
        public long RejectSlow;
        public long NsegTruncated;
        public long AgedSent;
        public long AgedSkipped;
        public long SnapshotOmit;
        public long SlotReplace;
        public long IngressDatagrams;
        public long IngressAllocBytes;
        public long MoveDropped;
        public long ReliablePauses;
        public long UdpSendFailed;
        public long SendSyscalls;
        public long SendDatagrams;
        public long PackedReliableDatagrams;
        public long PackedStateDatagrams;
        public long PackedTickEndDatagrams;
        public long PackedReliableBytes;
        public long PackedStateBytes;
        public long PackedTickEndBytes;
        public int OooMax;
        public int NsegMax;
        public double RejectAgeP99Ms;
        public long RejectDepthP99;
    }
}
