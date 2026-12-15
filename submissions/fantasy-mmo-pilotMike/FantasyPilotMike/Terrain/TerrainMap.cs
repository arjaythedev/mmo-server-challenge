using System.Globalization;
using System.Text;

namespace FantasyPilotMike.Terrain;

/// <summary>
/// 25-unit terrain grid. Visibility stays on the 50-unit grid.
/// A missing file is the open map: every cell allows layer 0, and every layer is free.
/// </summary>
public sealed class TerrainMap
{
    public const int CellUnits = 25;
    public const int GridSize = 400;
    public const int CellCount = GridSize * GridSize;
    public const int LayerCount = 4;
    public const int HotspotTries = 1_000;
    public const byte OpenFreeMask = 0x0F;
    public const int DensityCell0 = 160;
    public const int DensityCell1 = 240;

    private readonly byte[] _cells;

    private TerrainMap(byte[] cells, byte freeMask, byte hotspotMask)
    {
        _cells = cells;
        FreeMask = freeMask;
        HotspotMask = hotspotMask;
    }

    public byte FreeMask { get; }
    public byte HotspotMask { get; }

    public byte CellAt(int index) => _cells[index];

    public bool Allows(float x, float y, byte layer)
    {
        if (layer >= LayerCount)
            return false;
        var index = RowF32(y) * GridSize + ColumnF32(x);
        return (_cells[index] & (1 << layer)) != 0;
    }

    public bool AllowsHotspot(double x, double y)
    {
        var index = RowF64(y) * GridSize + ColumnF64(x);
        return (_cells[index] & HotspotMask) != 0;
    }

    public bool AllowsHotspotCell(int column, int row) =>
        (_cells[row * GridSize + column] & HotspotMask) != 0;

    public static int ColumnF32(float x) => ClampCell((int)MathF.Floor(x / CellUnits));

    public static int RowF32(float y) => ClampCell((int)MathF.Floor(y / CellUnits));

    public static int ColumnF64(double x) => ClampCell((int)Math.Floor(x / CellUnits));

    public static int RowF64(double y) => ClampCell((int)Math.Floor(y / CellUnits));

    /// <summary>
    /// Layer 0 on cells <c>[160, 240)</c>, row 239 also allows locked layer 1, every other cell is layer 1 only.
    /// </summary>
    public static TerrainMap CreateDensity()
    {
        var cells = new byte[CellCount];
        Array.Fill(cells, (byte)2);
        for (var r = DensityCell0; r < DensityCell1; r++)
        {
            var row = r * GridSize;
            for (var c = DensityCell0; c < DensityCell1; c++)
                cells[row + c] = 1;
        }

        var edge = (DensityCell1 - 1) * GridSize;
        for (var c = DensityCell0; c < DensityCell1; c++)
            cells[edge + c] = 3;

        return new TerrainMap(cells, freeMask: 1, hotspotMask: 1);
    }

    /// <summary>Cell coordinate of the middle atrium. The other eight sit one spacing away.</summary>
    public const int AtriumCenterCell = 200;

    /// <summary>120 cells × 25 units. Matches the hotspot's 3,000-unit jump.</summary>
    public const int AtriumSpacingCells = 120;

    /// <summary>Layer-0 disc radius. Larger than the 300-unit settle disc so a centered hotspot fits.</summary>
    public const int AtriumRadiusUnits = 400;

    /// <summary>
    /// Committed scoring map (<c>terrain.txt</c>). <see cref="CreateDensity"/> stays the old square fixture.
    /// Nine layer-0 discs, 3×3, spaced <see cref="AtriumSpacingCells"/> cells apart.
    /// Every other cell is free layer 1, so hotspot redraw stays on the discs and a
    /// uniform layer-0 spawn lands on a disc. The disc rim also allows layer 1 (a dock).
    /// A 3×3 patch in the center disc allows locked layer 2 for REJECT 17.
    /// </summary>
    public static TerrainMap CreateAtriumDraft()
    {
        const byte ocean = 2;
        const byte floor = 1;
        const byte dock = 3;
        const byte locked = 5;
        var radius2 = (long)AtriumRadiusUnits * AtriumRadiusUnits;
        var cells = new byte[CellCount];
        Array.Fill(cells, ocean);

        var origin = AtriumCenterCell - AtriumSpacingCells;
        for (var gy = 0; gy < 3; gy++)
        {
            var cr = origin + gy * AtriumSpacingCells;
            var centerY = cr * CellUnits + CellUnits / 2.0;
            for (var gx = 0; gx < 3; gx++)
            {
                var cc = origin + gx * AtriumSpacingCells;
                var centerX = cc * CellUnits + CellUnits / 2.0;
                var r0 = Math.Max(0, cr - AtriumRadiusUnits / CellUnits - 1);
                var r1 = Math.Min(GridSize - 1, cr + AtriumRadiusUnits / CellUnits + 1);
                var c0 = Math.Max(0, cc - AtriumRadiusUnits / CellUnits - 1);
                var c1 = Math.Min(GridSize - 1, cc + AtriumRadiusUnits / CellUnits + 1);
                for (var r = r0; r <= r1; r++)
                {
                    var row = r * GridSize;
                    var dy = r * CellUnits + CellUnits / 2.0 - centerY;
                    for (var c = c0; c <= c1; c++)
                    {
                        var dx = c * CellUnits + CellUnits / 2.0 - centerX;
                        if (dx * dx + dy * dy <= radius2)
                            cells[row + c] = floor;
                    }
                }
            }
        }

        var painted = (byte[])cells.Clone();
        for (var r = 0; r < GridSize; r++)
        {
            var row = r * GridSize;
            for (var c = 0; c < GridSize; c++)
            {
                if (painted[row + c] != floor)
                    continue;
                if (TouchesOcean(painted, c, r, ocean))
                    cells[row + c] = dock;
            }
        }

        for (var r = AtriumCenterCell - 9; r <= AtriumCenterCell - 7; r++)
        {
            var row = r * GridSize;
            for (var c = AtriumCenterCell - 1; c <= AtriumCenterCell + 1; c++)
                cells[row + c] = locked;
        }

        return new TerrainMap(cells, freeMask: 3, hotspotMask: 1);
    }

    private static bool TouchesOcean(byte[] cells, int c, int r, byte ocean)
    {
        if (c > 0 && cells[r * GridSize + c - 1] == ocean)
            return true;
        if (c + 1 < GridSize && cells[r * GridSize + c + 1] == ocean)
            return true;
        if (r > 0 && cells[(r - 1) * GridSize + c] == ocean)
            return true;
        if (r + 1 < GridSize && cells[(r + 1) * GridSize + c] == ocean)
            return true;
        return false;
    }

    public static TerrainMap FromCells(byte[] cells, byte freeMask, byte hotspotMask)
    {
        if (cells.Length != CellCount)
            throw new ArgumentException($"Expected {CellCount} cells.", nameof(cells));
        return new TerrainMap((byte[])cells.Clone(), freeMask, hotspotMask);
    }

    public static TerrainMap Parse(string text)
    {
        var lines = text.Split('\n');
        if (lines.Length > 0 && lines[^1].Length == 0)
            lines = lines[..^1];

        var i = 0;
        byte? free = null;
        byte? hotspot = null;
        while (i < lines.Length)
        {
            var line = lines[i].TrimEnd('\r');
            if (line.StartsWith("free ", StringComparison.Ordinal))
            {
                if (free is not null)
                    throw new FormatException("Duplicate free header.");
                free = ParseMask(line[5..]);
                i++;
                continue;
            }

            if (line.StartsWith("hotspot ", StringComparison.Ordinal))
            {
                if (hotspot is not null)
                    throw new FormatException("Duplicate hotspot header.");
                hotspot = ParseMask(line[8..]);
                i++;
                continue;
            }

            break;
        }

        if (lines.Length - i != GridSize)
            throw new FormatException($"Expected {GridSize} terrain rows, got {lines.Length - i}.");

        var cells = new byte[CellCount];
        for (var r = 0; r < GridSize; r++)
        {
            var line = lines[i + r].TrimEnd('\r');
            if (line.Length != GridSize)
                throw new FormatException($"Terrain row {r} has length {line.Length}.");
            var row = r * GridSize;
            for (var c = 0; c < GridSize; c++)
                cells[row + c] = ParseNibble(line[c]);
        }

        var freeMask = free ?? OpenFreeMask;
        return new TerrainMap(cells, freeMask, hotspot ?? freeMask);
    }

    public string ToFileText()
    {
        var sb = new StringBuilder(CellCount + GridSize + 32);
        sb.Append("free ").Append(FreeMask.ToString("X", CultureInfo.InvariantCulture)).Append('\n');
        sb.Append("hotspot ").Append(HotspotMask.ToString("X", CultureInfo.InvariantCulture)).Append('\n');
        for (var r = 0; r < GridSize; r++)
        {
            var row = r * GridSize;
            for (var c = 0; c < GridSize; c++)
                sb.Append(HexDigit(_cells[row + c]));
            sb.Append('\n');
        }

        return sb.ToString();
    }

    private static int ClampCell(int n)
    {
        if (n < 0)
            return 0;
        if (n >= GridSize)
            return GridSize - 1;
        return n;
    }

    private static byte ParseMask(string text)
    {
        var token = text.Trim();
        if (token.Length == 0 || token.Length > 2)
            throw new FormatException($"Bad terrain mask '{text}'.");
        var value = 0;
        foreach (var ch in token)
            value = (value << 4) | ParseNibble(ch);
        if (value > OpenFreeMask)
            throw new FormatException($"Terrain mask '{text}' uses a layer above 3.");
        return (byte)value;
    }

    private static byte ParseNibble(char ch)
    {
        if (ch is >= '0' and <= '9')
            return (byte)(ch - '0');
        if (ch is >= 'a' and <= 'f')
            return (byte)(ch - 'a' + 10);
        if (ch is >= 'A' and <= 'F')
            return (byte)(ch - 'A' + 10);
        throw new FormatException($"Bad terrain hex digit '{ch}'.");
    }

    private static char HexDigit(byte value)
    {
        if (value > OpenFreeMask)
            throw new InvalidOperationException($"Cell mask {value} does not fit one hex digit.");
        return value < 10 ? (char)('0' + value) : (char)('A' + value - 10);
    }
}
