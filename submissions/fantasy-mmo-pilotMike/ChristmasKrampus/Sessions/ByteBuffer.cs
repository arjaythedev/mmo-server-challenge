namespace ChristmasKrampus.Sessions;

/// <summary>Append-only byte scratch that grows to high water and stays (no allocation once warm).</summary>
internal sealed class ByteBuffer
{
    public byte[] Data;
    public int Length;

    public ByteBuffer(int capacity) => Data = new byte[capacity];

    public Span<byte> Written => Data.AsSpan(0, Length);

    public void Clear() => Length = 0;

    /// <summary>Reserve <paramref name="count"/> bytes at the end and return them.</summary>
    public Span<byte> Extend(int count)
    {
        var need = Length + count;
        if (need > Data.Length)
        {
            var cap = Data.Length * 2;
            while (cap < need)
                cap *= 2;
            Array.Resize(ref Data, cap);
        }

        var span = Data.AsSpan(Length, count);
        Length = need;
        return span;
    }

    public void Append(ReadOnlySpan<byte> bytes) => bytes.CopyTo(Extend(bytes.Length));
}

/// <summary>Small growable value list (parked inputs). Grows to high water and stays.</summary>
internal sealed class ValueList<T> where T : struct
{
    public T[] Items;
    public int Count;

    public ValueList(int capacity) => Items = new T[capacity];

    public void Add(T value)
    {
        if (Count == Items.Length)
            Array.Resize(ref Items, Items.Length * 2);
        Items[Count++] = value;
    }

    public void Clear() => Count = 0;

    public ReadOnlySpan<T> Span => Items.AsSpan(0, Count);
}
