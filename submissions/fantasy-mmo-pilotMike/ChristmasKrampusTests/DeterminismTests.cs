using System.Buffers.Binary;
using System.Net;
using System.Reflection;
using ChristmasKrampus.Net;
using ChristmasKrampus.Simulation;
using OldTerrain = FantasyPilotMike.Terrain.TerrainMap;
using OldTransport = FantasyPilotMike.Transport;
using OldWorld = FantasyPilotMike.Simulation.World;

namespace ChristmasKrampusTests;

/// <summary>
/// K1.8: the old <c>World</c> and the new server, same seed and the same scripted inputs, agree exactly on every
/// player's position, last MOVE seq and layer on every tick for 300 ticks (scoring terrain, joins one per tick
/// over 16 ports, MOVE every tick with direction changes and stops, LAYER requests both legal and not).
/// The old world is driven through its public lane API; its SoA is read by reflection (tests only).
/// </summary>
public class DeterminismTests
{
    private const int Players = 30;
    private const uint Ticks = 300;

    private static string ScoringMapText() => File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "terrain.txt"));

    /// <summary>Every cell allows layers 0-2; layers 0-1 are free, so layer 2 is locked (REJECT 17) and 3 is off-map (16).</summary>
    private static string LayeredMapText()
    {
        var rows = string.Join("\n", Enumerable.Repeat(new string('7', 400), 400));
        return "free 3\nhotspot 2\n" + rows + "\n";
    }

    private static (float Dx, float Dy) Dir(int i, uint tick)
    {
        var phase = (uint)(tick / 7) * 2654435761u ^ (uint)i * 40503u;
        if (phase % 9 == 0)
            return (0, 0);
        var a = (phase % 3600) / 3600.0 * Math.PI * 2;
        return ((float)(Math.Cos(a) * (1 + phase % 5)), (float)(Math.Sin(a) * (1 + phase % 5)));
    }

    [TestCase(11UL, false)]
    [TestCase(457110084UL, false)]
    [TestCase(23UL, true)]
    public void PositionsMatchTheOldWorldFor300Ticks(ulong seed, bool layeredMap)
    {
        var mapText = layeredMap ? LayeredMapText() : ScoringMapText();
        // Old server.
        var moveLanes = OldTransport.PortChannels.CreateMoveLanes();
        var relLanes = OldTransport.PortChannels.CreateReliableLanes();
        var old = new OldWorld(seed, moveLanes, relLanes, OldTerrain.Parse(mapText));
        var soaField = typeof(OldWorld).GetField("Soa", BindingFlags.Instance | BindingFlags.NonPublic)!;
        var slotOfProp = typeof(OldWorld).GetProperty("SlotOf", BindingFlags.Instance | BindingFlags.NonPublic)!;

        // New server.
        var map = ChristmasKrampus.Terrain.TerrainMap.Parse(mapText);
        var h = new KrampusHarness(seed: seed, terrain: map);
        var clients = new TestClient?[Players];
        var oldRel = new uint[Players];     // next reliable seq on the old side
        var moveSeq = new uint[Players];
        var joinTick = new uint[Players];
        for (var i = 0; i < Players; i++)
            joinTick[i] = (uint)(3 * i + 2);

        List<(int Port, ChristmasKrampus.Transport.EndpointId To, byte[] Bytes)> lastSent = new();
        var compared = 0;
        var layered = 0;
        var moved = 0;
        var lastX = new Dictionary<uint, float>();
        for (uint t = 0; t < Ticks; t++)
        {
            for (var i = 0; i < Players; i++)
            {
                var port = i % 16;
                var sid = (uint)(100 + i);
                if (t == joinTick[i] - 2)
                {
                    clients[i] = new TestClient(h, port, KrampusHarness.Ep(i + 1), (ulong)(5000 + i));
                    clients[i]!.UdpHello();
                }
                else if (t == joinTick[i] - 1)
                {
                    var ch = lastSent.Single(s => s.To.Equals(clients[i]!.Endpoint) && s.Bytes[0] == Opcodes.UdpChallenge);
                    clients[i]!.UdpConnect(BinaryPrimitives.ReadUInt64LittleEndian(ch.Bytes.AsSpan(9)));
                    Assert.That(relLanes[port].Writer.TryWrite(new OldTransport.ReliableInput(
                        sid, OldTransport.ReliableKind.Connect, 0, 0, 0, new IPEndPoint(IPAddress.Loopback, 40_001 + i), null)), Is.True);
                }
                else if (t == joinTick[i])
                {
                    var acc = lastSent.Single(s => s.To.Equals(clients[i]!.Endpoint) && s.Bytes[0] == Opcodes.UdpAccept);
                    clients[i]!.SessionId = BinaryPrimitives.ReadUInt32LittleEndian(acc.Bytes.AsSpan(9));
                    var name = "p" + i;
                    clients[i]!.Send(TestClient.HelloFrame(name));
                    WriteRel(relLanes, port, sid, OldTransport.ReliableKind.GameHello, 1, name: name);
                    WriteRel(relLanes, port, sid, OldTransport.ReliableKind.ChunkCommit, 1);
                    oldRel[i] = 2;
                }
                else if (t > joinTick[i])
                {
                    var c = clients[i]!;
                    var (dx, dy) = Dir(i, t);
                    var seq = ++moveSeq[i];
                    var frames = TestClient.MoveFrame(seq, dx, dy);
                    // Every 10th tick a LAYER request: mostly a layer the cell allows (chosen from the new server's
                    // state, which must equal the old one), every third one raw (often illegal: REJECT 16/17).
                    byte? layer = null;
                    if ((t + (uint)i) % 10 == 0)
                    {
                        var slot = h.SlotOf(c);
                        var raw = (byte)((t / 10 + (uint)i) % 4);
                        layer = raw;
                        if ((t / 10) % 3 != 0)
                        {
                            for (byte k = 0; k < 4; k++)
                            {
                                var cand = (byte)((raw + k) % 4);
                                if (cand != h.World.Players.Layer[slot] && map.Allows(h.World.Players.X[slot], h.World.Players.Y[slot], cand))
                                {
                                    layer = cand;
                                    break;
                                }
                            }
                        }
                    }
                    if (layer is { } l)
                        frames = frames.Concat(TestClient.LayerFrame(0, l)).ToArray();
                    var rs = c.Send(frames);
                    Assert.That(rs, Is.EqualTo(oldRel[i]));
                    Assert.That(moveLanes[port].Writer.TryWrite(new OldTransport.MoveInput(sid, seq, dx, dy)), Is.True);
                    WriteRel(relLanes, port, sid, OldTransport.ReliableKind.RecvAdvance, rs);
                    if (layer is { } l2)
                        WriteRel(relLanes, port, sid, OldTransport.ReliableKind.Layer, rs, layer: l2);
                    WriteRel(relLanes, port, sid, OldTransport.ReliableKind.ChunkCommit, rs);
                    oldRel[i]++;
                }
            }

            old.Step(t);
            lastSent = h.Step();
            Assert.That(h.Tick, Is.EqualTo(t + 1));

            var soa = soaField.GetValue(old)!;
            var ox = (float[])soa.GetType().GetField("X")!.GetValue(soa)!;
            var oy = (float[])soa.GetType().GetField("Y")!.GetValue(soa)!;
            var oseq = (uint[])soa.GetType().GetField("LastMoveSeq")!.GetValue(soa)!;
            var olayer = (byte[])soa.GetType().GetField("Layer")!.GetValue(soa)!;
            var slotOf = (int[])slotOfProp.GetValue(old)!;
            var p = h.World.Players;
            var welcomed = 0;
            for (var s = 0; s < h.World.HighWater; s++)
            {
                if (p.State[s] != SlotState.Welcomed)
                    continue;
                welcomed++;
                var id = p.Id[s];
                Assert.That(id, Is.LessThan((uint)slotOf.Length), $"tick {t}: old world has no id {id}");
                var os = slotOf[id];
                Assert.That(os, Is.GreaterThanOrEqualTo(0), $"tick {t} id {id}");
                Assert.That((p.X[s], p.Y[s]), Is.EqualTo((ox[os], oy[os])), $"tick {t} id {id} position");
                Assert.That(p.LastMoveSeq[s], Is.EqualTo(oseq[os]), $"tick {t} id {id} move seq");
                Assert.That(p.Layer[s], Is.EqualTo(olayer[os]), $"tick {t} id {id} layer");
                compared++;
                if (p.Layer[s] != 0)
                    layered++;
                if (lastX.TryGetValue(id, out var lx) && lx != p.X[s])
                    moved++;
                lastX[id] = p.X[s];
            }

            Assert.That(welcomed, Is.EqualTo(old.WelcomedCount), $"tick {t} welcomed");
        }

        Assert.That(compared, Is.GreaterThan(Players * 150));
        Assert.That(moved, Is.GreaterThan(compared / 2), "scripted moves actually move players");
        if (layeredMap)
            Assert.That(layered, Is.GreaterThan(0), "some LAYER switches are accepted");
        TestContext.Out.WriteLine($"seed {seed}: {compared} player-ticks compared, {moved} moved, {layered} off layer 0");
    }

    private static void WriteRel(
        System.Threading.Channels.Channel<OldTransport.ReliableInput>[] lanes, int port, uint sid,
        OldTransport.ReliableKind kind, uint seq, string? name = null, byte layer = 0) =>
        Assert.That(lanes[port].Writer.TryWrite(new OldTransport.ReliableInput(sid, kind, seq, 0, layer, null, name)), Is.True);
}
