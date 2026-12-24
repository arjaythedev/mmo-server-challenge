using System.Buffers.Binary;
using System.Text;
using ChristmasKrampus.Net;
using ChristmasKrampus.Runtime;
using ChristmasKrampus.Simulation;
using ChristmasKrampus.Transport;

namespace ChristmasKrampusTests;

/// <summary>
/// K2.5: the phase barrier under stress, and the same scripted game giving the same result at N = 1, 2 and 8
/// (N = 2 and 8 run every tick on real threads with the real barriers).
/// </summary>
public class TeamTests
{
    /// <summary>
    /// 1e6 barrier epochs with 8 threads. In each epoch every thread writes its epoch number before the barrier and
    /// then checks every other thread's: nobody may still be behind (a leak) or already two ahead (an overtake).
    /// </summary>
    [TestCase(false, 1_000_000)]
    [TestCase(true, 200_000)] // the oversubscribed mode (yield while spinning)
    public void BarrierStressEightWorkers(bool yieldWhileSpinning, int epochs)
    {
        const int n = 8;
        var b = new WorkerBarrier(n, yieldWhileSpinning);
        var marks = new long[n * 16]; // one cache line per thread
        var failures = 0L;
        var threads = new Thread[n];
        for (var w = 0; w < n; w++)
        {
            var me = w;
            threads[w] = new Thread(() =>
            {
                for (var e = 1; e <= epochs; e++)
                {
                    Volatile.Write(ref marks[me * 16], e);
                    b.SignalAndWait();
                    // After epoch e's barrier every thread has written e; none can have written e + 2 yet,
                    // because that needs everyone (us included) through epoch e + 1.
                    var probe = (me + e) % n;
                    var seen = Volatile.Read(ref marks[probe * 16]);
                    if (seen < e || seen > e + 1)
                        Interlocked.Increment(ref failures);
                }
            }) { IsBackground = true };
        }

        foreach (var t in threads)
            t.Start();
        foreach (var t in threads)
            Assert.That(t.Join(TimeSpan.FromMinutes(3)), Is.True, "barrier deadlocked");
        Assert.That(Interlocked.Read(ref failures), Is.EqualTo(0));
        Assert.That(b.Phase, Is.EqualTo(epochs));
    }

    /// <summary>
    /// Layer 0 only in a 400 × 400 square in the middle (16 × 16 cells), layer 1 everywhere: everyone spawns in the square,
    /// stays crowded on layer 0 (near and far tiers, INFO, LEAVE), and LAYER 1 lets players wander out (REJECT 16 on the
    /// way back outside the square).
    /// </summary>
    private static ChristmasKrampus.Terrain.TerrainMap CrowdMap()
    {
        var sb = new StringBuilder("free 3\nhotspot 2\n");
        for (var r = 0; r < 400; r++)
        {
            for (var c = 0; c < 400; c++)
                sb.Append(r is >= 192 and < 208 && c is >= 192 and < 208 ? '3' : '2');
            sb.Append('\n');
        }

        return ChristmasKrampus.Terrain.TerrainMap.Parse(sb.ToString());
    }

    private static (float Dx, float Dy) Dir(int i, uint tick)
    {
        var phase = (uint)(tick / 9) * 2654435761u ^ (uint)i * 40503u;
        if (phase % 7 == 0)
            return (0, 0);
        var a = (phase % 3600) / 3600.0 * Math.PI * 2;
        return ((float)Math.Cos(a), (float)Math.Sin(a));
    }

    private sealed record Outcome(List<string> Players, List<Dictionary<string, List<string>>> Traffic, int Records, int Leaves, int Infos);

    /// <summary>
    /// Canonical form of one endpoint's datagrams in one tick: handshake replies as bytes; DATA as its frames, with
    /// STATE split into records and LEAVE into ids (their order follows slot order, which depends on N), everything
    /// else (WELCOME, INFO, HOTSPOT, REJECT, TICK_END) byte for byte; then sorted.
    /// </summary>
    private static List<string> Canonical(IEnumerable<byte[]> datagrams, ref int records, ref int leaves, ref int infos)
    {
        var items = new List<string>();
        foreach (var d in datagrams)
        {
            if (d[0] != Opcodes.UdpData)
            {
                items.Add("raw:" + Convert.ToHexString(d));
                continue;
            }

            Assert.That(d.Length, Is.LessThanOrEqualTo(1400));
            foreach (var (op, payload) in FrameInspector.ExtractGameFrames(d))
            {
                switch (op)
                {
                    case Opcodes.State:
                        for (var o = 6; o + 13 <= payload.Length; o += 13)
                        {
                            items.Add("S:" + Convert.ToHexString(payload, 0, 4) + ":" + Convert.ToHexString(payload, o, 13));
                            records++;
                        }

                        break;
                    case Opcodes.Leave:
                        for (var o = 6; o + 4 <= payload.Length; o += 4)
                        {
                            items.Add("L:" + Convert.ToHexString(payload, 0, 4) + ":" + Convert.ToHexString(payload, o, 4));
                            leaves++;
                        }

                        break;
                    default:
                        if (op == Opcodes.Info)
                            infos++;
                        items.Add($"{op:X2}:" + Convert.ToHexString(payload));
                        break;
                }
            }
        }

        items.Sort(StringComparer.Ordinal);
        return items;
    }

    private static Outcome Play(int workers)
    {
        const int players = 48;
        const uint ticks = 300;
        var h = new KrampusHarness(seed: 77, terrain: CrowdMap(), workers: workers, cap: 1024, threaded: workers > 1);
        var clients = new TestClient?[players];
        var moveSeq = new uint[players];
        var outcome = new Outcome(new List<string>(), new List<Dictionary<string, List<string>>>(), 0, 0, 0);
        int records = 0, leaves = 0, infos = 0;
        List<(int Port, EndpointId To, byte[] Bytes)> last = new();
        for (uint t = 0; t < ticks; t++)
        {
            for (var i = 0; i < players; i++)
            {
                // Handshakes overlap, but the game HELLOs are one per tick, so the join order cannot depend on N.
                var joinTick = (uint)(2 * i + 2);
                var byeTick = i % 7 == 3 ? 180u + (uint)i : uint.MaxValue;
                if (t == joinTick - 2)
                {
                    clients[i] = new TestClient(h, i % 16, KrampusHarness.Ep(i + 1), (ulong)(9000 + i));
                    clients[i]!.UdpHello();
                }
                else if (t == joinTick - 1)
                {
                    var ch = last.Single(s => s.To.Equals(clients[i]!.Endpoint) && s.Bytes[0] == Opcodes.UdpChallenge);
                    clients[i]!.UdpConnect(BinaryPrimitives.ReadUInt64LittleEndian(ch.Bytes.AsSpan(9)));
                }
                else if (t == joinTick)
                {
                    var acc = last.Single(s => s.To.Equals(clients[i]!.Endpoint) && s.Bytes[0] == Opcodes.UdpAccept);
                    clients[i]!.SessionId = BinaryPrimitives.ReadUInt32LittleEndian(acc.Bytes.AsSpan(9));
                    clients[i]!.Send(TestClient.HelloFrame("k" + i));
                }
                else if (t == byeTick)
                {
                    clients[i]!.Bye();
                }
                else if (t > joinTick && t < byeTick)
                {
                    var (dx, dy) = Dir(i, t);
                    var frames = TestClient.MoveFrame(++moveSeq[i], dx, dy);
                    if ((t + (uint)i) % 25 == 0)
                        frames = frames.Concat(TestClient.LayerFrame(0, (byte)((t / 25 + (uint)i) % 2))).ToArray();
                    clients[i]!.Send(frames);
                }
            }

            last = h.Step();
            var traffic = new Dictionary<string, List<string>>();
            foreach (var g in last.GroupBy(s => s.To))
                traffic[$"{g.Key.Address:X8}:{g.Key.Port}"] = Canonical(g.Select(s => s.Bytes), ref records, ref leaves, ref infos);
            outcome.Traffic.Add(traffic);

            var p = h.World.Players;
            var snapshot = new List<string>();
            for (var s = 0; s < h.World.HighWater; s++)
            {
                if (p.State[s] == SlotState.Welcomed)
                    snapshot.Add($"{p.Id[s]}:{p.X[s]:R}:{p.Y[s]:R}:{p.Layer[s]}:{p.LastMoveSeq[s]}");
            }

            snapshot.Sort(StringComparer.Ordinal);
            outcome.Players.Add($"t{t} " + string.Join(' ', snapshot));
        }

        return outcome with { Records = records, Leaves = leaves, Infos = infos };
    }

    [Test]
    public void SameResultAtOneTwoAndEightWorkers()
    {
        var one = Play(1);
        TestContext.Out.WriteLine($"N=1: {one.Records} records, {one.Infos} INFO, {one.Leaves} LEAVE ids (resends included: the clients never ack)");
        Assert.That(one.Records, Is.GreaterThan(20_000), "the crowd sees each other");
        Assert.That(one.Leaves, Is.GreaterThan(0), "someone leaves view (BYE or walk-off)");
        foreach (var n in new[] { 2, 8 })
        {
            var other = Play(n);
            Assert.That(other.Records, Is.EqualTo(one.Records), $"N={n} records");
            for (var t = 0; t < one.Players.Count; t++)
            {
                Assert.That(other.Players[t], Is.EqualTo(one.Players[t]), $"N={n} players at tick {t}");
                Assert.That(other.Traffic[t].Keys.Order(), Is.EqualTo(one.Traffic[t].Keys.Order()), $"N={n} endpoints at tick {t}");
                foreach (var (ep, items) in one.Traffic[t])
                    Assert.That(other.Traffic[t][ep], Is.EqualTo(items), $"N={n} traffic to {ep} at tick {t}");
            }
        }
    }
}
