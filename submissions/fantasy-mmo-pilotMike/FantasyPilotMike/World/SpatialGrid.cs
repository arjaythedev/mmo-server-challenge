namespace FantasyPilotMike.World;

/// <summary>
/// Uniform 50-unit grid. A 155-unit query is a 9×9 cell window: the ring is 4,
/// because a point on the far edge of its cell can see 155 units into the fourth cell over.
/// </summary>
public static class SpatialGrid
{
    public const float CellSize = 50f;
    public const int GridSize = 200;
    public const int CellCount = GridSize * GridSize;
    public const int CellRing = 4;
    /// <summary>A 50-unit query is a 3×3 window. One cell over covers a point on the far edge of its own cell.</summary>
    public const int NearCellRing = 1;

    public readonly record struct CellWindow(int C0, int C1, int R0, int R1);

    public static int CellOf(float coordinate) =>
        Math.Clamp((int)(coordinate / CellSize), 0, GridSize - 1);

    public static CellWindow Window(float x, float y)
    {
        int cx = CellOf(x);
        int cy = CellOf(y);
        return new CellWindow(
            Math.Max(cx - CellRing, 0),
            Math.Min(cx + CellRing, GridSize - 1),
            Math.Max(cy - CellRing, 0),
            Math.Min(cy + CellRing, GridSize - 1));
    }

    public static CellWindow NearWindow(float x, float y)
    {
        int cx = CellOf(x);
        int cy = CellOf(y);
        return new CellWindow(
            Math.Max(cx - NearCellRing, 0),
            Math.Min(cx + NearCellRing, GridSize - 1),
            Math.Max(cy - NearCellRing, 0),
            Math.Min(cy + NearCellRing, GridSize - 1));
    }

    public static bool Covers(float originX, float originY, float targetX, float targetY)
    {
        var window = Window(originX, originY);
        int column = CellOf(targetX);
        int row = CellOf(targetY);
        return column >= window.C0 && column <= window.C1
            && row >= window.R0 && row <= window.R1;
    }
}
