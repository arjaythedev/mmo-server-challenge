using FantasyPilotMike.Terrain;

namespace FantasyPilotMikeTests;

/// <summary>Scoring terrain.txt and the candidate match CreateValley and pass CORE rules.</summary>
public sealed class TerrainValleyTests
{
    [Test]
    public void ValleyMap_MatchesCommittedTerrainAndCandidate_AndValidates()
    {
        var (map, biome) = TerrainMap.CreateValley();
        var terrainPath = Path.Combine(AppContext.BaseDirectory, "terrain.txt");
        var candidatePath = Path.Combine(AppContext.BaseDirectory, "terrain-candidate.txt");
        var biomePath = Path.Combine(AppContext.BaseDirectory, "terrain-biome.txt");
        var terrain = File.ReadAllText(terrainPath).Replace("\r\n", "\n", StringComparison.Ordinal);
        var candidate = File.ReadAllText(candidatePath).Replace("\r\n", "\n", StringComparison.Ordinal);
        var biomeText = File.ReadAllText(biomePath).Replace("\r\n", "\n", StringComparison.Ordinal);
        var expected = map.ToFileText();

        using (Assert.EnterMultipleScope())
        {
            Assert.That(terrain, Is.EqualTo(expected));
            Assert.That(candidate, Is.EqualTo(expected));
            Assert.That(biomeText, Is.EqualTo(TerrainMap.BiomeToFileText(biome)));
            Assert.That(TerrainValidator.Validate(map), Is.Empty);
            Assert.That(map.FreeMask, Is.EqualTo((byte)1));
            Assert.That(map.HotspotMask, Is.EqualTo((byte)1));
        }
    }
}
