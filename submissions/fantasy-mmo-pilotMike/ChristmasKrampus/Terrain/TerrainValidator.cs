namespace ChristmasKrampus.Terrain;

/// <summary>
/// CORE.md terrain rules that can be checked before a bot run.
/// The 50% chase hold is not one of them.
/// </summary>
public static class TerrainValidator
{
    public const string TooBlocked = "blocked cells exceed 20%";
    public const string Disconnected = "allowed (cell, layer) pairs are not connected";
    public const string DeadZone = "aligned 10x10 window is blocked";
    public const string Layer0NotFree = "layer 0 is not free";
    public const string NoLayer0 = "no cell allows layer 0";
    public const string HotspotMask = "hotspot mask is not a subset of free";
    public const string NoHotspotCell = "no cell allows a hotspot layer";
    public const string FreeDisconnected = "free (cell, layer) pairs are not connected";

    public static List<string> Validate(TerrainMap map)
    {
        var errors = new List<string>(4);
        if (BlockedCount(map) > TerrainMap.CellCount / 5)
            errors.Add(TooBlocked);
        if (HasDeadZone(map))
            errors.Add(DeadZone);
        if ((map.FreeMask & 1) == 0)
            errors.Add(Layer0NotFree);
        if (!AnyCellAllows(map, 1))
            errors.Add(NoLayer0);
        if ((map.HotspotMask & ~map.FreeMask) != 0)
            errors.Add(HotspotMask);
        if (!AnyHotspotCell(map))
            errors.Add(NoHotspotCell);
        if (!IsConnected(map, freeOnly: false))
            errors.Add(Disconnected);
        if (!IsConnected(map, freeOnly: true))
            errors.Add(FreeDisconnected);
        return errors;
    }

    private static int BlockedCount(TerrainMap map)
    {
        var blocked = 0;
        for (var i = 0; i < TerrainMap.CellCount; i++)
        {
            if (map.CellAt(i) == 0)
                blocked++;
        }

        return blocked;
    }

    private static bool HasDeadZone(TerrainMap map)
    {
        const int window = 10;
        for (var wr = 0; wr < TerrainMap.GridSize; wr += window)
        {
            for (var wc = 0; wc < TerrainMap.GridSize; wc += window)
            {
                var open = false;
                for (var r = wr; r < wr + window && !open; r++)
                {
                    var row = r * TerrainMap.GridSize;
                    for (var c = wc; c < wc + window; c++)
                    {
                        if (map.CellAt(row + c) != 0)
                        {
                            open = true;
                            break;
                        }
                    }
                }

                if (!open)
                    return true;
            }
        }

        return false;
    }

    private static bool AnyCellAllows(TerrainMap map, byte layerBit)
    {
        for (var i = 0; i < TerrainMap.CellCount; i++)
        {
            if ((map.CellAt(i) & layerBit) != 0)
                return true;
        }

        return false;
    }

    private static bool AnyHotspotCell(TerrainMap map)
    {
        for (var i = 0; i < TerrainMap.CellCount; i++)
        {
            if ((map.CellAt(i) & map.HotspotMask) != 0)
                return true;
        }

        return false;
    }

    private static bool IsConnected(TerrainMap map, bool freeOnly)
    {
        var parent = new int[TerrainMap.CellCount * TerrainMap.LayerCount];
        Array.Fill(parent, -1);
        var nodes = 0;
        var free = map.FreeMask;

        for (var cell = 0; cell < TerrainMap.CellCount; cell++)
        {
            var mask = map.CellAt(cell);
            for (var layer = 0; layer < TerrainMap.LayerCount; layer++)
            {
                if (!Included(mask, free, layer, freeOnly))
                    continue;
                var index = cell * TerrainMap.LayerCount + layer;
                parent[index] = index;
                nodes++;
                for (var other = 0; other < layer; other++)
                {
                    if (!Included(mask, free, other, freeOnly))
                        continue;
                    Union(parent, index, cell * TerrainMap.LayerCount + other);
                }
            }
        }

        if (nodes == 0)
            return false;

        for (var r = 0; r < TerrainMap.GridSize; r++)
        {
            for (var c = 0; c < TerrainMap.GridSize; c++)
            {
                var cell = r * TerrainMap.GridSize + c;
                var mask = map.CellAt(cell);
                if (c + 1 < TerrainMap.GridSize)
                {
                    var right = cell + 1;
                    UnionSharedLayers(parent, free, freeOnly, cell, right, mask, map.CellAt(right));
                }

                if (r + 1 < TerrainMap.GridSize)
                {
                    var down = cell + TerrainMap.GridSize;
                    UnionSharedLayers(parent, free, freeOnly, cell, down, mask, map.CellAt(down));
                }
            }
        }

        var root = -1;
        for (var i = 0; i < parent.Length; i++)
        {
            if (parent[i] < 0)
                continue;
            var found = Find(parent, i);
            if (root < 0)
                root = found;
            else if (found != root)
                return false;
        }

        return true;
    }

    private static bool Included(byte mask, byte free, int layer, bool freeOnly)
    {
        if ((mask & (1 << layer)) == 0)
            return false;
        if (freeOnly && (free & (1 << layer)) == 0)
            return false;
        return true;
    }

    private static void UnionSharedLayers(
        int[] parent,
        byte free,
        bool freeOnly,
        int cellA,
        int cellB,
        byte maskA,
        byte maskB)
    {
        for (var layer = 0; layer < TerrainMap.LayerCount; layer++)
        {
            if (!Included(maskA, free, layer, freeOnly) || !Included(maskB, free, layer, freeOnly))
                continue;
            Union(
                parent,
                cellA * TerrainMap.LayerCount + layer,
                cellB * TerrainMap.LayerCount + layer);
        }
    }

    private static void Union(int[] parent, int a, int b)
    {
        var ra = Find(parent, a);
        var rb = Find(parent, b);
        if (ra != rb)
            parent[rb] = ra;
    }

    private static int Find(int[] parent, int x)
    {
        var root = x;
        while (parent[root] != root)
            root = parent[root];
        while (parent[x] != root)
        {
            var next = parent[x];
            parent[x] = root;
            x = next;
        }

        return root;
    }
}
