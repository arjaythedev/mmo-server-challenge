using System.Buffers.Binary;
using System.Text;
using ChristmasKrampus.Net;
using ChristmasKrampus.Simulation;
using ChristmasKrampus.Terrain;
using ChristmasKrampus.Transport;

namespace ChristmasKrampusTests;

/// <summary>
/// K4 hardening: join waves, mass BYE and timeout fan-out, reliable delivery under loss in both directions,
/// terrain layer rejects, and the slot-cap behaviour.
/// </summary>
public class HardeningTests
{
    /// <summary>A small crowded square (16 x 16 cells) on layer 0 so everyone sees everyone (INFO, STATE, LEAVE).</summary>
    private static TerrainMap CrowdMap()
    {
        var sb = new StringBuilder("free 3\nhotspot 2\n");
        for (var r = 0; r < 400; r++)
        {
            for (var c = 0; c < 400; c++)
                sb.Append(r is >= 192 and < 208 && c is >= 192 and < 208 ? '3' : '2');
            sb.Append('\n');
        }

        return TerrainMap.Parse(sb.ToString());
    }

    private static byte[]? Find(IEnumerable<(int Port, EndpointId To, byte[] Bytes)> sent, EndpointId to, byte op) =>
        sent.Where(s => s.To.Equals(to) && s.Bytes[0] == op).Select(s => s.Bytes).FirstOrDefault();

    /// <summary>Handshake <paramref name="n"/> clients together (HELLO in one tick, CONNECT in the next), so none idles out.</summary>
    private static TestClient[] Wave(KrampusHarness h, int n, int firstEp = 1)
    {
        var clients = new TestClient[n];
        for (var i = 0; i < n; i++)
        {
            clients[i] = new TestClient(h, i % 16, KrampusHarness.Ep(firstEp + i), (ulong)(5000 + firstEp + i));
            clients[i].UdpHello();
        }

        var byTo = h.Step().Where(s => s.Bytes[0] == Opcodes.UdpChallenge).ToDictionary(s => s.To, s => s.Bytes);
        foreach (var c in clients)
            c.UdpConnect(BinaryPrimitives.ReadUInt64LittleEndian(byTo[c.Endpoint].AsSpan(9)));
        var accepts = h.Step().Where(s => s.Bytes[0] == Opcodes.UdpAccept).ToDictionary(s => s.To, s => s.Bytes);
        foreach (var c in clients)
            c.SessionId = BinaryPrimitives.ReadUInt32LittleEndian(accepts[c.Endpoint].AsSpan(9));
        return clients;
    }

    // ---------------------------------------------------------------- join wave

    /// <summary>
    /// 3,000 clients HELLO in one tick over all 16 ports on eight real worker threads, then CONNECT in the next tick and
    /// send the game HELLO in the third. Everyone gets a challenge, an accept and a WELCOME; ids are unique and dense.
    /// </summary>
    [Test]
    public void JoinWaveOfThreeThousandIsAllWelcomedWithUniqueIds()
    {
        const int n = 3000;
        var h = new KrampusHarness(seed: 5, workers: 8, cap: 4096, threaded: true);
        var clients = new TestClient[n];
        for (var i = 0; i < n; i++)
        {
            clients[i] = new TestClient(h, i % 16, KrampusHarness.Ep(i + 1), (ulong)(5000 + i));
            clients[i].UdpHello();
        }

        var sent = h.Step();
        var byTo = sent.Where(s => s.Bytes[0] == Opcodes.UdpChallenge).ToDictionary(s => s.To, s => s.Bytes);
        Assert.That(byTo, Has.Count.EqualTo(n), "a challenge for every HELLO");
        foreach (var c in clients)
            c.UdpConnect(BinaryPrimitives.ReadUInt64LittleEndian(byTo[c.Endpoint].AsSpan(9)));

        sent = h.Step();
        var accepts = sent.Where(s => s.Bytes[0] == Opcodes.UdpAccept).ToDictionary(s => s.To, s => s.Bytes);
        Assert.That(accepts, Has.Count.EqualTo(n), "an accept for every CONNECT");
        foreach (var c in clients)
        {
            c.SessionId = BinaryPrimitives.ReadUInt32LittleEndian(accepts[c.Endpoint].AsSpan(9));
            c.Send(TestClient.HelloFrame("w" + c.Endpoint.Port));
        }

        Assert.That(clients.Select(c => c.SessionId).Distinct().Count(), Is.EqualTo(n));
        var welcomed = new HashSet<EndpointId>();
        var oversize = 0;
        for (var t = 0; t < 4; t++)
        {
            foreach (var s in h.Step())
            {
                if (s.Bytes.Length > 1400)
                    oversize++;
                if (s.Bytes[0] != Opcodes.UdpData)
                    continue;
                if (FrameInspector.ExtractGameFrames(s.Bytes).Any(f => f.Opcode == Opcodes.Welcome))
                    welcomed.Add(s.To);
            }
        }

        Assert.That(welcomed, Has.Count.EqualTo(n));
        Assert.That(oversize, Is.EqualTo(0), "datagrams stay within 1,400 bytes");
        var p = h.World.Players;
        var ids = new List<uint>();
        for (var s = 0; s < h.World.HighWater; s++)
        {
            if (p.State[s] == SlotState.Welcomed)
                ids.Add(p.Id[s]);
        }

        Assert.That(ids, Has.Count.EqualTo(n));
        ids.Sort();
        Assert.That(ids.First(), Is.EqualTo(1u));
        Assert.That(ids.Distinct().Count(), Is.EqualTo(n));
    }

    // ---------------------------------------------------------------- BYE, timeout, LEAVE fan-out

    /// <summary>
    /// 90 players in one crowd: 30 say BYE, 30 go silent (the 5 s timeout), 30 stay. Every survivor must hear a LEAVE for
    /// all 60 departed ids, and every departed slot is freed afterwards.
    /// </summary>
    [Test]
    public void MassByeAndTimeoutFanOutLeaveToEverySurvivor()
    {
        const int n = 90;
        var h = new KrampusHarness(seed: 9, terrain: CrowdMap(), workers: 2, cap: 256, threaded: true);
        var clients = Wave(h, n);
        for (var i = 0; i < n; i++)
            clients[i].Send(TestClient.HelloFrame("p" + i));
        h.Step();
        h.Step();
        var p = h.World.Players;
        var idOf = clients.Select(c => p.Id[h.SlotOf(c)]).ToArray();
        Assert.That(idOf.All(id => id != 0));

        var leavers = new HashSet<uint>();
        for (var i = 0; i < 60; i++)
            leavers.Add(idOf[i]);
        var survivors = Enumerable.Range(60, 30).ToArray();
        var lc = survivors.ToDictionary(i => i, i => new LossyClient(clients[i]));
        var start = h.Tick;
        for (var t = 0; t < 130; t++)
        {
            if (t == 5)
            {
                for (var i = 0; i < 30; i++)
                    clients[i].Bye();
            }

            // Clients 30..59 are silent after the join: the 5 s idle timeout closes them. Survivors ack and stay alive.
            foreach (var i in survivors)
                lc[i].Transmit(null, false);
            foreach (var s in h.Step())
            {
                var who = Array.FindIndex(survivors, i => clients[i].Endpoint.Equals(s.To));
                if (who >= 0 && s.Bytes[0] == Opcodes.UdpData)
                    lc[survivors[who]].Receive(s.Bytes);
            }
        }

        // Per survivor: ids it was told about (INFO) and has not yet heard LEAVE for. LEAVE is owed only for listed ids.
        var leavesHeard = 0;
        var listed = survivors.ToDictionary(i => i, _ => new HashSet<uint>());
        foreach (var i in survivors)
        {
            foreach (var (op, payload) in lc[i].Events)
            {
                var set = listed[i];
                if (op == Opcodes.Info)
                    set.Add(BinaryPrimitives.ReadUInt32LittleEndian(payload));
                else if (op == Opcodes.Leave)
                {
                    for (var o = 6; o + 4 <= payload.Length; o += 4)
                    {
                        var id = BinaryPrimitives.ReadUInt32LittleEndian(payload.AsSpan(o));
                        set.Remove(id);
                        if (leavers.Contains(id))
                            leavesHeard++;
                    }
                }
            }
        }

        Assert.That(h.Tick - start, Is.GreaterThan(100u));
        foreach (var i in survivors)
            Assert.That(listed[i].Overlaps(leavers), Is.False, $"survivor {i} still lists {listed[i].Intersect(leavers).Count()} departed ids");
        Assert.That(leavesHeard, Is.GreaterThan(30 * 10), "survivors did hear LEAVEs for the departed");
        var live = Enumerable.Range(0, h.World.HighWater).Count(s => p.State[s] == SlotState.Welcomed);
        var free = Enumerable.Range(0, h.World.HighWater).Count(s => p.State[s] == SlotState.Free);
        Assert.That(live, Is.EqualTo(30));
        Assert.That(free, Is.EqualTo(h.World.HighWater - 30));
    }

    // ---------------------------------------------------------------- reliable delivery under loss

    /// <summary>One client with a reliable window of its own, a lossy line, and a record of what the server delivered.</summary>
    private sealed class LossyClient
    {
        public readonly TestClient C;
        public readonly SortedDictionary<uint, byte[]> Unacked = new();
        public readonly HashSet<uint> Got = new();
        public readonly List<byte> Ops = new();
        /// <summary>Frames of newly received reliable bodies, in arrival order (a resend is not repeated).</summary>
        public readonly List<(byte Op, byte[] Payload)> Events = new();

        public LossyClient(TestClient c) => C = c;

        /// <summary>Server -> client: apply the ack field, then take every reliable body, in any order, once.</summary>
        public void Receive(byte[] d)
        {
            if (!Wire.TryParseDataHeader(d, out _, out var ack, out _, out _, out _, out _, out var nrel, out var off))
                return;
            foreach (var k in Unacked.Keys.Where(k => k < ack).ToList())
                Unacked.Remove(k);
            for (var i = 0; i < nrel; i++)
            {
                var seq = BinaryPrimitives.ReadUInt32LittleEndian(d.AsSpan(off));
                var len = BinaryPrimitives.ReadUInt16LittleEndian(d.AsSpan(off + 4));
                off += 6;
                if (seq >= C.Ack && Got.Add(seq))
                    Wire.ForEachFrame(d.AsSpan(off, len), (op, payload) =>
                    {
                        Ops.Add(op);
                        Events.Add((op, payload.ToArray()));
                        return true;
                    });
                off += len;
            }

            while (Got.Contains(C.Ack))
                C.Ack++;
        }

        /// <summary>Client -> server: a new body (optional) plus every unacked one, or a bare ack.</summary>
        public void Transmit(byte[]? frames, bool lose)
        {
            if (frames is not null)
                Unacked[C.NextSeq++] = frames;
            if (lose)
                return;
            C.Data(Unacked.Select(kv => (kv.Key, kv.Value)).ToArray());
        }
    }

    /// <summary>
    /// 40 clients in a crowd, random loss in both directions for 200 ticks, then a loss-free drain. The server must
    /// still deliver every client body in order exactly once (cursor equals the client's count) and every server
    /// reliable body must reach every client (contiguous), with the outbound queues empty at the end.
    /// </summary>
    [TestCase(1UL, 0.3)]
    [TestCase(8UL, 0.5)]
    public void ReliableStreamsSurviveRandomLossBothWays(ulong seed, double loss)
    {
        const int n = 40;
        var h = new KrampusHarness(seed: seed, terrain: CrowdMap(), workers: 2, cap: 128, threaded: true);
        var rng = new Random((int)seed * 7919);
        var lc = new LossyClient[n];
        // The handshake runs loss-free (stateless, retried by the real client).
        var wave = Wave(h, n);
        for (var i = 0; i < n; i++)
            lc[i] = new LossyClient(wave[i]);

        var moveSeq = new uint[n];
        for (var t = 0; t < 260; t++)
        {
            var lossy = t < 200;
            for (var i = 0; i < n; i++)
            {
                byte[]? frames = null;
                if (t == 0)
                    frames = TestClient.HelloFrame("L" + i);
                else if (t == 200)
                    frames = TestClient.MoveFrame(++moveSeq[i], 0, 0); // stand still so no new reliable traffic is born
                else if (lossy && t % 3 == 0)
                    frames = TestClient.MoveFrame(++moveSeq[i], (float)Math.Cos(t + i), (float)Math.Sin(t + i));
                else if (lossy && t % 11 == i % 11)
                    frames = TestClient.UseFrame((uint)t);
                lc[i].Transmit(frames, lossy && rng.NextDouble() < loss);
            }

            foreach (var s in h.Step())
            {
                if (s.Bytes[0] != Opcodes.UdpData)
                    continue;
                if (lossy && rng.NextDouble() < loss)
                    continue;
                var who = Array.FindIndex(lc, x => x.C.Endpoint.Equals(s.To));
                lc[who].Receive(s.Bytes);
            }
        }

        // One more round so the final acks reach the server before its queues are inspected.
        for (var round = 0; round < 2; round++)
        {
            for (var i = 0; i < n; i++)
                lc[i].Transmit(null, false);
            foreach (var s in h.Step().Where(s => s.Bytes[0] == Opcodes.UdpData))
                lc[Array.FindIndex(lc, x => x.C.Endpoint.Equals(s.To))].Receive(s.Bytes);
        }

        for (var i = 0; i < n; i++)
        {
            var slot = h.SlotOf(lc[i].C);
            var s = h.World.Sessions[slot]!;
            Assert.That(h.World.Players.State[slot], Is.EqualTo(SlotState.Welcomed), $"client {i} welcomed");
            Assert.That(s.RecvNext, Is.EqualTo(lc[i].C.NextSeq), $"client {i}: server cursor");
            Assert.That(lc[i].Unacked, Is.Empty, $"client {i}: unacked client bodies");
            Assert.That(lc[i].C.Ack, Is.EqualTo(s.SendNext), $"client {i}: server reliable bodies delivered");
            Assert.That(s.Out.Count, Is.EqualTo(0), $"client {i}: server outbound queue drained");
            Assert.That(lc[i].Ops.Count(o => o == Opcodes.Welcome), Is.EqualTo(1), "WELCOME exactly once");
            Assert.That(lc[i].Ops.Count(o => o == Opcodes.Info), Is.GreaterThan(0), $"client {i}: INFO arrived");
        }
    }

    // ---------------------------------------------------------------- terrain layers

    /// <summary>Columns 0-199 allow layer 0 only ('1'); columns 200-399 allow layers 0 and 1 ('3'); free layers 0 and 1.</summary>
    private static TerrainMap SplitMap()
    {
        var row = new string('1', 200) + new string('3', 200);
        return TerrainMap.Parse("free 3\nhotspot 2\n" + string.Join("\n", Enumerable.Repeat(row, 400)) + "\n");
    }

    /// <summary>Every cell allows layers 0-2; layers 0 and 1 are free, so layer 2 is locked (17) and layer 3 is off the map (16).</summary>
    private static TerrainMap LockedMap() =>
        TerrainMap.Parse("free 3\nhotspot 2\n" + string.Join("\n", Enumerable.Repeat(new string('7', 400), 400)) + "\n");

    private static List<(byte Op, byte[] Payload)> FramesFor(List<(int Port, EndpointId To, byte[] Bytes)> sent, TestClient c) =>
        sent.Where(s => s.To.Equals(c.Endpoint) && s.Bytes[0] == Opcodes.UdpData)
            .SelectMany(s => FrameInspector.ExtractGameFrames(s.Bytes)).Select(f => (f.Opcode, f.Payload)).ToList();

    [Test]
    public void LayerSwitchHonoursTheCellMask()
    {
        var h = new KrampusHarness(seed: 3, terrain: SplitMap());
        var a = h.Connect(1);
        a.Send(TestClient.HelloFrame("Lay"));
        h.Step();
        var slot = h.SlotOf(a);
        var p = h.World.Players;
        p.X[slot] = 100; // column 4: layer 0 only
        p.Y[slot] = 5000;

        a.Send(TestClient.LayerFrame(1, 1));
        var rej = FramesFor(h.Step(), a).Where(f => f.Op == Opcodes.Reject).ToList();
        Assert.That(rej, Has.Count.EqualTo(1));
        Assert.That(rej[0].Payload, Is.EqualTo(new byte[] { Opcodes.Layer, 16 }), "cell does not allow layer 1");
        Assert.That(p.Layer[slot], Is.EqualTo((byte)0));

        p.X[slot] = 7000; // layers 0 and 1 allowed
        a.Send(TestClient.LayerFrame(2, 1));
        Assert.That(FramesFor(h.Step(), a).Any(f => f.Op == Opcodes.Reject), Is.False);
        Assert.That(p.Layer[slot], Is.EqualTo((byte)1));

        a.Send(TestClient.LayerFrame(3, 1)); // same layer: no-op, no reject
        Assert.That(FramesFor(h.Step(), a).Any(f => f.Op == Opcodes.Reject), Is.False);

        a.Send(TestClient.LayerFrame(4, 0));
        h.Step();
        Assert.That(p.Layer[slot], Is.EqualTo((byte)0));

        // On layer 1 near the boundary, walking west must not enter the layer-0-only half.
        a.Send(TestClient.LayerFrame(5, 1));
        h.Step();
        p.X[slot] = 5010f; // column 200 starts at x = 5000
        a.Send(TestClient.MoveFrame(1, -1, 0));
        for (var i = 0; i < 8; i++)
            h.Step();
        Assert.That(p.X[slot], Is.GreaterThanOrEqualTo(5000f), "layer 1 may not enter cells that forbid it");
        Assert.That(p.Layer[slot], Is.EqualTo((byte)1));
    }

    [Test]
    public void LockedAndOffMapLayersAreRejectedWith17And16()
    {
        var h = new KrampusHarness(seed: 4, terrain: LockedMap());
        var a = h.Connect(1);
        a.Send(TestClient.HelloFrame("Lk"));
        h.Step();
        a.Send(TestClient.LayerFrame(1, 2).Concat(TestClient.LayerFrame(2, 3)).ToArray());
        var rej = FramesFor(h.Step(), a).Where(f => f.Op == Opcodes.Reject).Select(f => f.Payload).ToList();
        Assert.That(rej, Is.EqualTo(new[]
        {
            new byte[] { Opcodes.Layer, 17 },
            new byte[] { Opcodes.Layer, 16 },
        }));
    }

    // ---------------------------------------------------------------- slot cap

    /// <summary>
    /// The old server has no cap at all (its tables grow), so there is no old behaviour to copy. Krampus refuses a CONNECT
    /// past the slot cap: no ACCEPT, no session id, no slot, one counter tick; the client times out. A freed slot is reusable.
    /// </summary>
    [Test]
    public void ConnectPastTheCapGetsNoAcceptAndNoSlot()
    {
        var h = new KrampusHarness(cap: 64, workers: 1);
        var live = Wave(h, 64).ToList();
        Assert.That(h.World.Players.State.Count(s => s == SlotState.Connected), Is.EqualTo(64));

        var extra = new TestClient(h, 0, KrampusHarness.Ep(500), 777UL);
        extra.UdpHello(); // a challenge is stateless and still answered
        var ch = Find(h.Step(), extra.Endpoint, Opcodes.UdpChallenge);
        Assert.That(ch, Is.Not.Null);
        extra.UdpConnect(BinaryPrimitives.ReadUInt64LittleEndian(ch!.AsSpan(9)));
        var sent = h.Step();
        Assert.That(Find(sent, extra.Endpoint, Opcodes.UdpAccept), Is.Null, "no accept past the cap");
        Assert.That(sent.Any(s => s.To.Equals(extra.Endpoint)), Is.False, "nothing is sent to the refused client");
        Assert.That(h.World.Players.State.Count(s => s == SlotState.Connected), Is.EqualTo(64));
        Assert.That(h.Team.Workers[0].Stats.SlotCapRefused, Is.EqualTo(1));

        // One client leaves; once its slot is free the refused client's retry is accepted.
        live[0].Bye();
        for (var i = 0; i < 6; i++)
        {
            foreach (var c in live.Skip(1))
                c.Data();
            h.Step();
        }

        extra.UdpConnect(BinaryPrimitives.ReadUInt64LittleEndian(ch.AsSpan(9)));
        sent = h.Step();
        Assert.That(Find(sent, extra.Endpoint, Opcodes.UdpAccept), Is.Not.Null, "accepted once a slot is free");
    }
}
