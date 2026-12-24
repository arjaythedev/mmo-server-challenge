using System.Buffers.Binary;
using ChristmasKrampus.Contracts;
using ChristmasKrampus.Net;
using ChristmasKrampus.Simulation;
using ChristmasKrampus.Transport;

namespace ChristmasKrampusTests;

/// <summary>One decoded DATA datagram.</summary>
internal sealed record Seg(
    uint Session, uint Ack, uint Tick, uint RelNext, byte Index, byte Count, int Length,
    List<(uint Seq, byte[] Body)> Reliable, List<(byte Op, byte[] Payload)> Frames)
{
    public static Seg Parse(byte[] d)
    {
        Assert.That(d[0], Is.EqualTo(Opcodes.UdpData));
        var r = BinaryPrimitives.ReadUInt16LittleEndian(d.AsSpan(19));
        var rel = new List<(uint, byte[])>();
        var o = ProtocolConstants.DataHeaderBytes;
        for (var i = 0; i < r; i++)
        {
            var seq = BinaryPrimitives.ReadUInt32LittleEndian(d.AsSpan(o));
            var len = BinaryPrimitives.ReadUInt16LittleEndian(d.AsSpan(o + 4));
            rel.Add((seq, d.AsSpan(o + 6, len).ToArray()));
            o += 6 + len;
        }

        var frames = new List<(byte, byte[])>();
        while (o + 3 <= d.Length)
        {
            var len = BinaryPrimitives.ReadUInt16LittleEndian(d.AsSpan(o));
            if (len == 0)
            {
                Assert.That(d.AsSpan(o).ToArray().All(b => b == 0), Is.True, "padding must be zeros");
                break;
            }

            frames.Add((d[o + 2], d.AsSpan(o + 3, len - 1).ToArray()));
            o += 2 + len;
        }

        return new Seg(
            BinaryPrimitives.ReadUInt32LittleEndian(d.AsSpan(1)),
            BinaryPrimitives.ReadUInt32LittleEndian(d.AsSpan(5)),
            BinaryPrimitives.ReadUInt32LittleEndian(d.AsSpan(9)),
            BinaryPrimitives.ReadUInt32LittleEndian(d.AsSpan(13)),
            d[17], d[18], d.Length, rel, frames);
    }

    public static IEnumerable<(byte Op, byte[] Payload)> SplitFrames(byte[] body)
    {
        var o = 0;
        while (o < body.Length)
        {
            var len = BinaryPrimitives.ReadUInt16LittleEndian(body.AsSpan(o));
            yield return (body[o + 2], body.AsSpan(o + 3, len - 1).ToArray());
            o += 2 + len;
        }
    }

    /// <summary>All frames in wire order: reliable bodies first, then unreliable.</summary>
    public IEnumerable<(byte Op, byte[] Payload)> AllFrames() =>
        Reliable.SelectMany(r => SplitFrames(r.Body)).Concat(Frames);
}

/// <summary>Visibility v0 and the train send path (K1.6 / K1.7).</summary>
public class SendTests
{
    private static List<Seg> For(List<(int Port, EndpointId To, byte[] Bytes)> sent, TestClient c) =>
        sent.Where(s => s.To.Equals(c.Endpoint) && s.Bytes[0] == Opcodes.UdpData).Select(s => Seg.Parse(s.Bytes)).ToList();

    private static IEnumerable<uint> StateIds(IEnumerable<Seg> segs) =>
        segs.SelectMany(s => s.Frames).Where(f => f.Op == Opcodes.State)
            .SelectMany(f =>
            {
                var n = BinaryPrimitives.ReadUInt16LittleEndian(f.Payload.AsSpan(4));
                return Enumerable.Range(0, n).Select(i => BinaryPrimitives.ReadUInt32LittleEndian(f.Payload.AsSpan(6 + 13 * i)));
            });

    private static (KrampusHarness H, TestClient[] C) Join(int n, ulong seed = 5)
    {
        var h = new KrampusHarness(seed: seed);
        var cs = Enumerable.Range(1, n).Select(i => new TestClient(h, i % 16, KrampusHarness.Ep(i), (ulong)(1000 + i))).ToArray();
        foreach (var c in cs)
            c.UdpHello();
        var sent = h.Step();
        foreach (var c in cs)
        {
            var ch = sent.Single(s => s.To.Equals(c.Endpoint) && s.Bytes[0] == Opcodes.UdpChallenge);
            c.UdpConnect(BinaryPrimitives.ReadUInt64LittleEndian(ch.Bytes.AsSpan(9)));
        }

        sent = h.Step();
        foreach (var c in cs)
        {
            var acc = sent.Single(s => s.To.Equals(c.Endpoint) && s.Bytes[0] == Opcodes.UdpAccept);
            c.SessionId = BinaryPrimitives.ReadUInt32LittleEndian(acc.Bytes.AsSpan(9));
        }

        foreach (var c in cs)
            c.Send(TestClient.HelloFrame("n" + c.Endpoint.Port));
        return (h, cs);
    }

    private static void Place(KrampusHarness h, TestClient c, float x, float y)
    {
        var slot = h.SlotOf(c);
        h.World.Players.X[slot] = x;
        h.World.Players.Y[slot] = y;
    }

    [Test]
    public void JoinTickCarriesWelcomeThenHotspotThenTickEndLast()
    {
        var (h, cs) = Join(1);
        var segs = For(h.Step(), cs[0]);
        Assert.That(segs, Has.Count.EqualTo(1));
        var s = segs[0];
        Assert.That(s.Session, Is.EqualTo(cs[0].SessionId));
        Assert.That((s.Index, s.Count), Is.EqualTo(((byte)0, (byte)1)));
        Assert.That(s.Ack, Is.EqualTo(2u), "client HELLO seq 1 received");
        var ops = s.AllFrames().Select(f => f.Op).ToList();
        Assert.That(ops.Take(3), Is.EqualTo(new[] { Opcodes.Welcome, Opcodes.Hotspot, Opcodes.Story }));
        Assert.That(ops[^1], Is.EqualTo(Opcodes.TickEnd));
        if (ops.Contains(Opcodes.Boss))
            Assert.That(ops[^2], Is.EqualTo(Opcodes.Boss));
        Assert.That(s.Reliable.Single().Seq, Is.EqualTo(1u));
        Assert.That(s.RelNext, Is.EqualTo(2u));
        var te = s.Frames.Last().Payload;
        Assert.That(BinaryPrimitives.ReadUInt32LittleEndian(te), Is.EqualTo(s.Tick));
    }

    [Test]
    public void InfoComesBeforeTheFirstStateRecordAndNearIsEveryTick()
    {
        var (h, cs) = Join(2);
        h.Step();
        Place(h, cs[0], 1000, 1000);
        Place(h, cs[1], 1030, 1000);
        var segs = For(h.Step(), cs[0]);
        var frames = segs.SelectMany(s => s.AllFrames()).ToList();
        var info = frames.FindIndex(f => f.Op == Opcodes.Info && BinaryPrimitives.ReadUInt32LittleEndian(f.Payload) == 2);
        var state = frames.FindIndex(f => f.Op == Opcodes.State);
        Assert.That(info, Is.GreaterThanOrEqualTo(0));
        Assert.That(state, Is.GreaterThan(info));
        for (var i = 0; i < 8; i++)
            Assert.That(StateIds(For(h.Step(), cs[0])), Is.EqualTo(new[] { 2u }));
    }

    [Test]
    public void FarRecordsOnlyOnTheStripeAndNeverPastKeep()
    {
        var (h, cs) = Join(3);
        h.Step();
        Place(h, cs[0], 3000, 3000);
        Place(h, cs[1], 3120, 3000);   // far tier
        Place(h, cs[2], 3156, 3000);   // past keep: never
        var viewerId = h.World.Players.Id[h.SlotOf(cs[0])];
        for (var i = 0; i < 12; i++)
        {
            var tick = h.Tick;
            var ids = StateIds(For(h.Step(), cs[0])).ToList();
            Assert.That(ids, Does.Not.Contain(3u));
            if ((tick & 3) == (viewerId & 3))
                Assert.That(ids, Is.EqualTo(new[] { 2u }), $"stripe tick {tick}");
            else
                Assert.That(ids, Is.Empty, $"off-stripe tick {tick}");
        }
    }

    [Test]
    public void HysteresisKeepsTo155AndLeavesBeyond()
    {
        var (h, cs) = Join(2);
        h.Step();
        Place(h, cs[0], 3000, 3000);
        Place(h, cs[1], 3149, 3000);
        var all = new List<Seg>();
        for (var i = 0; i < 4; i++) all.AddRange(For(h.Step(), cs[0]));
        Assert.That(StateIds(all), Does.Contain(2u));
        Place(h, cs[1], 3154.5f, 3000);
        all.Clear();
        for (var i = 0; i < 4; i++) all.AddRange(For(h.Step(), cs[0]));
        Assert.That(StateIds(all), Does.Contain(2u), "kept inside 155");
        Place(h, cs[1], 3156, 3000);
        all.Clear();
        for (var i = 0; i < 4; i++) all.AddRange(For(h.Step(), cs[0]));
        Assert.That(StateIds(all), Is.Empty);
        var leave = all.SelectMany(s => s.AllFrames()).Single(f => f.Op == Opcodes.Leave);
        Assert.That(BinaryPrimitives.ReadUInt16LittleEndian(leave.Payload.AsSpan(4)), Is.EqualTo(1));
        Assert.That(BinaryPrimitives.ReadUInt32LittleEndian(leave.Payload.AsSpan(6)), Is.EqualTo(2u));
        Place(h, cs[1], 3151, 3000);
        all.Clear();
        for (var i = 0; i < 4; i++) all.AddRange(For(h.Step(), cs[0]));
        Assert.That(StateIds(all), Is.Empty, "no re-entry above 150");
    }

    [Test]
    public void ByeSendsLeaveToViewersWithinFourTicks()
    {
        var (h, cs) = Join(2);
        h.Step();
        Place(h, cs[0], 5000, 5000);
        Place(h, cs[1], 5010, 5000);
        h.Step();
        cs[1].Bye();
        var all = new List<Seg>();
        for (var i = 0; i < 5; i++) all.AddRange(For(h.Step(), cs[0]));
        var leaves = all.SelectMany(s => s.AllFrames()).Where(f => f.Op == Opcodes.Leave).ToList();
        Assert.That(leaves, Has.Count.EqualTo(1));
        Assert.That(BinaryPrimitives.ReadUInt32LittleEndian(leaves[0].Payload.AsSpan(6)), Is.EqualTo(2u));
    }

    [Test]
    public void UnackedReliableIsResentFiveTicksLaterAndTrimmedOnAck()
    {
        var (h, cs) = Join(1);
        var t0 = h.Tick;
        Assert.That(For(h.Step(), cs[0]).Single().Reliable.Single().Seq, Is.EqualTo(1u));
        for (var i = 1; i < 5; i++)
            Assert.That(For(h.Step(), cs[0]).Single().Reliable, Is.Empty, $"tick {t0 + i}");
        Assert.That(For(h.Step(), cs[0]).Single().Reliable.Single().Seq, Is.EqualTo(1u), "resend at +5");
        cs[0].Ack = 2;
        cs[0].Data();
        for (var i = 0; i < 6; i++)
            Assert.That(For(h.Step(), cs[0]).Single().Reliable, Is.Empty);
    }

    [Test]
    public void CrowdSplitsIntoEqualSegmentsWithConsistentNseg()
    {
        const int n = 400;
        var (h, cs) = Join(n);
        h.Step();
        var p = h.World.Players;
        for (var i = 0; i < n; i++)
            Place(h, cs[i], 2000 + (i % 20) * 1.5f, 2000 + (i / 20) * 1.5f);
        for (var t = 0; t < 4; t++)
        {
            var sent = h.Step();
            var segs = For(sent, cs[0]);
            Assert.That(segs.Count, Is.GreaterThan(3));
            Assert.That(segs.Select(s => (int)s.Index), Is.EqualTo(Enumerable.Range(0, segs.Count)));
            Assert.That(segs.All(s => s.Count == segs.Count), Is.True);
            Assert.That(segs.Take(segs.Count - 1).All(s => s.Length == PortIo.TrainSegmentBytes), Is.True);
            Assert.That(sent.All(s => s.Bytes.Length <= ProtocolConstants.DatagramMaxBytes), Is.True);
            Assert.That(segs.Last().Frames.Last().Op, Is.EqualTo(Opcodes.TickEnd));
            var ids = StateIds(segs).ToList();
            Assert.That(ids, Has.Count.EqualTo(n - 1));
            Assert.That(ids.Distinct().Count(), Is.EqualTo(n - 1));
            // Reliable before state across the whole train.
            var firstState = segs.FindIndex(s => s.Frames.Any(f => f.Op == Opcodes.State));
            Assert.That(segs.Skip(firstState + 1).All(s => s.Reliable.Count == 0), Is.True);
        }
    }

    [Test]
    public void HotspotIsSentToEveryoneAtThePeriodBoundary()
    {
        var (h, cs) = Join(2);
        List<(int Port, EndpointId To, byte[] Bytes)> sent;
        do
        {
            sent = h.Step();
            foreach (var c in cs)
            {
                var last = For(sent, c).LastOrDefault();
                if (last != null)
                    c.Ack = last.RelNext;
                c.Data();
            }
        }
        while (h.Tick <= 1200);
        Assert.That(h.Tick - 1, Is.EqualTo(1200u));
        foreach (var c in cs)
        {
            var hs = For(sent, c).SelectMany(s => s.AllFrames()).Where(f => f.Op == Opcodes.Hotspot).ToList();
            Assert.That(hs, Has.Count.EqualTo(1));
            Assert.That(BinaryPrimitives.ReadUInt32LittleEndian(hs[0].Payload), Is.EqualTo(1200u));
            Assert.That(BinaryPrimitives.ReadSingleLittleEndian(hs[0].Payload.AsSpan(4)), Is.EqualTo((float)h.World.Hotspot.X));
        }
    }
}
