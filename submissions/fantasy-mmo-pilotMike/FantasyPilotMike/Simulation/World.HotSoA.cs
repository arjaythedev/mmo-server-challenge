namespace FantasyPilotMike.Simulation;

/// <summary>
/// Hot session columns (SoA). Embedded struct — no extra null check on the bag.
/// Index matches <c>_sessions[i]</c>. Grid order buffers share growth with slots.
/// </summary>
public struct HotSoA
{
    public float[] X;
    public float[] Y;
    public float[] Dx;
    public float[] Dy;
    public uint[] LastMoveSeq;
    public byte[] Layer;
    public byte[] Flags;
    public uint[] ParkedMoveSeq;
    public float[] ParkedDx;
    public float[] ParkedDy;
    public bool[] HasParkedMove;
    public uint[] PlayerId;
    public int[] CellOf;
    public int[] Items;
    public float[] GridX;
    public float[] GridY;
    public uint[] GridId;
    public ushort[] GridNarrow;

    public static HotSoA Create(int capacity) => new()
    {
        X = new float[capacity],
        Y = new float[capacity],
        Dx = new float[capacity],
        Dy = new float[capacity],
        LastMoveSeq = new uint[capacity],
        Layer = new byte[capacity],
        Flags = new byte[capacity],
        ParkedMoveSeq = new uint[capacity],
        ParkedDx = new float[capacity],
        ParkedDy = new float[capacity],
        HasParkedMove = new bool[capacity],
        PlayerId = new uint[capacity],
        CellOf = new int[capacity],
        Items = new int[capacity],
        GridX = new float[capacity],
        GridY = new float[capacity],
        GridId = new uint[capacity],
        GridNarrow = new ushort[capacity],
    };

    public void EnsureCapacity(int needed)
    {
        if (needed <= X.Length)
            return;

        var cap = X.Length;
        while (cap < needed)
            cap *= 2;

        Array.Resize(ref X, cap);
        Array.Resize(ref Y, cap);
        Array.Resize(ref Dx, cap);
        Array.Resize(ref Dy, cap);
        Array.Resize(ref LastMoveSeq, cap);
        Array.Resize(ref Layer, cap);
        Array.Resize(ref Flags, cap);
        Array.Resize(ref ParkedMoveSeq, cap);
        Array.Resize(ref ParkedDx, cap);
        Array.Resize(ref ParkedDy, cap);
        Array.Resize(ref HasParkedMove, cap);
        Array.Resize(ref PlayerId, cap);
        Array.Resize(ref CellOf, cap);
        Array.Resize(ref Items, cap);
        Array.Resize(ref GridX, cap);
        Array.Resize(ref GridY, cap);
        Array.Resize(ref GridId, cap);
        Array.Resize(ref GridNarrow, cap);
    }

    public void EnsureGridCapacity(int needed)
    {
        if (needed <= Items.Length)
            return;

        var cap = Math.Max(needed, Items.Length * 2);
        Array.Resize(ref Items, cap);
        Array.Resize(ref GridX, cap);
        Array.Resize(ref GridY, cap);
        Array.Resize(ref GridId, cap);
        Array.Resize(ref GridNarrow, cap);
    }

    public void Clear(int slot)
    {
        X[slot] = 0f;
        Y[slot] = 0f;
        Dx[slot] = 0f;
        Dy[slot] = 0f;
        LastMoveSeq[slot] = 0;
        Layer[slot] = 0;
        Flags[slot] = 0;
        ParkedMoveSeq[slot] = 0;
        ParkedDx[slot] = 0f;
        ParkedDy[slot] = 0f;
        HasParkedMove[slot] = false;
        PlayerId[slot] = 0;
        CellOf[slot] = 0;
    }

    public void Swap(int a, int b)
    {
        (X[a], X[b]) = (X[b], X[a]);
        (Y[a], Y[b]) = (Y[b], Y[a]);
        (Dx[a], Dx[b]) = (Dx[b], Dx[a]);
        (Dy[a], Dy[b]) = (Dy[b], Dy[a]);
        (LastMoveSeq[a], LastMoveSeq[b]) = (LastMoveSeq[b], LastMoveSeq[a]);
        (Layer[a], Layer[b]) = (Layer[b], Layer[a]);
        (Flags[a], Flags[b]) = (Flags[b], Flags[a]);
        (ParkedMoveSeq[a], ParkedMoveSeq[b]) = (ParkedMoveSeq[b], ParkedMoveSeq[a]);
        (ParkedDx[a], ParkedDx[b]) = (ParkedDx[b], ParkedDx[a]);
        (ParkedDy[a], ParkedDy[b]) = (ParkedDy[b], ParkedDy[a]);
        (HasParkedMove[a], HasParkedMove[b]) = (HasParkedMove[b], HasParkedMove[a]);
        (PlayerId[a], PlayerId[b]) = (PlayerId[b], PlayerId[a]);
        (CellOf[a], CellOf[b]) = (CellOf[b], CellOf[a]);
    }
}