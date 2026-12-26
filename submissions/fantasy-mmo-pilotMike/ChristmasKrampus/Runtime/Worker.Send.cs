using System.Buffers.Binary;
using ChristmasKrampus.Contracts;
using ChristmasKrampus.Game;
using ChristmasKrampus.Net;
using ChristmasKrampus.Sessions;
using ChristmasKrampus.Simulation;
using ChristmasKrampus.Transport;
using ChristmasKrampus.Visibility;

namespace ChristmasKrampus.Runtime;

/// <summary>
/// P3: per own viewer, compose this tick's reliable frames (WELCOME, HOTSPOT, STORY, REJECT/RESULT/PERSONAL, INFO, LEAVE), queue
/// them as reliable chunks, and build one train of equal 1,395-byte segments: due reliable chunks at the front
/// (a chunk never straddles a segment), then STATE(T) filling segments, then BOSS (if in range) and TICK_END(T) last. Trains go out per
/// port with <c>sendmmsg</c> + UDP_SEGMENT once the buffer passes 64 KB and at the end of each port.
/// </summary>
public sealed partial class Worker
{
    private const int SegmentBytes = PortIo.TrainSegmentBytes;
    private const int MaxSegments = ProtocolConstants.MaxDatagramsPerTick;
    private const int FlushBytes = 64 * 1024;
    private const int HeaderBytes = ProtocolConstants.DataHeaderBytes;
    private const int RecordBytes = ProtocolConstants.StateRecordBytes;
    private const int MaxTrains = 4096;

    private GridVisibility? _vis;
    private byte[] _recBuf = [];
    private int[] _infoSlots = [];
    private uint[] _leaveIds = [];
    private readonly ByteBuffer _frames = new(64 * 1024);
    private readonly int[] _segStarts = new int[MaxSegments + 1];
    private byte[] _train = [];
    private int _trainLength;
    private readonly Train[] _trains = new Train[MaxTrains];
    private int _trainCount;

    /// <summary>Viewers whose snapshot was trimmed to fit 255 datagrams (near records are kept first).</summary>
    internal long SnapshotTrimmed;

    private void EnsureSendScratch()
    {
        if (_vis != null)
            return;
        var cap = _players.Cap;
        _vis = new GridVisibility(_world);
        _recBuf = new byte[cap * RecordBytes];
        _infoSlots = new int[cap];
        _leaveIds = new uint[cap];
        // Largest train (255 full segments) plus the flush threshold, so a train never needs a mid-build flush.
        _train = new byte[FlushBytes + (MaxSegments + 1) * SegmentBytes];
    }

    private void BuildAndSend(uint tick)
    {
        EnsureSendScratch();
        foreach (var port in Ports)
        {
            var slots = _portSlots[port]!;
            var count = _portSlotCount[port];
            for (var i = 0; i < count; i++)
            {
                var slot = slots[i];
                if (_players.State[slot] != SlotState.Welcomed)
                    continue;
                var s = _world.Sessions[slot]!;
                if (s.PendingClose)
                    continue;
                if (_trainLength > FlushBytes || _trainCount == MaxTrains)
                    Flush(port);
                BuildViewer(s, slot, tick);
            }

            Flush(port);
        }
    }

    private void BuildViewer(Session s, int slot, uint tick)
    {
        ref var vs = ref s.View;
        vs.InfoSlots = _infoSlots;
        vs.LeaveIds = _leaveIds;
        vs.InfoCount = 0;
        vs.LeaveCount = 0;
        vs.NearCount = 0;
        var recBytes = _vis!.Build(slot, tick, _recBuf, ref vs);
        var records = recBytes / RecordBytes;

        // Reliable frames for this tick, in the old server's order.
        var f = _frames;
        f.Clear();
        var x = _players.X[slot];
        var y = _players.Y[slot];
        if (s.NeedsWelcome)
        {
            var name = _players.NameStr(slot);
            Frames.WriteWelcome(f.Extend(19 + name.Length), _players.Id[slot], tick, x, y, name);
            s.NeedsWelcome = false;
        }

        if (s.NeedsHotspot || _world.HotspotChanged)
        {
            Frames.WriteHotspot(f.Extend(Frames.HotspotBytes), tick, (float)_world.Hotspot.X, (float)_world.Hotspot.Y,
                ProtocolConstants.HotspotRadius);
            s.NeedsHotspot = false;
        }

        if (s.NeedsStory)
        {
            var boss = _world.Boss;
            Frames.WriteStory(f.Extend(Frames.StoryBytes), boss.PeriodIndex, boss.Phase, boss.CastId, boss.Pieces,
                boss.Defeated ? (byte)1 : (byte)0);
            s.NeedsStory = false;
        }

        if (s.Reply.Length > 0)
        {
            f.Append(s.Reply.Written);
            s.Reply.Clear();
        }

        for (var i = 0; i < vs.InfoCount; i++)
        {
            var other = vs.InfoSlots[i];
            var name = _players.NameStr(other);
            Frames.WriteInfo(f.Extend(Frames.InfoBytes(name.Length)), _players.Id[other], name);
        }

        for (var at = 0; at < vs.LeaveCount; at += ProtocolConstants.LeaveMaxIds)
        {
            var n = Math.Min(ProtocolConstants.LeaveMaxIds, vs.LeaveCount - at);
            Frames.WriteLeave(f.Extend(Frames.LeaveHeaderBytes + 4 * n), tick, vs.LeaveIds.AsSpan(at, n));
        }

        if (f.Length > 0 && !ReliableChunks.Enqueue(s, f.Written, Pool))
        {
            // Backlog past 512 KB: drop at the next P1 (the grid of this tick stays consistent).
            s.PendingClose = true;
            return;
        }

        var buf = _train;
        var trainStart = _trainLength;
        var segCount = 0;
        var segStart = 0;
        var cursor = trainStart;

        // Due reliable chunks first, oldest first. Leave room for STATE's first segment and TICK_END.
        var q = s.Out;
        for (var i = 0; i < q.Count; i++)
        {
            ref var c = ref q[i];
            if (!OutQueue.IsDue(c, tick))
                continue;
            var need = 6 + c.Length;
            if (segCount == 0 || cursor + need > segStart + SegmentBytes)
            {
                if (segCount >= MaxSegments - 2)
                    break; // the rest stays due for the next tick
                OpenSegment(s, tick, ref segCount, ref segStart, ref cursor);
            }

            BinaryPrimitives.WriteUInt32LittleEndian(buf.AsSpan(cursor), c.Seq);
            BinaryPrimitives.WriteUInt16LittleEndian(buf.AsSpan(cursor + 4), (ushort)c.Length);
            c.Body.AsSpan(0, c.Length).CopyTo(buf.AsSpan(cursor + 6));
            cursor += need;
            Stats.FillRelBytes += need;
            var nrel = BinaryPrimitives.ReadUInt16LittleEndian(buf.AsSpan(segStart + 19));
            BinaryPrimitives.WriteUInt16LittleEndian(buf.AsSpan(segStart + 19), (ushort)(nrel + 1));
            c.Sent = true;
            c.SentTick = tick;
        }

        // STATE(T): fill the rest of the current segment, then fresh segments; keep one segment for TICK_END.
        var done = 0;
        while (done < records)
        {
            if (segCount == 0)
                OpenSegment(s, tick, ref segCount, ref segStart, ref cursor);
            var room = (segStart + SegmentBytes - cursor - Frames.StateHeaderBytes) / RecordBytes;
            if (room <= 0)
            {
                if (segCount >= MaxSegments - 1)
                {
                    SnapshotTrimmed++;
                    break;
                }

                OpenSegment(s, tick, ref segCount, ref segStart, ref cursor);
                continue;
            }

            var take = Math.Min(room, records - done);
            cursor += Frames.WriteStateHeader(buf.AsSpan(cursor), tick, take);
            _recBuf.AsSpan(done * RecordBytes, take * RecordBytes).CopyTo(buf.AsSpan(cursor));
            cursor += take * RecordBytes;
            Stats.FillStateBytes += Frames.StateHeaderBytes + take * RecordBytes;
            done += take;
        }

        var anchor = BossAnchors.ForPeriod(_world.Boss.PeriodIndex);
        var inRange = CastGeometry.InRange(x, y, anchor.X, anchor.Y);
        var tailBytes = Frames.TickEndBytes + (inRange ? Frames.BossBytes : 0);
        if (segCount == 0 || cursor + tailBytes > segStart + SegmentBytes)
            OpenSegment(s, tick, ref segCount, ref segStart, ref cursor);
        if (inRange)
        {
            var boss = _world.Boss;
            cursor += Wire.WriteBossFrame(buf.AsSpan(cursor), boss.PeriodIndex, boss.Phase, boss.CastId, boss.Aim,
                boss.TicksLeft, boss.HpBand);
        }

        var flags = _players.Flags[slot];
        if (inRange)
            flags |= PlayerFlags.Engaged;
        cursor += Wire.WriteTickEnd(buf.AsSpan(cursor), tick, _players.LastMoveSeq[slot], x, y, flags,
            _players.Layer[slot]);

        for (var i = 0; i < segCount; i++)
        {
            var at = _segStarts[i];
            buf[at + 17] = (byte)i;
            buf[at + 18] = (byte)segCount;
        }

        _trains[_trainCount++] = new Train
        {
            To = s.Endpoint,
            Offset = trainStart,
            Length = cursor - trainStart,
            Segments = segCount,
        };
        _trainLength = cursor;
    }

    /// <summary>Close the current segment (zero-pad it to full size) and open the next with a fresh header.</summary>
    private void OpenSegment(Session s, uint tick, ref int segCount, ref int segStart, ref int cursor)
    {
        var buf = _train;
        int start;
        if (segCount > 0)
        {
            start = segStart + SegmentBytes;
            Stats.FillPadBytes += start - cursor;
            buf.AsSpan(cursor, start - cursor).Clear();
        }
        else
        {
            start = cursor;
        }

        Wire.WriteDataHeader(buf.AsSpan(start, HeaderBytes), s.SessionId, s.RecvNext, tick, s.SendNext, 0, 0, 0);
        _segStarts[segCount++] = start;
        segStart = start;
        cursor = start + HeaderBytes;
    }

    /// <summary>
    /// Diagnostic only. <c>SEND_COST_NS</c> burns this many ns of CPU per datagram (per GSO segment) sent, on the
    /// sending worker, to stand in for the NIC and virtualization cost loopback lacks. 0 (default) is off.
    /// </summary>
    internal static readonly long SyntheticCostNs =
        long.TryParse(Environment.GetEnvironmentVariable("SEND_COST_NS"), out var ns) && ns > 0 ? ns : 0;

    private static void SpinFor(long ns)
    {
        var end = System.Diagnostics.Stopwatch.GetTimestamp() + ns * System.Diagnostics.Stopwatch.Frequency / 1_000_000_000;
        while (System.Diagnostics.Stopwatch.GetTimestamp() < end)
            Thread.SpinWait(4);
    }

    private void Flush(int port)
    {
        if (_trainCount == 0)
            return;
        var io = _world.Io;
        if (io != null)
        {
            var counts = io.SendTrains(port, _train, _trains.AsSpan(0, _trainCount));
            Stats.TxDatagrams += counts.Datagrams;
            Stats.SendFailed += counts.Failed;
            if (SyntheticCostNs > 0)
                SpinFor(counts.Datagrams * SyntheticCostNs);
        }

        Stats.TxBytes += _trainLength;
        for (var i = 0; i < _trainCount; i++)
        {
            ref var t = ref _trains[i];
            Stats.FillTrains++;
            Stats.FillSegs += t.Segments;
            Stats.FillBytes += t.Length;
            Stats.FillSegHist[Math.Min(t.Segments, 8)]++;
            var last = t.Length - (t.Segments - 1) * SegmentBytes;
            Stats.FillLastHist[Math.Min(9, last * 10 / SegmentBytes)]++;
        }

        _trainCount = 0;
        _trainLength = 0;
    }

    private void OnWelcomed(Session s)
    {
        if (s.View.Known.Length > 0)
            Array.Clear(s.View.Known);
    }

    private void OnSlotFreed(Session s)
    {
    }
}
