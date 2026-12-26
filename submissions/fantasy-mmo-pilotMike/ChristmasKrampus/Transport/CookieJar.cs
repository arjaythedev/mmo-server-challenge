using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;

namespace ChristmasKrampus.Transport;

/// <summary>
/// Stateless UDP cookie bound to client IP/port. Epoch is seconds/10 from process start;
/// CONNECT accepts the current or previous epoch.
/// </summary>
public sealed class CookieJar
{
    private readonly byte[] _secret;
    private readonly long _startedUnixSeconds;

    public CookieJar()
        : this(RandomNumberGenerator.GetBytes(32), DateTimeOffset.UtcNow.ToUnixTimeSeconds())
    {
    }

    public CookieJar(byte[] secret, long startedUnixSeconds)
    {
        _secret = secret;
        _startedUnixSeconds = startedUnixSeconds;
    }

    public ulong Epoch(long unixSecondsNow) =>
        (ulong)Math.Max(0, (unixSecondsNow - _startedUnixSeconds) / 10);

    public ulong Cookie(IPEndPoint endpoint, ulong nonce, ulong epoch)
    {
        Span<byte> buf = stackalloc byte[64];
        var n = 0;
        _secret.AsSpan(0, Math.Min(32, _secret.Length)).CopyTo(buf);
        n += 32;
        n += WriteAddress(buf.Slice(n), endpoint);
        BitConverter.TryWriteBytes(buf.Slice(n), nonce);
        n += 8;
        BitConverter.TryWriteBytes(buf.Slice(n), epoch);
        n += 8;
        Span<byte> hash = stackalloc byte[32];
        SHA256.HashData(buf[..n], hash);
        return BitConverter.ToUInt64(hash);
    }

    public bool Validate(IPEndPoint endpoint, ulong nonce, ulong cookie, long unixSecondsNow)
    {
        var e = Epoch(unixSecondsNow);
        if (cookie == Cookie(endpoint, nonce, e))
            return true;
        if (e > 0 && cookie == Cookie(endpoint, nonce, e - 1))
            return true;
        return false;
    }

    public uint AllocateSessionId(IPEndPoint endpoint, ulong nonce) =>
        (uint)Cookie(endpoint, nonce, ulong.MaxValue) | 1u;

    /// <summary>Allocation-free IPv4 form of <see cref="Cookie(IPEndPoint, ulong, ulong)"/> (same bytes hashed).</summary>
    internal ulong Cookie(in EndpointId endpoint, ulong nonce, ulong epoch)
    {
        Span<byte> buf = stackalloc byte[64];
        _secret.AsSpan(0, Math.Min(32, _secret.Length)).CopyTo(buf);
        var n = 32;
        System.Buffers.Binary.BinaryPrimitives.WriteUInt32BigEndian(buf.Slice(n), endpoint.Address);
        n += 4;
        BitConverter.TryWriteBytes(buf.Slice(n), (ushort)endpoint.Port);
        n += 2;
        buf[n++] = 4;
        BitConverter.TryWriteBytes(buf.Slice(n), nonce);
        n += 8;
        BitConverter.TryWriteBytes(buf.Slice(n), epoch);
        n += 8;
        Span<byte> hash = stackalloc byte[32];
        SHA256.HashData(buf[..n], hash);
        return BitConverter.ToUInt64(hash);
    }

    internal bool Validate(in EndpointId endpoint, ulong nonce, ulong cookie, long unixSecondsNow)
    {
        var e = Epoch(unixSecondsNow);
        if (cookie == Cookie(endpoint, nonce, e))
            return true;
        return e > 0 && cookie == Cookie(endpoint, nonce, e - 1);
    }

    internal uint AllocateSessionId(in EndpointId endpoint, ulong nonce) =>
        (uint)Cookie(endpoint, nonce, ulong.MaxValue) | 1u;

    private static int WriteAddress(Span<byte> dest, IPEndPoint endpoint)
    {
        var bytes = endpoint.Address.GetAddressBytes();
        bytes.CopyTo(dest);
        BitConverter.TryWriteBytes(dest.Slice(bytes.Length), (ushort)endpoint.Port);
        // Distinguish family so v4-mapped addresses don't collide with v4.
        dest[bytes.Length + 2] = endpoint.Address.AddressFamily == AddressFamily.InterNetworkV6 ? (byte)6 : (byte)4;
        return bytes.Length + 3;
    }
}
