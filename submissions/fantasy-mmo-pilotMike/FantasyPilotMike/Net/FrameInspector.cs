using System.Buffers.Binary;

namespace FantasyPilotMike.Net;

/// <summary>Test/helper view of frames inside a packed DATA datagram.</summary>
public static class FrameInspector
{
    public static List<(byte Opcode, byte[] Payload)> ExtractGameFrames(ReadOnlySpan<byte> datagram)
    {
        var frames = new List<(byte, byte[])>();
        if (!Wire.TryParseDataHeader(
                datagram,
                out _,
                out _,
                out _,
                out _,
                out _,
                out _,
                out var nrel,
                out var offset))
            return frames;

        for (var i = 0; i < nrel; i++)
        {
            if (offset + 6 > datagram.Length)
                break;
            var len = BinaryPrimitives.ReadUInt16LittleEndian(datagram.Slice(offset + 4));
            offset += 6;
            if (offset + len > datagram.Length)
                break;
            AppendFrames(datagram.Slice(offset, len), frames);
            offset += len;
        }

        if (offset < datagram.Length)
            AppendFrames(datagram.Slice(offset), frames);

        return frames;
    }

    private static void AppendFrames(ReadOnlySpan<byte> buf, List<(byte, byte[])> frames)
    {
        Wire.ForEachFrame(buf, (op, payload) =>
        {
            frames.Add((op, payload.ToArray()));
            return true;
        });
    }

    public static bool HasOpcodeInOrder(IReadOnlyList<(byte Opcode, byte[] Payload)> frames, params byte[] expectedPrefix)
    {
        if (frames.Count < expectedPrefix.Length)
            return false;
        for (var i = 0; i < expectedPrefix.Length; i++)
        {
            if (frames[i].Opcode != expectedPrefix[i])
                return false;
        }

        return true;
    }
}
