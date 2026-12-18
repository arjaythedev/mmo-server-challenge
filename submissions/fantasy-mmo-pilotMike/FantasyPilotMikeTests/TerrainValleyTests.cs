using FantasyPilotMike.Terrain;

namespace FantasyPilotMikeTests;

/// <summary>Scoring terrain.txt, layered candidate, and generator match; valley fixture still validates.</summary>
public sealed class TerrainValleyTests
{
    [Test]
    public void LayeredMap_MatchesCommittedTerrainCandidateAndBiome_AndValidates()
    {
        var (map, biome) = TerrainMap.CreateLayeredValley();
        var terrainPath = Path.Combine(AppContext.BaseDirectory, "terrain.txt");
        var candidatePath = Path.Combine(AppContext.BaseDirectory, "terrain-candidate.txt");
        var biomePath = Path.Combine(AppContext.BaseDirectory, "terrain-biome.txt");
        var terrain = File.ReadAllText(terrainPath).Replace("\r\n", "\n", StringComparison.Ordinal);
        var candidate = File.ReadAllText(candidatePath).Replace("\r\n", "\n", StringComparison.Ordinal);
        var biomeText = File.ReadAllText(biomePath).Replace("\r\n", "\n", StringComparison.Ordinal);
        var expected = map.ToFileText();
        var parsed = TerrainMap.Parse(terrain);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(terrain, Is.EqualTo(expected));
            Assert.That(candidate, Is.EqualTo(expected));
            Assert.That(biomeText, Is.EqualTo(TerrainMap.BiomeToFileText(biome)));
            Assert.That(TerrainValidator.Validate(map), Is.Empty);
            Assert.That(map.FreeMask, Is.EqualTo((byte)7));
            Assert.That(map.HotspotMask, Is.EqualTo((byte)4));
            Assert.That(parsed.FreeMask, Is.EqualTo((byte)7));
            Assert.That(parsed.HotspotMask, Is.EqualTo((byte)4));
            Assert.That(parsed.LegalSpawnCellCount, Is.EqualTo(1_468));
        }
    }

    [Test]
    public void ValleyFixture_StillValidates()
    {
        var (map, _) = TerrainMap.CreateValley();
        using (Assert.EnterMultipleScope())
        {
            Assert.That(TerrainValidator.Validate(map), Is.Empty);
            Assert.That(map.FreeMask, Is.EqualTo((byte)1));
            Assert.That(map.HotspotMask, Is.EqualTo((byte)1));
        }
    }
}
