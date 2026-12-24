using System.Buffers.Binary;
using ChristmasKrampus.Game;
using ChristmasKrampus.Net;
using ChristmasKrampus.Transport;
using OldWire = FantasyPilotMike.Net.Wire;

namespace ChristmasKrampusTests;

/// <summary>
/// K1.8: golden bytes for every datagram class the server sends. Each frame the new server emits in a scripted
/// session is compared byte for byte with the old server's encoder (<c>FantasyPilotMike.Net.Wire</c>) fed the same
/// values, and one complete join datagram is pinned as hex.
/// </summary>
public class GoldenDatagramTests
{
    private static List<Seg> DataFor(List<(int Port, EndpointId To, byte[] Bytes)> sent, TestClient c) =>
        sent.Where(s => s.To.Equals(c.Endpoint) && s.Bytes[0] == Opcodes.UdpData).Select(s => Seg.Parse(s.Bytes)).ToList();

    private static byte[] Raw((byte Op, byte[] Payload) f)
    {
        var b = new byte[3 + f.Payload.Length];
        BinaryPrimitives.WriteUInt16LittleEndian(b, (ushort)(1 + f.Payload.Length));
        b[2] = f.Op;
        f.Payload.CopyTo(b, 3);
        return b;
    }

    private static byte[] Old(Action<List<byte>> write)
    {
        var l = new List<byte>();
        write(l);
        return l.ToArray();
    }

    private static List<(byte Op, byte[] Payload)> FramesOf(IEnumerable<Seg> segs) => segs.SelectMany(s => s.AllFrames()).ToList();

    private static (byte Op, byte[] Payload) One(List<(byte Op, byte[] Payload)> frames, byte op) => frames.Single(f => f.Op == op);

    [Test]
    public void EveryDatagramClassMatchesTheOldEncoders()
    {
        var h = new KrampusHarness(seed: 9);
        var a = new TestClient(h, 3, KrampusHarness.Ep(1), 0x1122334455667788UL);

        // CHALLENGE (17 B) and ACCEPT (13 B).
        a.UdpHello();
        var ch = h.Step().Single(s => s.To.Equals(a.Endpoint)).Bytes;
        var cookie = BinaryPrimitives.ReadUInt64LittleEndian(ch.AsSpan(9));
        Assert.That(ch, Is.EqualTo(OldWire.Challenge(a.Nonce, cookie)));
        a.UdpConnect(cookie);
        var acc = h.Step().Single(s => s.To.Equals(a.Endpoint)).Bytes;
        a.SessionId = BinaryPrimitives.ReadUInt32LittleEndian(acc.AsSpan(9));
        Assert.That(acc, Is.EqualTo(OldWire.Accept(a.Nonce, a.SessionId)));

        // Join: DATA with WELCOME + HOTSPOT + STORY reliable, then BOSS (if in range) and TICK_END.
        a.Send(TestClient.HelloFrame("Ada"));
        var tick = h.Tick;
        var join = DataFor(h.Step(), a).Single();
        var p = h.World.Players;
        var sa = h.SlotOf(a);
        var f = FramesOf([join]);
        var boss = h.World.Boss;
        var anchor = BossAnchors.ForPeriod(boss.PeriodIndex);
        var inRange = CastGeometry.InRange(p.X[sa], p.Y[sa], anchor.X, anchor.Y);
        Assert.That(Raw(One(f, Opcodes.Welcome)), Is.EqualTo(Old(l => OldWire.AppendWelcome(l, 1, tick, p.X[sa], p.Y[sa], "Ada"))));
        Assert.That(Raw(One(f, Opcodes.Hotspot)), Is.EqualTo(Old(l => OldWire.AppendHotspot(
            l, tick, (float)h.World.Hotspot.X, (float)h.World.Hotspot.Y, 200f))));
        Assert.That(Raw(One(f, Opcodes.Story)), Is.EqualTo(Old(l => OldWire.AppendStory(
            l, boss.PeriodIndex, boss.Phase, boss.CastId, boss.Pieces, boss.Defeated ? (byte)1 : (byte)0))));
        if (inRange)
        {
            Assert.That(Raw(One(f, Opcodes.Boss)), Is.EqualTo(Old(l => OldWire.AppendBossFrame(
                l, boss.PeriodIndex, boss.Phase, boss.CastId, boss.Aim, boss.TicksLeft, boss.HpBand))));
        }
        else
        {
            Assert.That(f.Any(x => x.Op == Opcodes.Boss), Is.False);
        }

        Assert.That(Raw(One(f, Opcodes.TickEnd)), Is.EqualTo(Old(l => OldWire.AppendTickEnd(
            l, tick, 0, p.X[sa], p.Y[sa], inRange ? PlayerFlags.Engaged : (byte)0, 0))));
        Assert.That((join.Session, join.Ack, join.Tick, join.RelNext, join.Index, join.Count, join.Reliable.Count),
            Is.EqualTo((a.SessionId, 2u, tick, 2u, (byte)0, (byte)1, 1)));
        var joinReliable = 6 + Raw(One(f, Opcodes.Welcome)).Length + 19 + 8;
        Assert.That(join.Length, Is.EqualTo(21 + joinReliable + (inRange ? 11 : 0) + 21));

        // INFO + STATE: B joins next to A.
        var b = h.Connect(2, port: 5);
        b.Send(TestClient.HelloFrame("Bob"));
        h.Step();
        var sb = h.SlotOf(b);
        p.X[sb] = p.X[sa] + 10;
        p.Y[sb] = p.Y[sa];
        var bJoinTick = h.Tick - 1;
        tick = h.Tick;
        var sent = h.Step();
        var fa = FramesOf(DataFor(sent, a));
        Assert.That(Raw(One(fa, Opcodes.Info)), Is.EqualTo(Old(l => OldWire.AppendInfo(l, 2, "Bob"))));
        Assert.That(Raw(One(fa, Opcodes.State)), Is.EqualTo(Old(l => OldWire.AppendState(
            l, tick, new ushort[] { 2 }, new[] { p.X[sb] }, new[] { p.Y[sb] }, new byte[] { 0 }, 0, 1))));
        Assert.That(bJoinTick, Is.LessThan(tick));

        // RESULT, then REJECT 15 (USE too soon) and REJECT 16 (LAYER not allowed on the open map).
        a.Send(TestClient.UseFrame(7).Concat(TestClient.UseFrame(8)).Concat(TestClient.LayerFrame(0, 3)).ToArray());
        tick = h.Tick;
        fa = FramesOf(DataFor(h.Step(), a));
        var result = One(fa, Opcodes.Result);
        var outcome = BinaryPrimitives.ReadUInt16LittleEndian(result.Payload.AsSpan(4));
        var balance = BinaryPrimitives.ReadUInt64LittleEndian(result.Payload.AsSpan(6));
        Assert.That(Raw(result), Is.EqualTo(Old(l => OldWire.AppendResult(l, 7, outcome, balance))));
        var rejects = fa.Where(x => x.Op == Opcodes.Reject).Select(Raw).ToList();
        Assert.That(rejects, Is.EqualTo(new[]
        {
            // Same order as the old world: parked LAYERs are applied before parked USEs.
            Old(l => OldWire.AppendReject(l, Opcodes.Layer, 16)),
            Old(l => OldWire.AppendReject(l, Opcodes.Use, 15)),
        }));

        // LEAVE: B says BYE; A hears it on its next stripe tick.
        b.Bye();
        var leaves = new List<((byte Op, byte[] Payload) F, uint Tick)>();
        for (var i = 0; i < 5; i++)
        {
            var t = h.Tick;
            leaves.AddRange(FramesOf(DataFor(h.Step(), a)).Where(x => x.Op == Opcodes.Leave).Select(x => (x, t)));
        }

        var (leave, lt) = leaves.Single();
        Assert.That(Raw(leave), Is.EqualTo(Old(l => OldWire.AppendLeave(l, lt, new ushort[] { 2 }))));
    }

    /// <summary>The complete join datagram for a fixed seed, endpoint, nonce and name (open map, zero cookie secret).</summary>
    [Test]
    public void JoinDatagramIsPinned()
    {
        var h = new KrampusHarness(seed: 42);
        var c = h.Connect(1, port: 0, nonce: 77);
        c.Send(TestClient.HelloFrame("Ada"));
        var d = h.Step().Single(s => s.To.Equals(c.Endpoint)).Bytes;
        var hex = Convert.ToHexString(d);
        TestContext.Out.WriteLine(hex);
        Assert.That(hex, Is.EqualTo(PinnedJoinHex));
    }

    private const string PinnedJoinHex =
        "053568CB7D020000000200000002000000000101000100000032001500810100000002000000516F2344971912460341646111008602000000"
        + "AC30E0453166F244000048430600A300000000001300870200000000000000516F2344971912460000";
}
