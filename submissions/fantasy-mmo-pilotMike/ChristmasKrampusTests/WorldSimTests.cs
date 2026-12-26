using ChristmasKrampus.Net;
using ChristmasKrampus.Simulation;
using ChristmasKrampus.Terrain;

namespace ChristmasKrampusTests;

/// <summary>World step (K1.5): welcome and spawn, movement, hotspot period, names.</summary>
public class WorldSimTests
{
    private static TerrainMap ScoringMap() =>
        TerrainMap.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "terrain.txt")));

    [Test]
    public void GameHelloWelcomesWithAMonotonicIdAndSpawnsOnALegalCell()
    {
        var map = ScoringMap();
        var h = new KrampusHarness(seed: 7, terrain: map);
        var a = h.Connect(1);
        var b = h.Connect(2);
        a.Send(TestClient.HelloFrame("Ada"));
        b.Send(TestClient.HelloFrame("b@d!"));
        h.Step();
        var p = h.World.Players;
        var sa = h.SlotOf(a);
        var sb = h.SlotOf(b);
        Assert.That(p.State[sa], Is.EqualTo(SlotState.Welcomed));
        Assert.That(p.Id[sa], Is.EqualTo(1u));
        Assert.That(p.Id[sb], Is.EqualTo(2u));
        Assert.That(map.AllowsSpawn(p.X[sa], p.Y[sa]), Is.True);
        Assert.That(map.AllowsSpawn(p.X[sb], p.Y[sb]), Is.True);
        Assert.That(System.Text.Encoding.ASCII.GetString(p.NameStr(sa)[1..]), Is.EqualTo("Ada"));
        Assert.That(System.Text.Encoding.ASCII.GetString(p.NameStr(sb)[1..]), Is.EqualTo("bd"));
    }

    [TestCase("", 7u, "p7")]
    [TestCase("abcdefghijklmnopq", 12u, "p12")]
    [TestCase("abcdefghijklmnop", 12u, "abcdefghijklmnop")]
    [TestCase("é x_y-z.", 1u, " x_y-z.")]
    public void SanitizedNamesMatchPlayerNames(string raw, uint id, string expected)
    {
        var bytes = System.Text.Encoding.UTF8.GetBytes(raw);
        var d = new byte[17];
        var n = Frames.WriteSanitizedName(d, bytes, id);
        var got = System.Text.Encoding.ASCII.GetString(d, 1, n - 1);
        Assert.That(got, Is.EqualTo(expected));
        Assert.That(got, Is.EqualTo(PlayerNames.Sanitize(bytes, id)));
    }

    [Test]
    public void MoveStepsFiveUnitsPerTickAlongTheNormalizedDirection()
    {
        var h = new KrampusHarness(seed: 3);
        var c = h.Connect(1);
        c.Send(TestClient.HelloFrame("m").Concat(TestClient.MoveFrame(1, 3, 4)).ToArray());
        h.Step();
        var slot = h.SlotOf(c);
        var p = h.World.Players;
        var (x0, y0) = (p.X[slot], p.Y[slot]);
        h.Step();
        h.Step();
        // Welcome tick already stepped once; two more steps here.
        Assert.That(p.LastMoveSeq[slot], Is.EqualTo(1u));
        Assert.That(p.X[slot] - x0, Is.EqualTo(2 * 5 * 0.6f).Within(1e-3));
        Assert.That(p.Y[slot] - y0, Is.EqualTo(2 * 5 * 0.8f).Within(1e-3));
    }

    [Test]
    public void HotspotAdvancesOnThePeriodBoundary()
    {
        var h = new KrampusHarness(seed: 11);
        var first = (h.World.Hotspot.X, h.World.Hotspot.Y);
        h.Team.RunPhase2(1199);
        Assert.That(h.World.HotspotChanged, Is.False);
        h.Team.RunPhase2(1200);
        Assert.That(h.World.HotspotChanged, Is.True);
        Assert.That((h.World.Hotspot.X, h.World.Hotspot.Y), Is.Not.EqualTo(first));
        var reference = new HotspotPath(11);
        reference.Seek(1);
        Assert.That(h.World.Hotspot.X, Is.EqualTo(reference.X));
        h.Team.RunPhase2(1201);
        Assert.That(h.World.HotspotChanged, Is.False);
    }

    [Test]
    public void TeleportMovesWelcomedPlayerToTownAndStops()
    {
        var h = new KrampusHarness(seed: 1);
        var c = h.Connect(1);
        c.Send(TestClient.HelloFrame("t"));
        h.Step();
        var slot = h.SlotOf(c);
        var p = h.World.Players;
        p.X[slot] = 1200f;
        p.Y[slot] = 1800f;
        p.Dx[slot] = 1f;
        p.Dy[slot] = 0f;

        c.Send(TestClient.TeleportFrame());
        h.Step();

        Assert.That(p.X[slot], Is.EqualTo(World.TownX));
        Assert.That(p.Y[slot], Is.EqualTo(World.TownY));
        Assert.That(p.Dx[slot], Is.EqualTo(0f));
        Assert.That(p.Dy[slot], Is.EqualTo(0f));

        h.Step();
        Assert.That(p.X[slot], Is.EqualTo(World.TownX));
        Assert.That(p.Y[slot], Is.EqualTo(World.TownY));
    }
}
