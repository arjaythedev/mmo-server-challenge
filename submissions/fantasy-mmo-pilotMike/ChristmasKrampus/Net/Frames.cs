using System.Buffers.Binary;
using ChristmasKrampus.Contracts;

namespace ChristmasKrampus.Net;

/// <summary>
/// Span writers for the server's core frames (PROTOCOL.md). Same bytes as the golden-tested <see cref="Wire"/>
/// <c>Append*</c> helpers, without <c>List&lt;byte&gt;</c>, so the tick path does not allocate.
/// Each returns the bytes written (<c>u16 len</c> + opcode + payload).
/// </summary>
public static class Frames
{
    public const int RejectBytes = 5;
    public const int ResultBytes = 17;
    public const int HotspotBytes = 19;
    public const int TickEndBytes = 21;
    public const int StateHeaderBytes = 9;
    public const int LeaveHeaderBytes = 9;
    public const int StoryBytes = 8;
    public const int PersonalBytes = 5;
    public const int BossBytes = 11;

    private static void Head(Span<byte> d, int payload, byte op)
    {
        BinaryPrimitives.WriteUInt16LittleEndian(d, (ushort)(1 + payload));
        d[2] = op;
    }

    public static int WriteReject(Span<byte> d, byte opcode, byte reason)
    {
        Head(d, 2, Opcodes.Reject);
        d[3] = opcode;
        d[4] = reason;
        return RejectBytes;
    }

    public static int WriteResult(Span<byte> d, uint seq, ushort outcome, ulong balance)
    {
        Head(d, 14, Opcodes.Result);
        BinaryPrimitives.WriteUInt32LittleEndian(d.Slice(3), seq);
        BinaryPrimitives.WriteUInt16LittleEndian(d.Slice(7), outcome);
        BinaryPrimitives.WriteUInt64LittleEndian(d.Slice(9), balance);
        return ResultBytes;
    }

    public static int WriteStory(Span<byte> d, byte period, byte phase, byte castId, byte pieces, byte defeated)
    {
        Head(d, 5, Opcodes.Story);
        d[3] = period;
        d[4] = phase;
        d[5] = castId;
        d[6] = pieces;
        d[7] = defeated;
        return StoryBytes;
    }

    public static int WritePersonal(Span<byte> d, byte outcome, byte hpBandAfter)
    {
        Head(d, 2, Opcodes.Personal);
        d[3] = outcome;
        d[4] = hpBandAfter;
        return PersonalBytes;
    }

    public static int WriteHotspot(Span<byte> d, uint tick, float x, float y, float radius)
    {
        Head(d, 16, Opcodes.Hotspot);
        BinaryPrimitives.WriteUInt32LittleEndian(d.Slice(3), tick);
        BinaryPrimitives.WriteSingleLittleEndian(d.Slice(7), x);
        BinaryPrimitives.WriteSingleLittleEndian(d.Slice(11), y);
        BinaryPrimitives.WriteSingleLittleEndian(d.Slice(15), radius);
        return HotspotBytes;
    }

    /// <summary>WELCOME. <paramref name="nameStr"/> is the protocol <c>str</c> (<c>u8 n</c> + bytes).</summary>
    public static int WriteWelcome(Span<byte> d, uint playerId, uint tick, float x, float y, ReadOnlySpan<byte> nameStr)
    {
        var payload = 16 + nameStr.Length;
        Head(d, payload, Opcodes.Welcome);
        BinaryPrimitives.WriteUInt32LittleEndian(d.Slice(3), playerId);
        BinaryPrimitives.WriteUInt32LittleEndian(d.Slice(7), tick);
        BinaryPrimitives.WriteSingleLittleEndian(d.Slice(11), x);
        BinaryPrimitives.WriteSingleLittleEndian(d.Slice(15), y);
        nameStr.CopyTo(d.Slice(19));
        return 3 + payload;
    }

    public static int InfoBytes(int nameStrLength) => 7 + nameStrLength;

    public static int WriteInfo(Span<byte> d, uint id, ReadOnlySpan<byte> nameStr)
    {
        var payload = 4 + nameStr.Length;
        Head(d, payload, Opcodes.Info);
        BinaryPrimitives.WriteUInt32LittleEndian(d.Slice(3), id);
        nameStr.CopyTo(d.Slice(7));
        return 3 + payload;
    }

    /// <summary>One LEAVE frame for up to <see cref="ProtocolConstants.LeaveMaxIds"/> ids.</summary>
    public static int WriteLeave(Span<byte> d, uint tick, ReadOnlySpan<uint> ids)
    {
        var payload = 6 + 4 * ids.Length;
        Head(d, payload, Opcodes.Leave);
        BinaryPrimitives.WriteUInt32LittleEndian(d.Slice(3), tick);
        BinaryPrimitives.WriteUInt16LittleEndian(d.Slice(7), (ushort)ids.Length);
        var o = 9;
        foreach (var id in ids)
        {
            BinaryPrimitives.WriteUInt32LittleEndian(d.Slice(o), id);
            o += 4;
        }

        return o;
    }

    /// <summary>STATE frame header for <paramref name="count"/> records that follow (13 bytes each).</summary>
    public static int WriteStateHeader(Span<byte> d, uint tick, int count)
    {
        Head(d, 6 + count * ProtocolConstants.StateRecordBytes, Opcodes.State);
        BinaryPrimitives.WriteUInt32LittleEndian(d.Slice(3), tick);
        BinaryPrimitives.WriteUInt16LittleEndian(d.Slice(7), (ushort)count);
        return StateHeaderBytes;
    }

    /// <summary>Write a sanitized name (Plan.md §8) as a <c>str</c> into <paramref name="d"/>; returns its length.</summary>
    /// <remarks>
    /// Same result as <see cref="PlayerNames.Sanitize(ReadOnlySpan{byte}, uint)"/>: only ASCII letters, digits,
    /// space, <c>_ - .</c> survive (any non-ASCII byte decodes to a non-allowed char), and an empty or longer than
    /// 16 result becomes <c>p{id}</c>.
    /// </remarks>
    public static int WriteSanitizedName(Span<byte> d, ReadOnlySpan<byte> raw, uint playerId)
    {
        var n = 0;
        foreach (var b in raw)
        {
            if (!IsAllowed(b))
                continue;
            if (++n > 16)
                break;
            d[n] = b;
        }

        if (n == 0 || n > 16)
        {
            d[1] = (byte)'p';
            n = 1;
            Span<byte> digits = stackalloc byte[10];
            var k = 0;
            var v = playerId;
            do
            {
                digits[k++] = (byte)('0' + v % 10);
                v /= 10;
            }
            while (v != 0);
            while (k > 0)
                d[1 + n++] = digits[--k];
        }

        d[0] = (byte)n;
        return 1 + n;
    }

    private static bool IsAllowed(byte c) =>
        c is (>= (byte)'A' and <= (byte)'Z') or (>= (byte)'a' and <= (byte)'z') or (>= (byte)'0' and <= (byte)'9')
            or (byte)' ' or (byte)'_' or (byte)'-' or (byte)'.';
}
