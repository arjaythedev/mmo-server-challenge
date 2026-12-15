using FantasyPilotMike.Terrain;

namespace FantasyPilotMikeTests;

/// <summary>Validator accepts the committed atrium map and rejects each broken rule.</summary>
public sealed class TerrainValidatorTests
{
    [Test]
    public void AtriumDraft_MatchesCommittedFile_AndValidates()
    {
        var map = TerrainMap.CreateAtriumDraft();
        var path = Path.Combine(AppContext.BaseDirectory, "terrain.txt");
        var text = File.ReadAllText(path).Replace("\r\n", "\n", StringComparison.Ordinal);
        Assert.That(text, Is.EqualTo(map.ToFileText()));

        var parsed = TerrainMap.Parse(text);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(TerrainValidator.Validate(parsed), Is.Empty);
            Assert.That(parsed.FreeMask, Is.EqualTo((byte)3));
            Assert.That(parsed.HotspotMask, Is.EqualTo((byte)1));
        }
    }

    [Test]
    public void AtriumDraft_Validates_WithoutReplacingDensity()
    {
        var map = TerrainMap.CreateAtriumDraft();
        var errors = TerrainValidator.Validate(map);
        var center = TerrainMap.AtriumCenterCell;
        var rim = center - TerrainMap.AtriumRadiusUnits / TerrainMap.CellUnits;
        using (Assert.EnterMultipleScope())
        {
            Assert.That(errors, Is.Empty);
            Assert.That(map.FreeMask, Is.EqualTo((byte)3));
            Assert.That(map.HotspotMask, Is.EqualTo((byte)1));
            Assert.That(map.CellAt(center * TerrainMap.GridSize + center), Is.EqualTo((byte)1));
            Assert.That(map.CellAt(0), Is.EqualTo((byte)2));
            Assert.That(map.CellAt(rim * TerrainMap.GridSize + center), Is.EqualTo((byte)3));
            Assert.That(map.CellAt((center - 8) * TerrainMap.GridSize + center), Is.EqualTo((byte)5));
        }

        var text = map.ToFileText();
        var parsed = TerrainMap.Parse(text);
        Assert.That(TerrainValidator.Validate(parsed), Is.Empty);

        var outPath = Environment.GetEnvironmentVariable("ATRIUM_OUT");
        if (!string.IsNullOrWhiteSpace(outPath))
            File.WriteAllText(outPath, text);

        Assert.That(TerrainMap.CreateDensity().ToFileText(), Does.Not.Contain("free 3"));
    }

    [Test]
    public void DisconnectedLockedLayer_Fails()
    {
        var cells = new byte[TerrainMap.CellCount];
        Array.Fill(cells, (byte)1);
        cells[0] = 2;
        var errors = TerrainValidator.Validate(TerrainMap.FromCells(cells, freeMask: 1, hotspotMask: 1));
        Assert.That(errors, Does.Contain(TerrainValidator.Disconnected));
    }

    [Test]
    public void OverTwentyPercentBlocked_Fails()
    {
        var cells = new byte[TerrainMap.CellCount];
        Array.Fill(cells, (byte)1);
        for (var r = 0; r < TerrainMap.GridSize; r++)
        {
            for (var c = 0; c < TerrainMap.GridSize; c++)
            {
                if ((c % 10) < 5 && (r % 10) < 5)
                    cells[r * TerrainMap.GridSize + c] = 0;
            }
        }

        var errors = TerrainValidator.Validate(TerrainMap.FromCells(cells, freeMask: 1, hotspotMask: 1));
        Assert.That(errors, Does.Contain(TerrainValidator.TooBlocked));
    }

    [Test]
    public void AllZeroWindow_Fails()
    {
        var cells = new byte[TerrainMap.CellCount];
        Array.Fill(cells, (byte)1);
        for (var r = 0; r < 10; r++)
        {
            for (var c = 0; c < 10; c++)
                cells[r * TerrainMap.GridSize + c] = 0;
        }

        var errors = TerrainValidator.Validate(TerrainMap.FromCells(cells, freeMask: 1, hotspotMask: 1));
        Assert.That(errors, Does.Contain(TerrainValidator.DeadZone));
    }

    [Test]
    public void HotspotBitOutsideFree_Fails()
    {
        var cells = new byte[TerrainMap.CellCount];
        Array.Fill(cells, (byte)1);
        cells[0] = 3;
        var errors = TerrainValidator.Validate(TerrainMap.FromCells(cells, freeMask: 1, hotspotMask: 2));
        Assert.That(errors, Does.Contain(TerrainValidator.HotspotMask));
    }
}
