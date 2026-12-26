using System.Buffers;
using System.Buffers.Binary;
using System.Net;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Text;
using FantasyPilotMike.Contracts;

namespace FantasyPilotMike.Net;

/// <summary>Little-endian frame and datagram helpers for the core wire format.</summary>
public static class Wire
{
    public static void WriteU16(Span<byte> dest, ushort value) => BinaryPrimitives.WriteUInt16LittleEndian(dest, value);
    public static void WriteU32(Span<byte> dest, uint value) => BinaryPrimitives.WriteUInt32LittleEndian(dest, value);
    public static void WriteU64(Span<byte> dest, ulong value) => BinaryPrimitives.WriteUInt64LittleEndian(dest, value);
    public static void WriteF32(Span<byte> dest, float value) => BinaryPrimitives.WriteSingleLittleEndian(dest, value);

    public static ushort ReadU16(ReadOnlySpan<byte> src) => BinaryPrimitives.ReadUInt16LittleEndian(src);
    public static uint ReadU32(ReadOnlySpan<byte> src) => BinaryPrimitives.ReadUInt32LittleEndian(src);
    public static ulong ReadU64(ReadOnlySpan<byte> src) => BinaryPrimitives.ReadUInt64LittleEndian(src);
    public static float ReadF32(ReadOnlySpan<byte> src) => BinaryPrimitives.ReadSingleLittleEndian(src);

    public static byte[] Challenge(ulong nonce, ulong cookie)
    {
        var d = new byte[Opcodes.ChallengeBytes];
        d[0] = Opcodes.UdpChallenge;
        WriteU64(d.AsSpan(1), nonce);
        WriteU64(d.AsSpan(9), cookie);
        return d;
    }

    public static byte[] Accept(ulong nonce, uint session)
    {
        var d = new byte[Opcodes.AcceptBytes];
        d[0] = Opcodes.UdpAccept;
        WriteU64(d.AsSpan(1), nonce);
        WriteU32(d.AsSpan(9), session);
        return d;
    }

    public static void WriteStr(List<byte> buf, string value) => WriteStr(buf, value.AsSpan());

    /// <summary>
    /// Appends a protocol <c>str</c> (<c>u8 n</c> + UTF-8). Encodes into the list
    /// storage via <see cref="CollectionsMarshal"/> — no intermediate byte[].
    /// </summary>
    public static void WriteStr(List<byte> buf, ReadOnlySpan<char> value)
    {
        var n = Encoding.UTF8.GetByteCount(value);
        if (n > 255)
        {
            // Cap at 255 encoded bytes by shrinking the char prefix (rare; names are ≤16).
            var lo = 0;
            var hi = value.Length;
            while (lo < hi)
            {
                var mid = (lo + hi + 1) / 2;
                if (Encoding.UTF8.GetByteCount(value[..mid]) <= 255)
                    lo = mid;
                else
                    hi = mid - 1;
            }

            value = value[..lo];
            n = Encoding.UTF8.GetByteCount(value);
        }

        buf.Add((byte)n);
        var at = buf.Count;
        CollectionsMarshal.SetCount(buf, at + n);
        Encoding.UTF8.GetBytes(value, CollectionsMarshal.AsSpan(buf).Slice(at, n));
    }

    public static int BeginFrame(List<byte> buf, byte opcode)
    {
        var at = buf.Count;
        buf.Add(0);
        buf.Add(0);
        buf.Add(opcode);
        return at;
    }

    public static void EndFrame(List<byte> buf, int at)
    {
        var len = buf.Count - at - 2;
        buf[at] = (byte)(len & 0xFF);
        buf[at + 1] = (byte)((len >> 8) & 0xFF);
    }

    public static void AppendWelcome(List<byte> buf, uint playerId, uint tick, float x, float y, string name)
    {
        var at = BeginFrame(buf, Opcodes.Welcome);
        AppendU32(buf, playerId);
        AppendU32(buf, tick);
        AppendF32(buf, x);
        AppendF32(buf, y);
        WriteStr(buf, name);
        EndFrame(buf, at);
    }

    public static void AppendHotspot(List<byte> buf, uint tick, float x, float y, float radius)
    {
        var at = BeginFrame(buf, Opcodes.Hotspot);
        AppendU32(buf, tick);
        AppendF32(buf, x);
        AppendF32(buf, y);
        AppendF32(buf, radius);
        EndFrame(buf, at);
    }

    public static void AppendTickEnd(List<byte> buf, uint tick, uint lastMoveSeq, float x, float y, byte flags, byte layer)
    {
        var at = BeginFrame(buf, Opcodes.TickEnd);
        AppendU32(buf, tick);
        AppendU32(buf, lastMoveSeq);
        AppendF32(buf, x);
        AppendF32(buf, y);
        buf.Add(flags);
        buf.Add(layer);
        EndFrame(buf, at);
    }

    /// <summary>Write a TICK_END frame into <paramref name="dest"/> (21 bytes). Returns 21.</summary>
    public static int WriteTickEnd(Span<byte> dest, uint tick, uint lastMoveSeq, float x, float y, byte flags, byte layer)
    {
        WriteU16(dest, 19); // frame length: opcode + 18 payload bytes
        dest[2] = Opcodes.TickEnd;
        WriteU32(dest.Slice(3), tick);
        WriteU32(dest.Slice(7), lastMoveSeq);
        WriteF32(dest.Slice(11), x);
        WriteF32(dest.Slice(15), y);
        dest[19] = flags;
        dest[20] = layer;
        return 21;
    }

    /// <summary>Write an 11-byte BOSS frame into <paramref name="dest"/>. Returns 11.</summary>
    public static int WriteBossFrame(
        Span<byte> dest,
        byte periodIndex,
        byte phase,
        byte castId,
        short aim,
        ushort ticksLeft,
        byte hpBand)
    {
        WriteU16(dest, 9); // frame length: opcode + 8 payload bytes
        dest[2] = Opcodes.Boss;
        dest[3] = periodIndex;
        dest[4] = phase;
        dest[5] = castId;
        WriteU16(dest.Slice(6), unchecked((ushort)aim));
        WriteU16(dest.Slice(8), ticksLeft);
        dest[10] = hpBand;
        return 11;
    }

    public static void AppendLeave(List<byte> buf, uint tick, ReadOnlySpan<ushort> ids)
    {
        var max = ProtocolConstants.LeaveMaxIds;
        if (ids.Length <= max)
        {
            AppendLeaveFrame(buf, tick, ids);
            return;
        }

        for (var offset = 0; offset < ids.Length; offset += max)
        {
            var count = Math.Min(max, ids.Length - offset);
            AppendLeaveFrame(buf, tick, ids.Slice(offset, count));
        }
    }

    private static void AppendLeaveFrame(List<byte> buf, uint tick, ReadOnlySpan<ushort> ids)
    {
        var at = BeginFrame(buf, Opcodes.Leave);
        AppendU32(buf, tick);
        AppendU16(buf, (ushort)ids.Length);
        for (var i = 0; i < ids.Length; i++)
            AppendU32(buf, ids[i]);
        EndFrame(buf, at);
    }

    public static void AppendInfo(List<byte> buf, uint id, string name)
    {
        var at = BeginFrame(buf, Opcodes.Info);
        AppendU32(buf, id);
        WriteStr(buf, name);
        EndFrame(buf, at);
    }

    public static void AppendResult(List<byte> buf, uint seq, ushort outcome, ulong balance)
    {
        var at = BeginFrame(buf, Opcodes.Result);
        AppendU32(buf, seq);
        AppendU16(buf, outcome);
        AppendU64(buf, balance);
        EndFrame(buf, at);
    }

    /// <summary>
    /// Personal cast outcome, attacker only. Payload: u8 outcome, u8 hpBandAfter.
    /// Five bytes on the wire (len + opcode + 2).
    /// </summary>
    public const int PersonalFrameBytes = 5;

    public static void AppendPersonal(List<byte> buf, byte outcome, byte hpBandAfter)
    {
        var at = BeginFrame(buf, Opcodes.Personal);
        buf.Add(outcome);
        buf.Add(hpBandAfter);
        EndFrame(buf, at);
    }

    /// <summary>
    /// Boss story frame, 8 bytes on the wire: length, opcode, then period, phase,
    /// cast id, distinct pieces collected (0–4), and defeated (0/1). Reliable. ADR-018.
    /// </summary>
    public const int StoryFrameBytes = 8;

    public static void AppendStory(
        List<byte> buf,
        byte periodIndex,
        byte phase,
        byte castId,
        byte pieces,
        byte defeated)
    {
        var at = BeginFrame(buf, Opcodes.Story);
        buf.Add(periodIndex);
        buf.Add(phase);
        buf.Add(castId);
        buf.Add(pieces);
        buf.Add(defeated);
        EndFrame(buf, at);
    }

    /// <summary>
    /// Boss frame, 11 bytes on the wire: length, opcode, then period, phase, cast id,
    /// aim (i16), ticks left (u16), and HP band. ADR-013.
    /// </summary>
    public const int BossFrameBytes = 11;

    public static void AppendBossFrame(
        List<byte> buf,
        byte periodIndex,
        byte phase,
        byte castId,
        short aim,
        ushort ticksLeft,
        byte hpBand)
    {
        var at = BeginFrame(buf, Opcodes.Boss);
        buf.Add(periodIndex);
        buf.Add(phase);
        buf.Add(castId);
        AppendI16(buf, aim);
        AppendU16(buf, ticksLeft);
        buf.Add(hpBand);
        EndFrame(buf, at);
    }

    public static void AppendReject(List<byte> buf, byte opcode, byte reason)
    {
        var at = BeginFrame(buf, Opcodes.Reject);
        buf.Add(opcode);
        buf.Add(reason);
        EndFrame(buf, at);
    }

    /// <summary>One STATE record: <c>u32 id, f32 x, f32 y, u8 flags</c>.</summary>
    public static void WriteStateRecord(Span<byte> dest, uint id, float x, float y, byte flags)
    {
        WriteU32(dest, id);
        WriteF32(dest.Slice(4), x);
        WriteF32(dest.Slice(8), y);
        dest[12] = flags;
    }

    /// <summary>Append one STATE frame for <paramref name="count"/> records starting at <paramref name="offset"/>.</summary>
    public static void AppendState(
        List<byte> buf,
        uint tick,
        ReadOnlySpan<ushort> ids,
        ReadOnlySpan<float> xs,
        ReadOnlySpan<float> ys,
        ReadOnlySpan<byte> flags,
        int offset,
        int count)
    {
        var at = BeginFrame(buf, Opcodes.State);
        AppendU32(buf, tick);
        AppendU16(buf, (ushort)count);
        var width = ProtocolConstants.StateRecordBytes;
        var dest = Extend(buf, count * width);
        for (var i = 0; i < count; i++)
        {
            var j = offset + i;
            WriteStateRecord(dest.Slice(i * width, width), ids[j], xs[j], ys[j], flags[j]);
        }

        EndFrame(buf, at);
    }

    /// <summary>
    /// Write one STATE frame from grid-ordered records. <paramref name="gridPos"/> holds
    /// grid positions; each 13-byte record is copied straight from grid storage.
    /// Returns the number of bytes written (9 + count * 13).
    /// </summary>
    public static int WriteStateFrame(
        Span<byte> dest,
        uint tick,
        ReadOnlySpan<ushort> gridPos,
        ReadOnlySpan<byte> records,
        int offset,
        int count)
    {
        if (offset < 0 || count < 0 || offset + count > gridPos.Length)
            throw new ArgumentOutOfRangeException(nameof(count));
        const int width = ProtocolConstants.StateRecordBytes;
        var framePayload = 7 + count * width;
        var length = 2 + framePayload;
        if (dest.Length < length)
            throw new ArgumentException($"dest length {dest.Length} < {length}", nameof(dest));
        WriteU16(dest, (ushort)framePayload);
        dest[2] = Opcodes.State;
        WriteU32(dest.Slice(3), tick);
        WriteU16(dest.Slice(7), (ushort)count);
        ref byte dest0 = ref MemoryMarshal.GetReference(dest);
        ref byte src0 = ref MemoryMarshal.GetReference(records);
        ref ushort pos0 = ref MemoryMarshal.GetReference(gridPos);
        // gridPos holds positions written by RebuildGrid or GridPosById (both bounded by live
        // players), and records always covers every live record, so no per-record range branch
        // is needed in the hot copy loop. Tests and benchmarks would fail immediately on a
        // truncation or stale position.
        var o = 9;
        var i = 0;
        while (i < count)
        {
            // Grid positions of one cell are consecutive in the record table, so a viewer's visible
            // set is mostly runs of adjacent positions. Copy each run with one block move.
            var first = (int)Unsafe.Add(ref pos0, offset + i);
            var run = 1;
            while (i + run < count && Unsafe.Add(ref pos0, offset + i + run) == first + run)
                run++;

            ref byte s = ref Unsafe.Add(ref src0, first * width);
            ref byte d = ref Unsafe.Add(ref dest0, o);
            if (run == 1)
            {
                Unsafe.WriteUnaligned(ref d, Unsafe.ReadUnaligned<ulong>(ref s));
                Unsafe.WriteUnaligned(ref Unsafe.Add(ref d, 8), Unsafe.ReadUnaligned<uint>(ref Unsafe.Add(ref s, 8)));
                Unsafe.Add(ref d, 12) = Unsafe.Add(ref s, 12);
            }
            else
            {
                Unsafe.CopyBlockUnaligned(ref d, ref s, (uint)(run * width));
            }

            o += run * width;
            i += run;
        }

        return o;
    }

    private static Span<byte> Extend(List<byte> buf, int count)
    {
        var at = buf.Count;
        var needed = at + count;
        if (buf.Capacity < needed)
            buf.EnsureCapacity(needed);
        CollectionsMarshal.SetCount(buf, needed);
        return CollectionsMarshal.AsSpan(buf).Slice(at, count);
    }

    /// <summary>Total STATE frame size for <paramref name="recordCount"/> records (len + opcode + payload).</summary>
    public static int StateFrameBytes(int recordCount) => 9 + recordCount * ProtocolConstants.StateRecordBytes;

    public static void AppendI16(List<byte> buf, short value) => AppendU16(buf, unchecked((ushort)value));

    public static void AppendU16(List<byte> buf, ushort value)
    {
        buf.Add((byte)(value & 0xFF));
        buf.Add((byte)((value >> 8) & 0xFF));
    }

    public static void AppendU32(List<byte> buf, uint value)
    {
        buf.Add((byte)(value & 0xFF));
        buf.Add((byte)((value >> 8) & 0xFF));
        buf.Add((byte)((value >> 16) & 0xFF));
        buf.Add((byte)((value >> 24) & 0xFF));
    }

    public static void AppendU64(List<byte> buf, ulong value)
    {
        AppendU32(buf, (uint)(value & 0xFFFF_FFFFu));
        AppendU32(buf, (uint)(value >> 32));
    }

    public static void AppendF32(List<byte> buf, float value)
    {
        Span<byte> tmp = stackalloc byte[4];
        WriteF32(tmp, value);
        buf.Add(tmp[0]);
        buf.Add(tmp[1]);
        buf.Add(tmp[2]);
        buf.Add(tmp[3]);
    }

    /// <summary>Write the 21-byte DATA header. Returns the body offset.</summary>
    public static int WriteDataHeader(
        Span<byte> dest,
        uint session,
        uint ack,
        uint tick,
        uint relNext,
        byte seg,
        byte nseg,
        ushort nrel)
    {
        dest[0] = Opcodes.UdpData;
        WriteU32(dest.Slice(1), session);
        WriteU32(dest.Slice(5), ack);
        WriteU32(dest.Slice(9), tick);
        WriteU32(dest.Slice(13), relNext);
        dest[17] = seg;
        dest[18] = nseg;
        WriteU16(dest.Slice(19), nrel);
        return ProtocolConstants.DataHeaderBytes;
    }

    /// <summary>
    /// Pack one DATA datagram into <paramref name="dest"/>. Returns the byte count written.
    /// Prefer a retained MTU buffer (see <c>PortBatch</c>); <see cref="ArrayPool{T}.Shared"/>
    /// drops excess returns under thousands of datagrams/tick and re-allocates.
    /// </summary>
    public static int PackData(
        Span<byte> dest,
        uint session,
        uint ack,
        uint tick,
        uint relNext,
        byte seg,
        byte nseg,
        uint? reliableSeq,
        ReadOnlySpan<byte> reliableBody,
        ReadOnlySpan<byte> unreliableFrames)
    {
        var length = ProtocolConstants.DataHeaderBytes
                     + (reliableSeq is null ? 0 : 6 + reliableBody.Length)
                     + unreliableFrames.Length;
        if (length > ProtocolConstants.DatagramMaxBytes)
            throw new InvalidOperationException($"DATA datagram {length} exceeds {ProtocolConstants.DatagramMaxBytes}");
        if (dest.Length < length)
            throw new ArgumentException($"dest length {dest.Length} < {length}", nameof(dest));

        var nrel = (ushort)(reliableSeq is null ? 0 : 1);
        var o = WriteDataHeader(dest, session, ack, tick, relNext, seg, nseg, nrel);
        if (reliableSeq is { } seq)
        {
            WriteU32(dest.Slice(o), seq);
            WriteU16(dest.Slice(o + 4), (ushort)reliableBody.Length);
            reliableBody.CopyTo(dest.Slice(o + 6));
            o += 6 + reliableBody.Length;
        }

        unreliableFrames.CopyTo(dest.Slice(o));
        return length;
    }

    /// <summary>
    /// Pack into an <see cref="ArrayPool{T}"/>-rented buffer. Fine for tests / microbenchmarks
    /// that return immediately; hot snapshot path uses retained <c>PortBatch</c> buffers instead.
    /// </summary>
    public static byte[] PackData(
        uint session,
        uint ack,
        uint tick,
        uint relNext,
        byte seg,
        byte nseg,
        uint? reliableSeq,
        ReadOnlySpan<byte> reliableBody,
        ReadOnlySpan<byte> unreliableFrames,
        out int length)
    {
        length = ProtocolConstants.DataHeaderBytes
                 + (reliableSeq is null ? 0 : 6 + reliableBody.Length)
                 + unreliableFrames.Length;
        if (length > ProtocolConstants.DatagramMaxBytes)
            throw new InvalidOperationException($"DATA datagram {length} exceeds {ProtocolConstants.DatagramMaxBytes}");

        var d = ArrayPool<byte>.Shared.Rent(length);
        length = PackData(
            d.AsSpan(0, length),
            session, ack, tick, relNext, seg, nseg,
            reliableSeq, reliableBody, unreliableFrames);
        return d;
    }

    public static void ReturnPackData(byte[] buffer) => ArrayPool<byte>.Shared.Return(buffer);

    public static int DataPayloadBudget(int reliableBodyLength, bool hasReliable) =>
        ProtocolConstants.DatagramMaxBytes
        - ProtocolConstants.DataHeaderBytes
        - (hasReliable ? 6 + reliableBodyLength : 0);

    public static bool TryParseDataHeader(
        ReadOnlySpan<byte> d,
        out uint session,
        out uint ack,
        out uint tick,
        out uint relNext,
        out byte seg,
        out byte nseg,
        out ushort nrel,
        out int bodyOffset)
    {
        session = ack = tick = relNext = 0;
        seg = nseg = 0;
        nrel = 0;
        bodyOffset = 0;
        if (d.Length < ProtocolConstants.DataHeaderBytes || d[0] != Opcodes.UdpData)
            return false;
        session = ReadU32(d.Slice(1));
        ack = ReadU32(d.Slice(5));
        tick = ReadU32(d.Slice(9));
        relNext = ReadU32(d.Slice(13));
        seg = d[17];
        nseg = d[18];
        nrel = ReadU16(d.Slice(19));
        bodyOffset = ProtocolConstants.DataHeaderBytes;
        return true;
    }

    /// <summary>
    /// Walk frames in <paramref name="buf"/> without allocating a delegate.
    /// <see cref="StoppedClean"/> is false when a length is zero or a truncated
    /// tail is not zero padding. Callers that stop early leave it false.
    /// </summary>
    public ref struct FrameReader
    {
        private readonly ReadOnlySpan<byte> _buf;
        private int _p;
        private bool _done;

        public FrameReader(ReadOnlySpan<byte> buf) => _buf = buf;

        public byte Opcode { get; private set; }
        public ReadOnlySpan<byte> Payload { get; private set; }
        public bool StoppedClean { get; private set; }

        public bool MoveNext()
        {
            if (_done)
                return false;

            if (_buf.Length - _p < 2)
            {
                _done = true;
                StoppedClean = _p == _buf.Length || RemainingAreZero(_buf[_p..]);
                return false;
            }

            var len = ReadU16(_buf.Slice(_p));
            if (len == 0)
            {
                _done = true;
                StoppedClean = false;
                return false;
            }

            if (_buf.Length - _p - 2 < len)
            {
                _done = true;
                StoppedClean = RemainingAreZero(_buf[_p..]);
                return false;
            }

            Opcode = _buf[_p + 2];
            Payload = _buf.Slice(_p + 3, len - 1);
            _p += 2 + len;
            return true;
        }
    }

    /// <summary>
    /// Walk frames in <paramref name="buf"/>. Returns false on malformed core content
    /// or when <paramref name="onFrame"/> returns false.
    /// </summary>
    public static bool ForEachFrame(ReadOnlySpan<byte> buf, Func<byte, ReadOnlySpan<byte>, bool> onFrame)
    {
        var reader = new FrameReader(buf);
        while (reader.MoveNext())
        {
            if (!onFrame(reader.Opcode, reader.Payload))
                return false;
        }

        return reader.StoppedClean;
    }

    private static bool RemainingAreZero(ReadOnlySpan<byte> rest)
    {
        foreach (var b in rest)
        {
            if (b != 0)
                return false;
        }

        return true;
    }

    public static bool TryReadStr(ReadOnlySpan<byte> payload, out string value, out int consumed)
    {
        value = "";
        consumed = 0;
        if (payload.Length < 1)
            return false;
        var n = payload[0];
        if (payload.Length < 1 + n)
            return false;
        value = Encoding.UTF8.GetString(payload.Slice(1, n));
        consumed = 1 + n;
        return true;
    }

    public static string EndpointKey(IPEndPoint ep) => $"{ep.Address}:{ep.Port}";
}
