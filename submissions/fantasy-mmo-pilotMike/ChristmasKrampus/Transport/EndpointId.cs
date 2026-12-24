using System.Buffers.Binary;
using System.Net;
using System.Net.Sockets;

namespace ChristmasKrampus.Transport;

/// <summary>
/// IPv4 endpoint identity stored inline. Lookups do not allocate a string key.
/// The socket is bound to <see cref="AddressFamily.InterNetwork"/>, so the
/// sockaddr port and address sit at the same offsets on Linux and macOS.
/// </summary>
internal readonly struct EndpointId : IEquatable<EndpointId>
{
    private readonly uint _addr;
    private readonly int _port;

    public EndpointId(uint addr, int port)
    {
        _addr = addr;
        _port = port;
    }

    public int Port => _port;

    /// <summary>IPv4 address as a host-order number (first octet in the high byte).</summary>
    public uint Address => _addr;

    /// <summary>Write the 16-byte Linux <c>sockaddr_in</c> for this endpoint.</summary>
    public void WriteSockaddr(Span<byte> dest)
    {
        dest[0] = 2; // AF_INET
        dest[1] = 0;
        dest[2] = (byte)(_port >> 8);
        dest[3] = (byte)_port;
        BinaryPrimitives.WriteUInt32BigEndian(dest.Slice(4), _addr);
        dest.Slice(8, 8).Clear();
    }

    public override string ToString() =>
        $"{_addr >> 24}.{(_addr >> 16) & 255}.{(_addr >> 8) & 255}.{_addr & 255}:{_port}";

    public static EndpointId From(IPEndPoint endpoint)
    {
        Span<byte> raw = stackalloc byte[16];
        if (endpoint.Address.AddressFamily != AddressFamily.InterNetwork
            || !endpoint.Address.TryWriteBytes(raw, out var written)
            || written != 4)
            throw new ArgumentException("Expected an IPv4 endpoint.", nameof(endpoint));

        return new EndpointId(BinaryPrimitives.ReadUInt32BigEndian(raw), endpoint.Port);
    }

    public static bool TryFromSockaddr(ReadOnlySpan<byte> addr, out EndpointId id)
    {
        id = default;
        if (addr.Length < 8)
            return false;

        var port = (addr[2] << 8) | addr[3];
        var ip = BinaryPrimitives.ReadUInt32BigEndian(addr.Slice(4, 4));
        id = new EndpointId(ip, port);
        return true;
    }

    public static IPEndPoint ToEndPoint(ReadOnlySpan<byte> addr)
    {
        var port = (addr[2] << 8) | addr[3];
        var bytes = new byte[4];
        addr.Slice(4, 4).CopyTo(bytes);
        return new IPEndPoint(new IPAddress(bytes), port);
    }

    public bool Equals(EndpointId other) => _addr == other._addr && _port == other._port;

    public override bool Equals(object? obj) => obj is EndpointId other && Equals(other);

    public override int GetHashCode() => HashCode.Combine(_addr, _port);
}
