using System.Buffers.Binary;
using System.Runtime.InteropServices;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Hosting;
using FantasyPilotMike.Net;
using FantasyPilotMike.Transport;

namespace FantasyPilotMikeTests;

/// <summary>
/// Tidepool-like reliable lane: every new chunk and every aged (≥5 ticks) chunk
/// rides the snapshot. No admission cap and no REJECT priority. A small in-order
/// releaser matches the bot: a body is delivered only when its sequence is next.
/// </summary>
public sealed class RejectBackupTests
{
    private const uint Observer = 1;
    private const string LongName = "abcdefghijklmnop";

    // Wire.AppendInfo: u16 len + opcode + u32 id + u8 n + 16 ASCII chars.
    private const int InfoFrameBytes = 24;

    private static int InfosPerChunk => ProtocolConstants.ReliableGroupMaxBytes / InfoFrameBytes;

    [Test]
    public void InfoBurst_SendsEveryChunk_EvenPastSixteen()
    {
        var neighbors = (InfosPerChunk * 16) + 8;
        var (ctx, burstTick, info) = Burst(neighbors);

        Assert.That(info, Has.Count.EqualTo(17), "all INFO chunks enqueue; none wait for an ack");
        Assert.That(info.All(m => m.Frames.Any(f => f.Op == Opcodes.Info)), Is.True);

        var quiet = ReadReliable(ctx.Step(burstTick + 1), Observer);
        Assert.That(quiet, Is.Empty, "nothing is due again until the 5-tick resend gap");
    }

    [Test]
    [NonParallelizable]
    public void LayerReject_BehindInfoPrefix_ResendsWithThePrefixInsideTwoSeconds()
    {
        GameMetrics.ResetForTests();
        var (ctx, burstTick, info) = Burst(InfosPerChunk * 16);
        Assert.That(info, Has.Count.EqualTo(16));

        for (uint dt = 1; dt < ProtocolConstants.ReliableResendTicks; dt++)
        {
            var quiet = ReadReliable(ctx.Step(burstTick + dt), Observer);
            Assert.That(quiet, Is.Empty, $"info resend is not due at +{dt}");
        }

        ctx.Layer(Observer, reliableSeq: 2, layer: 1);
        var firstTick = burstTick + (uint)ProtocolConstants.ReliableResendTicks;
        var first = ReadReliable(ctx.Step(firstTick), Observer);
        var reject = first.Single(m => m.Frames.Any(f => f.Op == Opcodes.Reject));
        using (Assert.EnterMultipleScope())
        {
            Assert.That(reject.Frames.Any(IsLayerReject16), Is.True);
            Assert.That(first.Count, Is.EqualTo(17), "16 aged INFO chunks plus the new REJECT");
        }


        for (uint dt = 1; dt < ProtocolConstants.ReliableResendTicks; dt++)
        {
            var mid = ReadReliable(ctx.Step(firstTick + dt), Observer);
            Assert.That(mid.Any(m => m.Seq == reject.Seq), Is.False, $"REJECT resent early at +{dt}");
        }

        var resendTick = firstTick + (uint)ProtocolConstants.ReliableResendTicks;
        var resent = ReadReliable(ctx.Step(resendTick), Observer);
        Assert.That(resent.Any(m => m.Seq == reject.Seq), Is.True);
        foreach (var chunk in info)
            Assert.That(resent.Any(m => m.Seq == chunk.Seq), Is.True, $"INFO seq {chunk.Seq} missing from the due set");

        var releaser = new InOrderReleaser { Next = info.Min(m => m.Seq) };
        foreach (var chunk in info)
            releaser.Offer(chunk.Seq, chunk.Body);
        var resentReject = resent.Single(m => m.Seq == reject.Seq);
        releaser.Offer(resentReject.Seq, resentReject.Body);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(releaser.HasLayerReject16, Is.True);
            Assert.That(resendTick - firstTick, Is.LessThanOrEqualTo(40));
        }


        var ackTick = resendTick + 1;
        ctx.Ack(Observer, reject.Seq + 1);
        ctx.Step(ackTick);

        Assert.That(ctx.World.TryGetSession(Observer, out var snap), Is.True);
        var probe = GameMetrics.ProbeLogForTests().Single(p => p.Sequence == reject.Seq);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(probe.PlayerId, Is.EqualTo(snap.PlayerId));
            Assert.That(probe.CreatedTick, Is.EqualTo(firstTick));
            Assert.That(probe.ChunksAhead, Is.EqualTo(16));
            Assert.That(probe.AckTick, Is.EqualTo(ackTick));
            Assert.That(probe.Trimmed, Is.True);
        }

    }

    [Test]
    public void LostInfoPrefix_ReleasesQueuedRejectWhenTheHeadIsResent()
    {
        var (ctx, burstTick, info) = Burst(InfosPerChunk * 16);
        Assert.That(info, Has.Count.EqualTo(16));
        var head = info.MinBy(m => m.Seq);

        var releaser = new InOrderReleaser { Next = head.Seq };
        foreach (var chunk in info)
        {
            if (chunk.Seq != head.Seq)
                releaser.Offer(chunk.Seq, chunk.Body);
        }

        for (uint dt = 1; dt < ProtocolConstants.ReliableResendTicks; dt++)
            ctx.Step(burstTick + dt);

        ctx.Layer(Observer, reliableSeq: 2, layer: 1);
        var rejectTick = burstTick + (uint)ProtocolConstants.ReliableResendTicks;
        foreach (var msg in ReadReliable(ctx.Step(rejectTick), Observer))
        {
            if (msg.Seq != head.Seq)
                releaser.Offer(msg.Seq, msg.Body);
        }

        Assert.That(releaser.HasLayerReject16, Is.False, "the missing head still blocks the REJECT");

        uint releasedAt = 0;
        for (uint dt = 1; dt <= 40; dt++)
        {
            var tick = rejectTick + dt;
            foreach (var msg in ReadReliable(ctx.Step(tick), Observer))
                releaser.Offer(msg.Seq, msg.Body);
            if (!releaser.HasLayerReject16)
                continue;
            releasedAt = tick;
            break;
        }

        Assert.That(releasedAt, Is.GreaterThan(0u));
        Assert.That(releasedAt - rejectTick, Is.LessThanOrEqualTo(40));
    }

    [Test]
    public void UseReject_BehindInfoPrefix_ResendsWithThePrefix()
    {
        var (ctx, burstTick, info) = Burst(InfosPerChunk * 16);
        Assert.That(info, Has.Count.EqualTo(16));

        for (uint dt = 1; dt < ProtocolConstants.ReliableResendTicks; dt++)
            ctx.Step(burstTick + dt);

        ctx.Use(Observer, reliableSeq: 2, payloadSeq: 1);
        ctx.Use(Observer, reliableSeq: 3, payloadSeq: 2);
        var firstTick = burstTick + (uint)ProtocolConstants.ReliableResendTicks;
        var first = ReadReliable(ctx.Step(firstTick), Observer);
        var reply = first.Single(m => m.Frames.Any(f => f.Op == Opcodes.Reject || f.Op == Opcodes.Result));
        using (Assert.EnterMultipleScope())
        {
            Assert.That(reply.Frames.Any(f => f.Op == Opcodes.Result), Is.True);
            Assert.That(reply.Frames.Any(IsUseReject15), Is.True);
            Assert.That(first.Count, Is.EqualTo(17));
        }


        for (uint dt = 1; dt < ProtocolConstants.ReliableResendTicks; dt++)
        {
            var mid = ReadReliable(ctx.Step(firstTick + dt), Observer);
            Assert.That(mid.Any(m => m.Seq == reply.Seq), Is.False);
        }

        var resent = ReadReliable(ctx.Step(firstTick + (uint)ProtocolConstants.ReliableResendTicks), Observer);
        Assert.That(resent.Any(m => m.Seq == reply.Seq), Is.True);
        foreach (var chunk in info)
            Assert.That(resent.Any(m => m.Seq == chunk.Seq), Is.True);
    }

    private static (WorldTestContext Ctx, uint BurstTick, List<RelMsg> Info) Burst(int neighbors)
    {
        var ctx = new WorldTestContext(seed: 1);
        uint tick = 0;
        ctx.Connect(Observer);
        for (var i = 0; i < neighbors; i++)
            ctx.Connect((uint)(i + 2));

        ctx.Step(tick++);
        ctx.GameHello(Observer, LongName);
        for (var i = 0; i < neighbors; i++)
            ctx.GameHello((uint)(i + 2), LongName, seq: 1);

        var welcomeTick = tick;
        ctx.Step(tick++);
        ctx.World.AckAllForBench(welcomeTick);

        Assert.That(ctx.World.TrySetPosition(Observer, 5000f, 5000f), Is.True);
        for (var i = 0; i < neighbors; i++)
            Assert.That(ctx.World.TrySetPosition((uint)(i + 2), 5000f, 5000f), Is.True);
        Assert.That(ctx.World.TryClearVisible(Observer), Is.True);

        var burstTick = tick;
        ctx.World.TouchAll(burstTick);
        var info = ReadReliable(ctx.Step(burstTick), Observer);
        return (ctx, burstTick, info);
    }

    private static List<RelMsg> ReadReliable(PortBatch[] batches, uint sessionId)
    {
        var port = 40_000 + (int)sessionId;
        var list = new List<RelMsg>();
        foreach (var datagram in batches.SelectMany(b => b.Datagrams))
        {
            if (datagram.Endpoint.Port != port)
                continue;
            if (!TryReadReliableAll(datagram.Span, list))
                continue;
        }

        return list;
    }

    private static bool TryReadReliableAll(ReadOnlySpan<byte> datagram, List<RelMsg> into)
    {
        if (!Wire.TryParseDataHeader(
                datagram, out _, out _, out _, out _, out _, out _, out var nrel, out var offset))
            return false;
        for (var i = 0; i < nrel; i++)
        {
            if (offset + 6 > datagram.Length)
                return false;
            var seq = BinaryPrimitives.ReadUInt32LittleEndian(datagram.Slice(offset));
            var len = BinaryPrimitives.ReadUInt16LittleEndian(datagram.Slice(offset + 4));
            offset += 6;
            if (offset + len > datagram.Length)
                return false;
            var copy = datagram.Slice(offset, len).ToArray();
            offset += len;
            var frames = new List<Frame>();
            Wire.ForEachFrame(copy, (op, payload) =>
            {
                frames.Add(new Frame(op, payload.ToArray()));
                return true;
            });
            into.Add(new RelMsg(seq, copy, frames));
        }

        return true;
    }

    private static bool IsLayerReject16(Frame frame) =>
        frame.Op == Opcodes.Reject
        && frame.Payload.Length == 2
        && frame.Payload[0] == Opcodes.Layer
        && frame.Payload[1] == ProtocolConstants.RejectLayerNotAllowed;

    private static bool IsUseReject15(Frame frame) =>
        frame.Op == Opcodes.Reject
        && frame.Payload.Length == 2
        && frame.Payload[0] == Opcodes.Use
        && frame.Payload[1] == ProtocolConstants.RejectUseTooSoon;

    private readonly record struct Frame(byte Op, byte[] Payload);

    private readonly record struct RelMsg(uint Seq, byte[] Body, List<Frame> Frames);

    /// <summary>Bot rule: deliver <c>seq == recv_next</c>, hold a higher sequence, then drain.</summary>
    private sealed class InOrderReleaser
    {
        private readonly SortedDictionary<uint, byte[]> _ooo = new();
        private readonly List<byte> _stream = new();

        public uint Next { get; set; }

        public bool HasLayerReject16 { get; private set; }

        public void Offer(uint seq, byte[] body)
        {
            if (seq < Next)
                return;
            if (seq == Next)
                Release(body);
            else if (!_ooo.ContainsKey(seq))
                _ooo[seq] = body;
        }

        private void Release(byte[] body)
        {
            Append(body);
            Next++;
            while (_ooo.Remove(Next, out var more))
            {
                Append(more);
                Next++;
            }
        }

        private void Append(byte[] body)
        {
            _stream.AddRange(body);
            if (HasLayerReject16)
                return;
            Wire.ForEachFrame(CollectionsMarshal.AsSpan(_stream), (op, payload) =>
            {
                if (op == Opcodes.Reject
                    && payload.Length == 2
                    && payload[0] == Opcodes.Layer
                    && payload[1] == ProtocolConstants.RejectLayerNotAllowed)
                    HasLayerReject16 = true;
                return true;
            });
        }
    }
}
