using System.Buffers.Binary;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Net;
using FantasyPilotMike.Transport;

namespace FantasyPilotMikeTests;

/// <summary>
/// F-NsegCap: more than 255 due chunks pack the oldest 255 and leave the tail due.
/// The burst is real LAYER rejects. Production lanes hold 16,384 messages, so this
/// fixture uses an unbounded lane and does not change that capacity.
/// </summary>
public sealed class NsegCapTests
{
    [Test]
    public void F_NsegCap_MoreThan255DueChunks_DefersTheTail()
    {
        var frame = new List<byte>();
        Wire.AppendReject(frame, Opcodes.Layer, ProtocolConstants.RejectLayerNotAllowed);
        Assert.That(ProtocolConstants.ReliableGroupMaxBytes % frame.Count, Is.Zero);
        var perChunk = ProtocolConstants.ReliableGroupMaxBytes / frame.Count;
        var layers = ProtocolConstants.MaxDatagramsPerTick * perChunk + 1;

        var ctx = new WorldTestContext(unboundedReliable: true);
        ctx.Welcome(1);
        uint seq = 2;
        for (var i = 0; i < layers; i++)
            ctx.Layer(1, seq++, layer: 1);

        var capped = ctx.Step(2);
        var cappedSeqs = ReliableSeqs(capped, out var nseg);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(cappedSeqs, Has.Count.EqualTo(ProtocolConstants.MaxDatagramsPerTick));
            Assert.That(DatagramCount(capped), Is.EqualTo(ProtocolConstants.MaxDatagramsPerTick));
            Assert.That(nseg, Is.EqualTo((byte)ProtocolConstants.MaxDatagramsPerTick));
            for (var i = 1; i < cappedSeqs.Count; i++)
                Assert.That(cappedSeqs[i], Is.EqualTo(cappedSeqs[0] + (uint)i));
        }

        var tail = cappedSeqs[^1] + 1;
        var next = ReliableSeqs(ctx.Step(3), out var nextNseg);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(next, Is.EqualTo(new[] { tail }));
            Assert.That(nextNseg, Is.EqualTo((byte)1));
            Assert.That(next, Does.Not.Contain(cappedSeqs[0]));
        }
    }

    private static int DatagramCount(PortBatch[] batches)
    {
        var count = 0;
        foreach (var batch in batches)
            count += batch.Datagrams.Count;
        return count;
    }

    private static List<uint> ReliableSeqs(PortBatch[] batches, out byte nseg)
    {
        var seqs = new List<uint>();
        byte seen = 0;
        var any = false;
        foreach (var batch in batches)
        {
            foreach (var datagram in batch.Datagrams)
            {
                Assert.That(datagram.Length, Is.LessThanOrEqualTo(ProtocolConstants.DatagramMaxBytes));
                Assert.That(
                    Wire.TryParseDataHeader(
                        datagram.Span,
                        out _,
                        out _,
                        out _,
                        out _,
                        out _,
                        out var headerNseg,
                        out var nrel,
                        out var offset),
                    Is.True);
                if (!any)
                {
                    seen = headerNseg;
                    any = true;
                }
                else
                {
                    Assert.That(headerNseg, Is.EqualTo(seen));
                }

                if (nrel == 0)
                    continue;
                Assert.That(offset + 4, Is.LessThanOrEqualTo(datagram.Length));
                seqs.Add(BinaryPrimitives.ReadUInt32LittleEndian(datagram.Span.Slice(offset)));
            }
        }

        Assert.That(any, Is.True);
        nseg = seen;
        return seqs;
    }
}
