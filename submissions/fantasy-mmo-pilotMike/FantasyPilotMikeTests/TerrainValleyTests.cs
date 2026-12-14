using FantasyPilotMike.Terrain;

namespace FantasyPilotMikeTests;

/// <summary>Valley candidate matches CreateValley and passes CORE terrain rules.</summary>
public sealed class TerrainValleyTests
{
    [Test]
    public void ValleyMap_MatchesCommittedCandidate_AndValidates()
    {
        var (map, biome) = TerrainMap.CreateValley();
        var candidatePath = Path.Combine(AppContext.BaseDirectory, "terrain-candidate.txt");
        var biomePath = Path.Combine(AppContext.BaseDirectory, "terrain-biome.txt");
        var candidate = File.ReadAllText(candidatePath).Replace("\r\n", "\n", StringComparison.Ordinal);
        var biomeText = File.ReadAllText(biomePath).Replace("\r\n", "\n", StringComparison.Ordinal);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(candidate, Is.EqualTo(map.ToFileText()));
            Assert.That(biomeText, Is.EqualTo(TerrainMap.BiomeToFileText(biome)));
            Assert.That(TerrainValidator.Validate(map), Is.Empty);
            Assert.That(map.FreeMask, Is.EqualTo((byte)1));
            Assert.That(map.HotspotMask, Is.EqualTo((byte)1));
        }
    }
}
