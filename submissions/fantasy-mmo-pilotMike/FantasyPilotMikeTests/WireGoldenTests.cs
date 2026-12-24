using System.Buffers.Binary;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Net;

namespace FantasyPilotMikeTests;

public sealed class WireGoldenTests
{
    [Test]
    public void WelcomeHotspotTickEndLeave_RoundTripOpcodesAndSizes()
    {
        var buf = new List<byte>();
        Wire.AppendWelcome(buf, playerId: 42, tick: 7, x: 1.5f, y: 2.5f, name: "Neo");
        Wire.AppendHotspot(buf, tick: 7, x: 100f, y: 200f, radius: 200f);
        Wire.AppendTickEnd(buf, tick: 7, lastMoveSeq: 0, x: 1.5f, y: 2.5f, flags: 0, layer: 0);
        Wire.AppendLeave(buf, tick: 7, ids: new ushort[] { 42, 99 });
        Wire.AppendInfo(buf, id: 99, name: "Bob");
        Wire.AppendResult(buf, seq: 3, outcome: 1, balance: 5);
        Wire.AppendReject(buf, Opcodes.Use, ProtocolConstants.RejectUseTooSoon);
        var ids = new ushort[] { 7 };
        var xs = new float[] { 1f };
        var ys = new float[] { 2f };
        var flags = new byte[] { 0 };
        Wire.AppendState(buf, tick: 7, ids, xs, ys, flags, offset: 0, count: 1);

        var frames = new List<(byte op, byte[] payload)>();
        using (Assert.EnterMultipleScope())
        {
            Assert.That(Wire.ForEachFrame(buf.ToArray(), (op, payload) =>
                {
                    frames.Add((op, payload.ToArray()));
                    return true;
                }), Is.True);

            Assert.That(frames.Select(f => f.op), Is.EqualTo(new byte[]
            {
            Opcodes.Welcome, Opcodes.Hotspot, Opcodes.TickEnd, Opcodes.Leave, Opcodes.Info,
            Opcodes.Result, Opcodes.Reject, Opcodes.State,
            }));

            // WELCOME: u32 id, u32 tick, f32 x, f32 y, str
            Assert.That(BinaryPrimitives.ReadUInt32LittleEndian(frames[0].payload), Is.EqualTo(42u));
            Assert.That(BinaryPrimitives.ReadUInt32LittleEndian(frames[0].payload.AsSpan(4)), Is.EqualTo(7u));

            // TICK_END payload is 18 bytes.
            Assert.That(frames[2].payload.Length, Is.EqualTo(18));

            // LEAVE: tick + count + ids
            Assert.That(BinaryPrimitives.ReadUInt16LittleEndian(frames[3].payload.AsSpan(4)), Is.EqualTo(2));

            // INFO: id + str
            Assert.That(BinaryPrimitives.ReadUInt32LittleEndian(frames[4].payload), Is.EqualTo(99u));

            // RESULT: u32 seq, u16 outcome, u64 balance
            Assert.That(frames[5].payload.Length, Is.EqualTo(14));
            Assert.That(BinaryPrimitives.ReadUInt32LittleEndian(frames[5].payload), Is.EqualTo(3u));
            Assert.That(BinaryPrimitives.ReadUInt16LittleEndian(frames[5].payload.AsSpan(4)), Is.EqualTo(1));
            Assert.That(BinaryPrimitives.ReadUInt64LittleEndian(frames[5].payload.AsSpan(6)), Is.EqualTo(5ul));

            // REJECT: opcode + reason
            Assert.That(frames[6].payload, Is.EqualTo(new byte[] { Opcodes.Use, ProtocolConstants.RejectUseTooSoon }));

            // STATE: tick + n + records
            Assert.That(BinaryPrimitives.ReadUInt32LittleEndian(frames[7].payload), Is.EqualTo(7u));
            Assert.That(BinaryPrimitives.ReadUInt16LittleEndian(frames[7].payload.AsSpan(4)), Is.EqualTo(1));
            Assert.That(BinaryPrimitives.ReadUInt32LittleEndian(frames[7].payload.AsSpan(6)), Is.EqualTo(7u));
        }

    }

    [Test]
    public void WriteTickEndAndBossFrame_MatchFieldAppend()
    {
        var tickEnd = new List<byte>();
        Wire.AppendTickEnd(tickEnd, tick: 99, lastMoveSeq: 1234, x: -12.5f, y: 9999.25f, flags: 7, layer: 2);
        Span<byte> tickEndSpan = stackalloc byte[21];
        var tickEndWritten = Wire.WriteTickEnd(tickEndSpan, 99, 1234, -12.5f, 9999.25f, 7, 2);

        var boss = new List<byte>();
        Wire.AppendBossFrame(boss, periodIndex: 3, phase: 1, castId: 9, aim: -4096, ticksLeft: 777, hpBand: 200);
        Span<byte> bossSpan = stackalloc byte[11];
        var bossWritten = Wire.WriteBossFrame(bossSpan, 3, 1, 9, -4096, 777, 200);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(tickEndWritten, Is.EqualTo(tickEnd.Count));
            Assert.That(tickEndSpan.ToArray(), Is.EqualTo(tickEnd));
            Assert.That(bossWritten, Is.EqualTo(boss.Count));
            Assert.That(bossSpan.ToArray(), Is.EqualTo(boss));
        }
    }

    [Test]
    public void WriteStateFrame_MatchesFieldAppend_ForALaterSegment()
    {
        var ids = new ushort[] { 4, 1, 40, 7 };
        var xs = new float[] { 1.5f, -0f, 10000f, 3.25f };
        var ys = new float[] { 2.5f, 8f, 0.5f, -1f };
        var flags = new byte[] { 0, 1, 255, 4 };

        // The frame's second and third records, written field by field.
        var field = new List<byte>();
        Wire.AppendState(field, tick: 9, ids, xs, ys, flags, offset: 1, count: 2);

        // Grid-ordered records: positions 1 and 2 hold those same two records in
        // non-adjacent table slots 1 and 2 of a larger grid table.
        var table = new byte[6 * ProtocolConstants.StateRecordBytes];
        for (var i = 0; i < ids.Length; i++)
        {
            var pos = i;
            Wire.WriteStateRecord(
                table.AsSpan(pos * ProtocolConstants.StateRecordBytes),
                ids[i],
                xs[i],
                ys[i],
                flags[i]);
        }

        var gridPos = new ushort[] { 1, 2 };
        var copied = new byte[field.Count + 16];
        var written = Wire.WriteStateFrame(copied, tick: 9, gridPos, table, offset: 0, count: 2);

        Assert.That(written, Is.EqualTo(field.Count));
        Assert.That(copied.AsSpan(0, written).ToArray(), Is.EqualTo(field));
    }

    [Test]
    public void WriteStateFrame_RunCopy_MatchesPerRecordCopy_ForMixedRunsAndSingles()
    {
        const int width = ProtocolConstants.StateRecordBytes;
        var table = new byte[300 * width];
        new Random(5).NextBytes(table);

        // Runs of several lengths, isolated positions, a descending pair, a repeat and the table edges.
        var gridPos = new List<ushort>();
        gridPos.AddRange(new ushort[] { 0, 1, 2, 3 });
        gridPos.AddRange(new ushort[] { 10 });
        gridPos.AddRange(new ushort[] { 20, 22, 23 });
        gridPos.AddRange(new ushort[] { 50, 49 });
        gridPos.AddRange(new ushort[] { 49 });
        for (var p = 100; p < 180; p++)
            gridPos.Add((ushort)p);
        gridPos.AddRange(new ushort[] { 298, 299 });
        var pos = gridPos.ToArray();

        foreach (var (offset, count) in new[] { (0, pos.Length), (3, 20), (4, 1), (pos.Length - 2, 2) })
        {
            var expected = new byte[9 + count * width];
            var o = 9;
            for (var i = 0; i < count; i++)
            {
                Array.Copy(table, pos[offset + i] * width, expected, o, width);
                o += width;
            }

            var actual = new byte[expected.Length + 8];
            var written = Wire.WriteStateFrame(actual, tick: 77, pos, table, offset, count);
            Assert.That(written, Is.EqualTo(expected.Length));
            Assert.That(actual.AsSpan(9, count * width).ToArray(), Is.EqualTo(expected.AsSpan(9).ToArray()), $"offset {offset} count {count}");
            Assert.That(actual.AsSpan(written).ToArray(), Is.All.EqualTo((byte)0), "bytes after the frame stay untouched");
        }
    }

    [Test]
    public void PackData_HeaderMatchesProtocolLayout()
    {
        var unreliable = new List<byte>();
        Wire.AppendTickEnd(unreliable, 3, 0, 5f, 6f, 0, 0);
        var d = Wire.PackData(
            session: 11,
            ack: 1,
            tick: 3,
            relNext: 1,
            seg: 0,
            nseg: 1,
            reliableSeq: null,
            reliableBody: ReadOnlySpan<byte>.Empty,
            unreliableFrames: unreliable.ToArray(),
            out var length);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(d[0], Is.EqualTo(Opcodes.UdpData));
            Assert.That(BinaryPrimitives.ReadUInt32LittleEndian(d.AsSpan(1)), Is.EqualTo(11u));
            Assert.That(BinaryPrimitives.ReadUInt32LittleEndian(d.AsSpan(9)), Is.EqualTo(3u));
            Assert.That(d[17], Is.Zero);
            Assert.That(d[18], Is.EqualTo(1));
            Assert.That(BinaryPrimitives.ReadUInt16LittleEndian(d.AsSpan(19)), Is.Zero);
            Assert.That(length, Is.GreaterThanOrEqualTo(21));
        }

        Wire.ReturnPackData(d);
    }
}
