using FantasyPilotMike.Terrain;

namespace FantasyPilotMikeTests;

/// <summary>Validator accepts CreateDensity fixtures and rejects each broken rule.</summary>
public sealed class TerrainValidatorTests
{
    [Test]
    public void DensityMap_Validates()
    {
        var map = TerrainMap.CreateDensity();
        using (Assert.EnterMultipleScope())
        {
            Assert.That(TerrainValidator.Validate(map), Is.Empty);
            Assert.That(map.FreeMask, Is.EqualTo((byte)1));
            Assert.That(map.HotspotMask, Is.EqualTo((byte)1));
        }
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
