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
