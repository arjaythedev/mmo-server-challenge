using FantasyPilotMike.Terrain;

namespace FantasyPilotMikeTests;

/// <summary>Scoring terrain.txt, open-pads candidate, and generator match; valley fixture still validates.</summary>
public sealed class TerrainValleyTests
{
    [Test]
    public void OpenPadsMap_MatchesCommittedTerrainCandidateAndBiome_AndValidates()
    {
        var (map, biome) = TerrainMap.CreateOpenPads();
        var terrainPath = Path.Combine(AppContext.BaseDirectory, "terrain.txt");
        var candidatePath = Path.Combine(AppContext.BaseDirectory, "terrain-candidate.txt");
        var biomePath = Path.Combine(AppContext.BaseDirectory, "terrain-biome.txt");
        var terrain = File.ReadAllText(terrainPath).Replace("\r\n", "\n", StringComparison.Ordinal);
        var candidate = File.ReadAllText(candidatePath).Replace("\r\n", "\n", StringComparison.Ordinal);
        var biomeText = File.ReadAllText(biomePath).Replace("\r\n", "\n", StringComparison.Ordinal);
        var expected = map.ToFileText();
        var parsed = TerrainMap.Parse(terrain);
        var layer0Cells = 0;
        var hotspotCells = 0;
        var lockedPatchCells = 0;
        for (var i = 0; i < TerrainMap.CellCount; i++)
        {
            var mask = map.CellAt(i);
            if ((mask & 1) != 0)
                layer0Cells++;
            if ((mask & map.HotspotMask) != 0)
                hotspotCells++;
            if (mask == 9)
                lockedPatchCells++;
        }

        using (Assert.EnterMultipleScope())
        {
            Assert.That(terrain, Is.EqualTo(expected));
            Assert.That(candidate, Is.EqualTo(expected));
            Assert.That(biomeText, Is.EqualTo(TerrainMap.BiomeToFileText(biome)));
            Assert.That(TerrainValidator.Validate(map), Is.Empty);
            Assert.That(map.FreeMask, Is.EqualTo((byte)3));
            Assert.That(map.HotspotMask, Is.EqualTo((byte)2));
            Assert.That(parsed.FreeMask, Is.EqualTo((byte)3));
            Assert.That(parsed.HotspotMask, Is.EqualTo((byte)2));
            Assert.That(layer0Cells, Is.EqualTo(160_000));
            Assert.That(hotspotCells, Is.EqualTo(441));
            Assert.That(lockedPatchCells, Is.EqualTo(9));
            Assert.That(map.HasLegalSpawn, Is.True);
            Assert.That(map.LegalSpawnCellCount, Is.EqualTo(140_875));
            Assert.That(parsed.LegalSpawnCellCount, Is.EqualTo(map.LegalSpawnCellCount));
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
