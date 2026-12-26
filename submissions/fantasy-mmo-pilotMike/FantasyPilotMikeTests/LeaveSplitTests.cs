using System.Buffers.Binary;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Net;
using FantasyPilotMike.Transport;

namespace FantasyPilotMikeTests;

/// <summary>F-LeaveSplit: a LEAVE larger than one frame is several frames, each datagram ≤ 1,400.</summary>
public sealed class LeaveSplitTests
{
    [Test]
    public void F_LeaveSplit_MoreThan322Ids_IsSeveralFramesUnderMtu()
    {
        const int neighbors = ProtocolConstants.LeaveMaxIds + 1;
        var ctx = new WorldTestContext();
        uint tick = 0;
        ctx.Connect(1);
        for (var i = 0; i < neighbors; i++)
            ctx.Connect((uint)(i + 2));

        ctx.Step(tick++);
        ctx.GameHello(1, "Obs");
        for (var i = 0; i < neighbors; i++)
            ctx.GameHello((uint)(i + 2), "N");

        ctx.Step(tick++);

        Assert.That(ctx.World.TrySetPosition(1, 5000f, 5000f), Is.True);
        var expected = new uint[neighbors];
        for (var i = 0; i < neighbors; i++)
        {
            var session = (uint)(i + 2);
            Assert.That(ctx.World.TrySetPosition(session, 5000f, 5000f), Is.True);
            Assert.That(ctx.World.TryGetSession(session, out var snap), Is.True);
            expected[i] = snap.PlayerId;
        }

        ctx.Step(tick++);

        for (var i = 0; i < neighbors; i++)
            Assert.That(ctx.World.TrySetPosition((uint)(i + 2), 5200f, 5000f), Is.True);

        var batches = ctx.Step(tick);
        var datagrams = DatagramsFor(batches, sessionId: 1);
        var frames = new List<(byte Opcode, byte[] Payload)>();
        foreach (var datagram in datagrams)
            frames.AddRange(FrameInspector.ExtractGameFrames(datagram));

        var leaveIds = new List<uint>();
        var leaveFrames = 0;
        foreach (var (opcode, payload) in frames)
        {
            if (opcode != Opcodes.Leave)
                continue;
            leaveFrames++;
            var frameBytes = 3 + payload.Length;
            Assert.That(frameBytes, Is.LessThanOrEqualTo(ProtocolConstants.ReliableGroupMaxBytes));
            Assert.That(payload.Length, Is.GreaterThanOrEqualTo(6));
            var n = BinaryPrimitives.ReadUInt16LittleEndian(payload.AsSpan(4));
            Assert.That(n, Is.LessThanOrEqualTo(ProtocolConstants.LeaveMaxIds));
            var offset = 6;
            for (var i = 0; i < n; i++)
            {
                leaveIds.Add(BinaryPrimitives.ReadUInt32LittleEndian(payload.AsSpan(offset)));
                offset += 4;
            }
        }

        using (Assert.EnterMultipleScope())
        {
            Assert.That(leaveFrames, Is.GreaterThan(1));
            Assert.That(leaveIds, Is.EquivalentTo(expected));
            Assert.That(datagrams, Is.Not.Empty);
            Assert.That(datagrams.All(d => d.Length <= ProtocolConstants.DatagramMaxBytes), Is.True);
        }
    }

    private static List<byte[]> DatagramsFor(PortBatch[] batches, uint sessionId)
    {
        var found = new List<byte[]>();
        foreach (var batch in batches)
        {
            foreach (var datagram in batch.Datagrams)
            {
                Assert.That(datagram.Length, Is.LessThanOrEqualTo(ProtocolConstants.DatagramMaxBytes));
                Assert.That(
                    Wire.TryParseDataHeader(
                        datagram.Span, out var session, out _, out _, out _, out _, out _, out _, out _),
                    Is.True);
                if (session == sessionId)
                    found.Add(datagram.Span.ToArray());
            }
        }

        return found;
    }
}
