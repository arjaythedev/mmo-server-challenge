using System.Buffers.Binary;
using System.Runtime.InteropServices;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Game;
using FantasyPilotMike.Hosting;
using FantasyPilotMike.Net;
using FantasyPilotMike.Transport;

namespace FantasyPilotMike.Simulation;

/// <summary>
/// Tick-thread snapshot packing: port batches, interest-worker scratch, reliable chunk emit,
/// and STATE/TICK_END datagram assembly. Does not send sockets.
/// </summary>
internal sealed class SnapshotPacker
{
    /// <summary>
    /// Sessions a worker takes before asking for another range. Matches the reference
    /// fan-out minimum so a crowded observer does not pin one core for the rest of a port.
    /// </summary>
    internal const int InterestChunk = 16;

    private readonly PortBatchPool _pool = new();
    private readonly PortBatch[] _packed = new PortBatch[ProtocolConstants.PortCount];
    private readonly PortScratch[] _scratch;
    private readonly PortScratch[] _interestWorkers;
    private readonly List<int>[] _portSlots;
    private readonly List<int> _interestSlots = new(256);

    public SnapshotPacker()
    {
        _scratch = new PortScratch[ProtocolConstants.PortCount];
        _portSlots = new List<int>[ProtocolConstants.PortCount];
        for (var i = 0; i < ProtocolConstants.PortCount; i++)
        {
            _scratch[i] = new PortScratch();
            _portSlots[i] = new List<int>(64);
        }

        var workers = Math.Max(1, Environment.ProcessorCount);
        _interestWorkers = new PortScratch[workers];
        for (var i = 0; i < workers; i++)
            _interestWorkers[i] = new PortScratch();
    }

    internal PortBatchPool Pool => _pool;

    internal PortBatch[] Packed => _packed;

    internal PortScratch[] Scratch => _scratch;

    internal PortScratch[] InterestWorkers => _interestWorkers;

    internal List<int>[] PortSlots => _portSlots;

    internal List<int> InterestSlots => _interestSlots;

    internal static bool IsHotspotOnlyFrame(ReadOnlySpan<byte> body)
    {
        if (body.Length < 3)
            return false;
        var len = body[0] | (body[1] << 8);
        return 2 + len == body.Length && body[2] == Opcodes.Hotspot;
    }

    /// <summary>Count LAYER REJECT frames in a reliable body. No allocation.</summary>
    internal static int CountLayerRejects(ReadOnlySpan<byte> body)
    {
        var layerRejects = 0;
        var cursor = 0;
        while (cursor + 2 <= body.Length)
        {
            var len = body[cursor] | (body[cursor + 1] << 8);
            var frame = cursor + 2;
            if (len < 1 || frame + len > body.Length)
                break;
            if (body[frame] == Opcodes.Reject
                && len >= 3
                && body[frame + 1] == Opcodes.Layer)
                layerRejects++;
            cursor = frame + len;
        }

        return layerRejects;
    }

    /// <summary>Split frame bytes into ≤ REL_MAX chunks on frame boundaries.</summary>
    internal static void SplitReliableChunks(ReadOnlySpan<byte> frames, List<(int Offset, int Length)> chunks)
    {
        chunks.Clear();
        var start = 0;
        var cursor = 0;
        while (cursor < frames.Length)
        {
            if (frames.Length - cursor < 2)
                break;
            var len = frames[cursor] | (frames[cursor + 1] << 8);
            var frameBytes = 2 + len;
            if (cursor + frameBytes > frames.Length)
                break;

            if (cursor > start && (cursor + frameBytes - start) > ProtocolConstants.ReliableGroupMaxBytes)
            {
                chunks.Add((start, cursor - start));
                start = cursor;
            }

            cursor += frameBytes;
        }

        if (cursor > start)
            chunks.Add((start, cursor - start));
    }

    /// <summary>MERGE_REL=0 keeps STATE out of reliable datagrams (A/B switch).</summary>
    internal static bool MergeReliable { get; set; } =
        Environment.GetEnvironmentVariable("MERGE_REL") != "0";

    /// <summary>TRAIN_SEND=0 keeps the legacy per-datagram pinned slots (A/B and rollback switch).</summary>
    internal static bool TrainSend { get; set; } =
        Environment.GetEnvironmentVariable("TRAIN_SEND") != "0";

    private struct TrainCursor
    {
        public int TrainStart;
        public int SegStart;
        public int Cursor;
        public int SegCount;
    }

    private const byte TrainKindReliable = 1;
    private const byte TrainKindState = 2;
    private const byte TrainKindTail = 3;

    private static int TrainSegmentSize => PortBatch.TrainSegmentBytes;

    private static void OpenTrainSegment(
        PortBatch batch,
        ref TrainCursor cur,
        Span<int> segStarts,
        SessionRow row,
        uint tick,
        uint relNext)
    {
        var segSize = TrainSegmentSize;
        int segStart;
        if (cur.SegCount > 0)
            segStart = segStarts[cur.SegCount - 1] + segSize;
        else
        {
            cur.TrainStart = batch.TrainLength;
            segStart = cur.TrainStart;
        }

        batch.EnsureTrainCapacity(segStart + segSize);
        if (cur.SegCount > 0 && cur.Cursor < segStart)
            batch.TrainBuffer.AsSpan(cur.Cursor, segStart - cur.Cursor).Clear();

        cur.SegStart = segStart;
        segStarts[cur.SegCount++] = segStart;
        cur.Cursor = segStart + ProtocolConstants.DataHeaderBytes;
        Wire.WriteDataHeader(
            batch.TrainBuffer.AsSpan(segStart, ProtocolConstants.DataHeaderBytes),
            row.SessionId,
            row.RecvNext,
            tick,
            relNext,
            0,
            0,
            0);
    }

    /// <summary>
    /// One viewer's tick as contiguous equal-size GSO segments: reliable chunks at the front,
    /// STATE records copied from grid order, TICK_END last. Only non-final segments are zero-padded.
    /// </summary>
    internal void EmitTrain(
        World world,
        PortBatch batch,
        SessionRow row,
        uint tick,
        uint relNext,
        PortScratch scratch,
        ReadOnlySpan<byte> tail,
        int tailExtra)
    {
        var cap = ProtocolConstants.MaxDatagramsPerTick;
        var dueCount = scratch.Due.Count;
        var stateCount = row.StateCount;
        var nearCount = row.StateNearCount;
        var stateSegs = SegmentsFor(stateCount, tailExtra);
        if (dueCount + stateSegs > cap)
        {
            var room = Math.Max(0, cap - dueCount);
            var fitted = FitStateRecords(nearCount, stateCount, room, tailExtra);
            if (fitted < stateCount)
                scratch.Counts.SnapshotOmit = 1;
            stateCount = fitted;
        }

        if (stateCount > nearCount && row.FarPackedGeneration != batch.Generation)
        {
            row.FarPriorGeneration = row.FarPackedGeneration;
            row.FarPackedGeneration = batch.Generation;
        }

        var reliableToPack = Math.Min(dueCount, cap);
        if (dueCount > reliableToPack)
        {
            scratch.Counts.NsegTruncated++;
            scratch.Counts.AgedSkipped += dueCount - reliableToPack;
        }
        if (dueCount > scratch.MaxReliable)
            scratch.MaxReliable = dueCount;

        // Per-port scratch arrays, all-zero on entry (cleared up to nseg at the end), instead of a
        // stackalloc plus clear for every viewer every tick.
        Span<int> segStarts = scratch.SegStarts;
        Span<byte> segKinds = scratch.SegKinds;
        var cur = default(TrainCursor);

        // Reliable chunks go at the front of the train. A chunk never straddles a segment.
        for (var i = 0; i < reliableToPack; i++)
        {
            var index = scratch.Due[i];
            var queued = row.Outbound[index];
            var need = 6 + queued.Length;
            if (cur.SegCount == 0
                || cur.Cursor + need > cur.SegStart + TrainSegmentSize)
            {
                if (cur.SegCount == 0 || cur.Cursor > cur.SegStart + ProtocolConstants.DataHeaderBytes)
                    OpenTrainSegment(batch, ref cur, segStarts, row, tick, relNext);
            }

            if (cur.Cursor + need > cur.SegStart + TrainSegmentSize)
                throw new InvalidOperationException("Reliable chunk does not fit one train segment.");

            var seg = cur.SegCount - 1;
            var buf = batch.TrainBuffer;
            var at = cur.Cursor;
            Wire.WriteU32(buf.AsSpan(at), queued.Seq);
            Wire.WriteU16(buf.AsSpan(at + 4), (ushort)queued.Length);
            queued.Body.AsSpan(0, queued.Length).CopyTo(buf.AsSpan(at + 6));
            cur.Cursor = at + need;
            var nrel = BinaryPrimitives.ReadUInt16LittleEndian(buf.AsSpan(cur.SegStart + 19, 2));
            BinaryPrimitives.WriteUInt16LittleEndian(buf.AsSpan(cur.SegStart + 19, 2), (ushort)(nrel + 1));
            if (segKinds[seg] == 0)
                segKinds[seg] = TrainKindReliable;
            if (queued.LayerRejectFrames > 0)
                batch.LayerRejectFrames += queued.LayerRejectFrames;
            NotePacked(row, index, tick, batch.Generation, scratch);
        }

        // STATE records fill the remaining room after any reliable prefix, then fresh segments.
        var gridIds = row.StateGrid;
        var records = world.Spatial.Records;
        var recordOffset = 0;
        while (recordOffset < stateCount)
        {
            if (cur.SegCount == 0)
            {
                OpenTrainSegment(batch, ref cur, segStarts, row, tick, relNext);
            }
            else if (!MergeReliable && cur.Cursor > cur.SegStart + ProtocolConstants.DataHeaderBytes
                && segKinds[cur.SegCount - 1] == TrainKindReliable)
            {
                OpenTrainSegment(batch, ref cur, segStarts, row, tick, relNext);
            }

            var room = cur.SegStart + TrainSegmentSize - cur.Cursor;
            var maxRecords = (room - 9) / ProtocolConstants.StateRecordBytes;
            if (maxRecords <= 0)
            {
                OpenTrainSegment(batch, ref cur, segStarts, row, tick, relNext);
                room = cur.SegStart + TrainSegmentSize - cur.Cursor;
                maxRecords = (room - 9) / ProtocolConstants.StateRecordBytes;
            }

            var take = Math.Min(maxRecords, stateCount - recordOffset);
            if (take <= 0)
                throw new InvalidOperationException("STATE record does not fit one train segment.");

            var written = Wire.WriteStateFrame(
                batch.TrainBuffer.AsSpan(cur.Cursor, 9 + take * ProtocolConstants.StateRecordBytes),
                tick,
                gridIds.AsSpan(0, stateCount),
                records,
                recordOffset,
                take);
            cur.Cursor += written;
            recordOffset += take;
            var stateSeg = cur.SegCount - 1;
            if (segKinds[stateSeg] == 0)
                segKinds[stateSeg] = TrainKindState;
        }

        // TICK_END (and the boss tail reservation) follows everything else.
        if (cur.SegCount == 0)
            OpenTrainSegment(batch, ref cur, segStarts, row, tick, relNext);
        else if (cur.Cursor + tail.Length > cur.SegStart + TrainSegmentSize)
            OpenTrainSegment(batch, ref cur, segStarts, row, tick, relNext);

        tail.CopyTo(batch.TrainBuffer.AsSpan(cur.Cursor));
        cur.Cursor += tail.Length;
        var tailSeg = cur.SegCount - 1;
        if (segKinds[tailSeg] == 0)
            segKinds[tailSeg] = TrainKindTail;

        var nseg = cur.SegCount;
        if (nseg > cap)
        {
            segKinds.Slice(0, Math.Min(nseg, segKinds.Length)).Clear();
            throw new InvalidOperationException($"Train segments {nseg} exceed {cap}.");
        }

        var finalBuffer = batch.TrainBuffer;
        for (var i = 0; i < nseg; i++)
        {
            var start = segStarts[i];
            finalBuffer[start + 17] = (byte)i;
            finalBuffer[start + 18] = (byte)nseg;
            var segLen = i == nseg - 1 ? cur.Cursor - start : TrainSegmentSize;
            if (segKinds[i] == TrainKindReliable)
            {
                scratch.Counts.ReliableDatagrams++;
                scratch.Counts.ReliableBytes += segLen;
            }
            else if (segKinds[i] == TrainKindState)
            {
                scratch.Counts.StateDatagrams++;
                scratch.Counts.StateBytes += segLen;
            }
            else
            {
                scratch.Counts.TickEndDatagrams++;
                scratch.Counts.TickEndBytes += segLen;
            }
        }

        segKinds.Slice(0, nseg).Clear();
        scratch.LastPackedNseg = nseg;
        if (nseg > scratch.MaxNseg)
            scratch.MaxNseg = nseg;
        var trainLength = cur.Cursor - cur.TrainStart;
        batch.Trains.Add(new OutboundTrain(
            row.Endpoint,
            cur.TrainStart,
            trainLength,
            nseg,
            TrainSegmentSize));
        batch.TrainLength = cur.Cursor;
    }

    internal static int MaxStateRecords(int unreliableBudget)
    {
        if (unreliableBudget < Wire.StateFrameBytes(1))
            return 0;
        return (unreliableBudget - 9) / ProtocolConstants.StateRecordBytes;
    }

    /// <summary>
    /// Datagrams a STATE record count needs. Matches <see cref="PlanStateSegments"/>.
    /// <paramref name="tailExtra"/> is reserved with <c>TICK_END</c> on the last segment.
    /// </summary>
    internal static int SegmentsFor(int stateCount, int tailExtra = 0)
    {
        if (stateCount <= 0)
            return 0;

        var budget = Wire.DataPayloadBudget(0, hasReliable: false);
        var per = MaxStateRecords(budget);
        var withEnd = MaxStateRecords(budget - TickEndFrameBytes - tailExtra);
        if (stateCount <= withEnd)
            return 1;

        var segs = 0;
        var remaining = stateCount;
        while (remaining > withEnd)
        {
            segs++;
            remaining -= per;
        }

        return segs + 1;
    }

    /// <summary>
    /// Largest prefix of the state array that fits in <paramref name="room"/> datagrams.
    /// Near records are kept whole, or the prefix is empty when they do not fit.
    /// </summary>
    internal static int FitStateRecords(int nearCount, int stateCount, int room, int tailExtra = 0)
    {
        if (room <= 0 || stateCount <= 0)
            return 0;
        if (SegmentsFor(stateCount, tailExtra) <= room)
            return stateCount;
        if (nearCount > 0 && SegmentsFor(nearCount, tailExtra) > room)
            return 0;

        var lo = nearCount;
        var hi = stateCount;
        while (lo < hi)
        {
            var mid = lo + ((hi - lo + 1) / 2);
            if (SegmentsFor(mid, tailExtra) <= room)
                lo = mid;
            else
                hi = mid - 1;
        }

        return lo;
    }

    /// <summary>
    /// Fills <paramref name="perSeg"/> with STATE record counts per datagram (no reliable).
    /// TICK_END and <paramref name="tailExtra"/> are reserved on the last segment only.
    /// </summary>
    internal static int PlanStateSegments(int stateCount, Span<int> perSeg, int tailExtra = 0)
    {
        var remaining = stateCount;
        var nseg = 0;

        while (true)
        {
            if (nseg >= perSeg.Length)
                throw new InvalidOperationException("Snapshot exceeded segment scratch.");

            var budget = Wire.DataPayloadBudget(0, hasReliable: false);
            var maxWithEnd = MaxStateRecords(budget - TickEndFrameBytes - tailExtra);
            if (remaining <= maxWithEnd)
            {
                perSeg[nseg++] = remaining;
                return nseg;
            }

            var take = Math.Min(MaxStateRecords(budget), remaining);
            if (take <= 0)
                throw new InvalidOperationException("STATE record cannot fit in a datagram.");
            perSeg[nseg++] = take;
            remaining -= take;
        }
    }

    internal static void AppendTickEndScratch(PortScratch scratch)
    {
        var dest = scratch.Unreliable;
        var src = CollectionsMarshal.AsSpan(scratch.TickEnd);
        var at = dest.Count;
        CollectionsMarshal.SetCount(dest, at + src.Length);
        src.CopyTo(CollectionsMarshal.AsSpan(dest).Slice(at));
    }

    /// <summary>
    /// Stamp the batch generation on a copied chunk. <see cref="ApplyClaims"/> writes
    /// <c>FirstSentTick</c> once that generation is taken. A 255-cap skip is not stamped.
    /// </summary>
    internal static void NotePacked(SessionRow row, int index, uint tick, long generation, PortScratch scratch)
    {
        var queued = row.Outbound[index];
        if (queued.IncludedInGeneration == 0)
        {
            if (queued.Due)
            {
                scratch.Counts.RejectSent += queued.LayerRejectFrames;
                var initial = queued.InitialSendTick == 0 ? tick : queued.InitialSendTick;
                row.Outbound[index] = queued with
                {
                    IncludedInGeneration = generation,
                    InitialSendTick = initial,
                };
                return;
            }

            scratch.Counts.AgedSent++;
            scratch.Counts.RejectResent += queued.LayerRejectFrames;
        }

        row.Outbound[index] = queued with { IncludedInGeneration = generation };
    }

    internal static void AddPackCounts(ref GameMetrics.TickCounts dest, in GameMetrics.TickCounts src)
    {
        dest.RejectPacked += src.RejectPacked;
        dest.RejectSent += src.RejectSent;
        dest.RejectResent += src.RejectResent;
        dest.AgedSent += src.AgedSent;
        dest.AgedSkipped += src.AgedSkipped;
        dest.NsegTruncated += src.NsegTruncated;
        dest.SnapshotOmit += src.SnapshotOmit;
        dest.ReliableDatagrams += src.ReliableDatagrams;
        dest.StateDatagrams += src.StateDatagrams;
        dest.TickEndDatagrams += src.TickEndDatagrams;
        dest.ReliableBytes += src.ReliableBytes;
        dest.StateBytes += src.StateBytes;
        dest.TickEndBytes += src.TickEndBytes;
    }

    internal static long UnackedReliableBytes(SessionRow row)
    {
        long sum = 0;
        for (var i = row.OutboundHead; i < row.Outbound.Count; i++)
            sum += row.Outbound[i].Length;
        return sum;
    }

    internal static byte[] RentReliableBody(PortScratch scratch, int length)
    {
        var b = PortScratch.ReliableClass(length);
        var bucket = scratch.Buckets[b];
        if (bucket.Count > 0)
        {
            var last = bucket.Count - 1;
            var buf = bucket[last];
            bucket.RemoveAt(last);
            return buf;
        }

        var cap = 16 << b;
        if (cap < length)
            cap = length;
        // A shorter chunk keeps its own class. Borrowing a 2 048-byte body here would drain the
        // join reserve on HOTSPOT and REJECT, and the shared-slab retry returned buffers to a
        // class the next 1 300-byte rent does not look at.
        if (cap == PortScratch.FullChunkCapacity)
            scratch.ReliableRentMisses++;
        return new byte[cap];
    }

    /// <summary>
    /// Add full-chunk bodies until <paramref name="targetBuffers"/> or <paramref name="budget"/> runs out.
    /// Returns false when the target is still short. Does not change the bytes a later rent copies.
    /// </summary>
    internal bool TopUpReliableReserve(int port, int targetBuffers, ref int budget)
    {
        if (targetBuffers <= 0)
            return true;

        var cap = PortScratch.FullChunkCapacity;
        var bucket = Scratch[port].Buckets[PortScratch.FullChunkClass];
        while (bucket.Count < targetBuffers)
        {
            if (budget < cap)
                return false;
            bucket.Add(new byte[cap]);
            budget -= cap;
        }

        return true;
    }

    internal void ReturnReliableBody(SessionRow row, byte[] body) =>
        Scratch[row.PortIndex].Buckets[PortScratch.ReliableClass(body.Length)].Add(body);

    internal void ReturnOutbound(SessionRow row)
    {
        for (var i = row.OutboundHead; i < row.Outbound.Count; i++)
        {
            var o = row.Outbound[i];
            if (o.LayerRejectFrames > 0)
                GameMetrics.NoteRejectDropped(o.LayerRejectFrames);
            if (o.Pooled && o.Body is not null)
                ReturnReliableBody(row, o.Body);
        }

        row.Outbound.Clear();
        row.OutboundHead = 0;
        row.HotspotOutboundIndex = -1;
    }

    internal void NoteStaleLayerRejects(SessionRow row, uint tick)
    {
        for (var i = row.OutboundHead; i < row.Outbound.Count; i++)
        {
            var queued = row.Outbound[i];
            if (queued.LayerRejectFrames <= 0 || queued.SlowNoted)
                continue;
            if (tick - queued.CreatedTick < LayerRejectReplyTicks)
                continue;

            GameMetrics.NoteLayerRejectProbe(new GameMetrics.LayerRejectProbe(
                row.PlayerId,
                queued.Seq,
                queued.CreatedTick,
                queued.ChunksAhead,
                AckTick: 0,
                Trimmed: false));
            row.Outbound[i] = queued with { SlowNoted = true };
        }
    }

    /// <summary>
    /// Rewrite an existing HOTSPOT-only outbound slot in place (fixed frame size).
    /// Returns false when no such slot exists yet (first jump after join blob).
    /// </summary>
    internal bool TryCoalesceHotspot(World world, SessionRow row, uint tick, PortScratch scratch)
    {
        scratch.Hotspot.Clear();
        Wire.AppendHotspot(
            scratch.Hotspot,
            tick,
            (float)world.Hotspot.X,
            (float)world.Hotspot.Y,
            ProtocolConstants.HotspotRadius);
        var needed = scratch.Hotspot.Count;

        var idx = row.HotspotOutboundIndex;
        if (idx < row.OutboundHead || idx >= row.Outbound.Count)
            return false;

        var existing = row.Outbound[idx];
        if (!IsHotspotOnlyFrame(existing.Body.AsSpan(0, existing.Length)))
        {
            row.HotspotOutboundIndex = -1;
            return false;
        }

        if (existing.Body.Length < needed)
            return false;

        CollectionsMarshal.AsSpan(scratch.Hotspot).CopyTo(existing.Body);
        row.Outbound[idx] = existing with { Length = needed, Due = true };
        return true;
    }

    /// <summary>Split the port frame scratch into reliable chunks and append them.</summary>
    internal void EnqueueReliableScratch(SessionRow row, uint tick, PortScratch scratch)
    {
        if (scratch.FrameScratch.Count == 0)
            return;

        SplitReliableChunks(CollectionsMarshal.AsSpan(scratch.FrameScratch), scratch.Chunks);
        var frames = CollectionsMarshal.AsSpan(scratch.FrameScratch);
        for (var i = 0; i < scratch.Chunks.Count; i++)
        {
            var chunk = scratch.Chunks[i];
            var rented = RentReliableBody(scratch, chunk.Length);
            frames.Slice(chunk.Offset, chunk.Length).CopyTo(rented);
            var body = rented.AsSpan(0, chunk.Length);
            var isHotspotOnly = IsHotspotOnlyFrame(body);
            var rejectFrames = CountLayerRejects(body);
            var ahead = row.Outbound.Count - row.OutboundHead;
            if (rejectFrames > 0)
            {
                scratch.Counts.RejectPacked += rejectFrames;
                GameMetrics.RecordRejectChunk(ahead, UnackedReliableBytes(row));
            }

            row.Outbound.Add(new OutboundReliable(
                row.SendNext,
                rented,
                chunk.Length,
                FirstSentTick: 0,
                Pooled: true,
                CreatedTick: tick,
                InitialSendTick: 0,
                LayerRejectFrames: rejectFrames,
                ChunksAhead: ahead,
                Due: true));
            if (isHotspotOnly)
                row.HotspotOutboundIndex = row.Outbound.Count - 1;
            row.SendNext++;
        }

        scratch.FrameScratch.Clear();

        if (UnackedReliableBytes(row) > ProtocolConstants.MaxUnackedReliableBytes)
        {
            row.Closing = true;
            row.Phase = SessionPhase.Closing;
        }
    }

    internal void AddPackedDatagram(
        PortBatch batch,
        SessionRow row,
        uint tick,
        uint relNext,
        byte seg,
        byte nseg,
        uint? reliableSeq,
        ReadOnlySpan<byte> reliableBody,
        int layerRejectFrames,
        bool stateBearing,
        PortScratch scratch)
    {
        var (slot, pinned) = batch.TakeSlot();
        var length = Wire.PackData(
            slot,
            row.SessionId,
            row.RecvNext,
            tick,
            relNext,
            seg,
            nseg,
            reliableSeq,
            reliableBody,
            CollectionsMarshal.AsSpan(scratch.Unreliable));
        batch.Datagrams.Add(new OutboundDatagram(row.Endpoint, slot, length, pinned));
        if (reliableBody.Length > 0)
        {
            scratch.Counts.ReliableDatagrams++;
            scratch.Counts.ReliableBytes += length;
        }
        else if (stateBearing)
        {
            scratch.Counts.StateDatagrams++;
            scratch.Counts.StateBytes += length;
        }
        else
        {
            scratch.Counts.TickEndDatagrams++;
            scratch.Counts.TickEndBytes += length;
        }
        if (layerRejectFrames > 0)
            batch.LayerRejectFrames += layerRejectFrames;
    }

    internal void EmitSnapshotDatagrams(
        World world,
        PortBatch batch,
        SessionRow row,
        uint tick,
        uint relNext,
        PortScratch scratch,
        int tailExtra,
        in BossSim boss)
    {
        var stateCount = row.StateCount;
        var nearCount = row.StateNearCount;

        // STATE plan assumes reliable datagrams are separate; TICK_END rides the last
        // reliable datagram when there is no STATE. Near records are a prefix of the
        // state arrays, so a cap trim drops the far tail first. tailExtra (the boss
        // frame) is reserved with TICK_END so those STATE records are not dropped.
        var stateSegs = SegmentsFor(stateCount, tailExtra);

        var dueCount = scratch.Due.Count;
        var demand = dueCount + stateSegs;
        if (demand == 0)
            demand = 1;
        if (demand > scratch.MaxNseg)
            scratch.MaxNseg = demand;
        if (dueCount > scratch.MaxReliable)
            scratch.MaxReliable = dueCount;

        var cap = ProtocolConstants.MaxDatagramsPerTick;
        if (dueCount + stateSegs > cap)
        {
            var room = Math.Max(0, cap - dueCount);
            var fitted = FitStateRecords(nearCount, stateCount, room, tailExtra);
            if (fitted < stateCount)
                scratch.Counts.SnapshotOmit = 1;
            stateCount = fitted;
            stateSegs = SegmentsFor(stateCount, tailExtra);
        }

        if (stateCount > nearCount && row.FarPackedGeneration != batch.Generation)
        {
            // Keep the previous far-bearing generation. The egress claim for it often
            // becomes visible only on the tick after a repay has already been packed.
            row.FarPriorGeneration = row.FarPackedGeneration;
            row.FarPackedGeneration = batch.Generation;
        }

        var reliableToPack = Math.Min(dueCount, cap);

        // The last reliable datagram of the tick also carries the first STATE records
        // that fit beside its chunk. Every reliable frame still precedes every STATE in
        // seg order. Fewer, fuller datagrams: the ENA policer and the send path both
        // charge per datagram.
        var mergedHead = 0;
        var mergedFitsEnd = false;
        if (MergeReliable && reliableToPack > 0 && stateCount > 0)
        {
            var lastLen = row.Outbound[scratch.Due[reliableToPack - 1]].Length;
            var budget0 = Wire.DataPayloadBudget(lastLen, hasReliable: true);
            var withEnd0 = MaxStateRecords(budget0 - TickEndFrameBytes - tailExtra);
            mergedFitsEnd = stateCount <= withEnd0;
            mergedHead = mergedFitsEnd
                ? stateCount
                : Math.Min(MaxStateRecords(budget0), stateCount);
        }

        Span<int> statePerSeg = stackalloc int[64];
        var packedStateSegs = 0;
        if (mergedHead > 0)
        {
            var rest = stateCount - mergedHead;
            if (rest > 0)
            {
                packedStateSegs = PlanStateSegments(rest, statePerSeg, tailExtra);
            }
            else if (!mergedFitsEnd)
            {
                // STATE filled the datagram but TICK_END does not fit beside it.
                statePerSeg[0] = 0;
                packedStateSegs = 1;
            }
        }
        else if (stateCount > 0)
        {
            packedStateSegs = PlanStateSegments(stateCount, statePerSeg, tailExtra);
        }
        if (dueCount > reliableToPack)
        {
            scratch.Counts.NsegTruncated++;
            scratch.Counts.AgedSkipped += dueCount - reliableToPack;
        }

        var nseg = reliableToPack + packedStateSegs;
        if (nseg == 0)
            nseg = 1; // TICK_END only
        scratch.LastPackedNseg = nseg;

        var seg = 0;
        var recordOffset = 0;
        var stateSegIndex = 0;

        for (var i = 0; i < reliableToPack; i++)
        {
            var index = scratch.Due[i];
            var queued = row.Outbound[index];
            scratch.Unreliable.Clear();
            if (seg == nseg - 1)
            {
                AppendBossTail(scratch, tailExtra, boss);
                AppendTickEndScratch(scratch);
            }
            if (mergedHead > 0 && i == reliableToPack - 1)
            {
                var (mslot, mpinned) = batch.TakeSlot();
                var mdest = mslot.AsSpan(0, ProtocolConstants.DatagramMaxBytes);
                var mo = Wire.WriteDataHeader(
                    mdest, row.SessionId, row.RecvNext, tick, relNext, (byte)seg, (byte)nseg, nrel: 1);
                Wire.WriteU32(mdest[mo..], queued.Seq);
                Wire.WriteU16(mdest[(mo + 4)..], (ushort)queued.Length);
                queued.Body.AsSpan(0, queued.Length).CopyTo(mdest[(mo + 6)..]);
                mo += 6 + queued.Length;
                mo += Wire.WriteStateFrame(
                    mdest[mo..], tick, row.StateGrid.AsSpan(0, stateCount),
                    world.Spatial.Records, 0, mergedHead);
                recordOffset = mergedHead;
                var mtail = CollectionsMarshal.AsSpan(scratch.Unreliable);
                if (mtail.Length > 0)
                {
                    mtail.CopyTo(mdest[mo..]);
                    mo += mtail.Length;
                }

                batch.Datagrams.Add(new OutboundDatagram(row.Endpoint, mslot, mo, mpinned));
                scratch.Counts.ReliableDatagrams++;
                scratch.Counts.ReliableBytes += mo;
                if (queued.LayerRejectFrames > 0)
                    batch.LayerRejectFrames += queued.LayerRejectFrames;
                NotePacked(row, index, tick, batch.Generation, scratch);
                seg++;
                continue;
            }
            AddPackedDatagram(
                batch, row, tick, relNext, (byte)seg, (byte)nseg,
                queued.Seq, queued.Body.AsSpan(0, queued.Length),
                queued.LayerRejectFrames,
                stateBearing: false,
                scratch);
            NotePacked(row, index, tick, batch.Generation, scratch);
            seg++;
        }

        // Copy 13-byte records from grid-ordered storage straight into the retained
        // datagram slot. No per-id table gather and no scratch frame copy.
        var records = world.Spatial.Records;
        var gridIds = row.StateGrid;
        while (seg < nseg)
        {
            var take = stateSegIndex < packedStateSegs ? statePerSeg[stateSegIndex++] : 0;
            var isLast = seg == nseg - 1;
            scratch.Unreliable.Clear();
            if (isLast)
            {
                AppendBossTail(scratch, tailExtra, boss);
                AppendTickEndScratch(scratch);
            }

            var tail = isLast ? CollectionsMarshal.AsSpan(scratch.Unreliable) : ReadOnlySpan<byte>.Empty;
            var (slot, pinned) = batch.TakeSlot();
            var dest = slot.AsSpan(0, ProtocolConstants.DatagramMaxBytes);
            var o = Wire.WriteDataHeader(
                dest, row.SessionId, row.RecvNext, tick, relNext, (byte)seg, (byte)nseg, nrel: 0);
            if (take > 0)
            {
                o += Wire.WriteStateFrame(
                    dest[o..],
                    tick,
                    gridIds.AsSpan(0, stateCount),
                    records,
                    recordOffset,
                    take);
                recordOffset += take;
            }

            if (tail.Length > 0)
            {
                tail.CopyTo(dest[o..]);
                o += tail.Length;
            }

            batch.Datagrams.Add(new OutboundDatagram(row.Endpoint, slot, o, pinned));
            if (take > 0)
            {
                scratch.Counts.StateDatagrams++;
                scratch.Counts.StateBytes += o;
            }
            else
            {
                scratch.Counts.TickEndDatagrams++;
                scratch.Counts.TickEndBytes += o;
            }

            seg++;
        }
    }

    internal void PrepareScratchStamps(World world)
    {
        var needed = world.SlotOf.Length;
        GrowStamps(Scratch, needed);
        GrowStamps(InterestWorkers, needed);
    }

    private static void GrowStamps(PortScratch[] scratches, int needed)
    {
        var wordsNeeded = (needed + 63) >> 6;
        for (var i = 0; i < scratches.Length; i++)
        {
            var stamp = scratches[i].Stamp;
            if (stamp.Length < needed)
            {
                var cap = stamp.Length;
                while (cap < needed)
                    cap *= 2;
                Array.Resize(ref stamp, cap);
                scratches[i].Stamp = stamp;
            }

            var bits = scratches[i].SeenBits;
            if (bits.Length < wordsNeeded)
            {
                var cap = bits.Length;
                while (cap < wordsNeeded)
                    cap *= 2;
                Array.Resize(ref bits, cap);
                scratches[i].SeenBits = bits;
            }
        }
    }

    /// <summary>
    /// Credit reliable chunks and far <c>STATE</c> that rode a batch egress took,
    /// or that a fixture reclaimed without publishing.
    /// </summary>
    internal void ApplyClaims(World world)
    {
        for (var i = 0; i < world.Sessions.Count; i++)
        {
            var row = world.Sessions[i];
            var generation = Pool.ClaimedGeneration(row.PortIndex);
            if (generation == 0)
                continue;

            var claimedTick = Pool.ClaimedTick(row.PortIndex);
            if (generation != 0
                && row.FarPackedGeneration != 0
                && (generation == row.FarPackedGeneration || generation == row.FarPriorGeneration))
            {
                row.FarOwed = false;
                row.FarPackedGeneration = 0;
                row.FarPriorGeneration = 0;
            }

            for (var n = row.OutboundHead; n < row.Outbound.Count; n++)
            {
                var queued = row.Outbound[n];
                if (queued.IncludedInGeneration != generation)
                    continue;
                var initial = queued.InitialSendTick == 0 ? claimedTick : queued.InitialSendTick;
                row.Outbound[n] = queued with
                {
                    Due = false,
                    FirstSentTick = claimedTick,
                    InitialSendTick = initial,
                    IncludedInGeneration = 0,
                };
            }
        }
    }

    internal void PackSession(World world, PortBatch batch, int slot, SessionRow row, uint tick, PortScratch scratch)
    {
        scratch.FrameScratch.Clear();
        var x = world.Soa.X[slot];
        var y = world.Soa.Y[slot];

        if (row.NeedsWelcome)
        {
            Wire.AppendWelcome(scratch.FrameScratch, row.PlayerId, tick, x, y, row.Name);
            row.NeedsWelcome = false;
        }

        // HOTSPOT on join shares the WELCOME reliable group (F-Hello: one datagram).
        // Later jumps coalesce onto a retained HOTSPOT-only outbound slot (0 alloc).
        if (row.NeedsHotspot)
        {
            if (scratch.FrameScratch.Count == 0
                && row.PendingReply.Count == 0
                && row.PendingInfoIds.Count == 0
                && row.PendingLeaveIds.Count == 0
                && TryCoalesceHotspot(world, row, tick, scratch))
            {
                row.NeedsHotspot = false;
            }
            else
            {
                Wire.AppendHotspot(
                    scratch.FrameScratch,
                    tick,
                    (float)world.Hotspot.X,
                    (float)world.Hotspot.Y,
                    ProtocolConstants.HotspotRadius);
                row.NeedsHotspot = false;
            }
        }

        // ADR-018: reliable boss story state on join and on every defeat/spawn change.
        if (row.NeedsStory)
        {
            Wire.AppendStory(
                scratch.FrameScratch,
                world.Boss.PeriodIndex,
                world.Boss.Phase,
                world.Boss.CastId,
                world.Boss.Pieces,
                world.Boss.Defeated ? (byte)1 : (byte)0);
            row.NeedsStory = false;
        }

        // Same order as Tidepool send_tick: events (REJECT/RESULT), then interest.
        if (row.PendingReply.Count > 0)
        {
            scratch.FrameScratch.AddRange(row.PendingReply);
            row.PendingReply.Clear();
        }

        for (int i = 0; i < row.PendingInfoIds.Count; i++)
        {
            var id = row.PendingInfoIds[i];
            var targetSlot = world.SlotOf[id];
            if (targetSlot < 0)
                continue;
            Wire.AppendInfo(scratch.FrameScratch, id, world.Sessions[targetSlot].Name);
        }

        row.PendingInfoIds.Clear();

        if (row.PendingLeaveIds.Count > 0)
        {
            Wire.AppendLeave(scratch.FrameScratch, tick, CollectionsMarshal.AsSpan(row.PendingLeaveIds));
            row.PendingLeaveIds.Clear();
        }

        // ADR-015: BOSS frame, its tail reservation, and TICK_END Engaged follow the
        // period anchor. HOTSPOT stays the core seeded present-shower point.
        var anchor = BossAnchors.ForPeriod(world.Boss.PeriodIndex);
        var inRange = CastGeometry.InRange(x, y, anchor.X, anchor.Y);
        var flags = world.Soa.Flags[slot];
        if (inRange)
            flags |= PlayerFlags.Engaged;

        if (TrainSend)
        {
            Span<byte> tail = stackalloc byte[Wire.BossFrameBytes + TickEndFrameBytes];
            var tailExtra = inRange ? Wire.BossFrameBytes : 0;
            var tailLength = 0;
            if (inRange)
            {
                tailLength += Wire.WriteBossFrame(
                    tail,
                    world.Boss.PeriodIndex,
                    world.Boss.Phase,
                    world.Boss.CastId,
                    world.Boss.Aim,
                    world.Boss.TicksLeft,
                    world.Boss.HpBand);
            }

            tailLength += Wire.WriteTickEnd(
                tail.Slice(tailLength),
                tick,
                world.Soa.LastMoveSeq[slot],
                x,
                y,
                flags,
                world.Soa.Layer[slot]);

            EnqueueReliableScratch(row, tick, scratch);
            NoteStaleLayerRejects(row, tick);
            CollectDue(row, tick, scratch);

            EmitTrain(
                world,
                batch,
                row,
                tick,
                row.SendNext,
                scratch,
                tail.Slice(0, tailLength),
                tailExtra);
        }
        else
        {
            scratch.TickEnd.Clear();
            Wire.AppendTickEnd(
                scratch.TickEnd,
                tick,
                world.Soa.LastMoveSeq[slot],
                x,
                y,
                flags,
                world.Soa.Layer[slot]);

            EnqueueReliableScratch(row, tick, scratch);
            NoteStaleLayerRejects(row, tick);
            CollectDue(row, tick, scratch);

            EmitSnapshotDatagrams(
                world,
                batch,
                row,
                tick,
                row.SendNext,
                scratch,
                inRange ? Wire.BossFrameBytes : 0,
                world.Boss);
        }
    }

    private void CollectDue(SessionRow row, uint tick, PortScratch scratch)
    {
        // Due chunks ride this snapshot, oldest first. A chunk stays due until the
        // batch that copied it is claimed. An aged resend waits 5 ticks after that claim.
        scratch.Due.Clear();
        var resendAfter = (uint)ProtocolConstants.ReliableResendTicks;
        for (var i = row.OutboundHead; i < row.Outbound.Count; i++)
        {
            var queued = row.Outbound[i];
            var aged = !queued.Due && tick >= queued.FirstSentTick + resendAfter;
            if (!queued.Due && !aged)
                continue;
            scratch.Due.Add(i);
        }
    }

    /// <summary>Publish segment views for fixtures after every session on the port is packed.</summary>
    internal void FinishPort(PortBatch batch)
    {
        if (batch.Trains.Count > 0)
            batch.FinishTrains();
    }

    private static void AppendBossTail(PortScratch scratch, int tailExtra, in BossSim boss)
    {
        if (tailExtra == 0)
            return;
        Wire.AppendBossFrame(
            scratch.Unreliable,
            boss.PeriodIndex,
            boss.Phase,
            boss.CastId,
            boss.Aim,
            boss.TicksLeft,
            boss.HpBand);
    }

    internal const int TickEndFrameBytes = 21;

    /// <summary>Bot REPLY window: 2 seconds at 50 ms. A LAYER REJECT still queued then is logged once.</summary>
    internal const uint LayerRejectReplyTicks = 40;
}
