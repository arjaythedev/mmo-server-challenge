using System.Buffers.Binary;
using ChristmasKrampus.Contracts;
using ChristmasKrampus.Net;
using ChristmasKrampus.Sessions;

namespace ChristmasKrampusTests;

/// <summary>
/// Reliable lane, ported from the old ReliablePipe / OutboundReliable / SnapshotPacker behaviour and its
/// UseTests/ResendTests sequencing cases (K1.4). Plan.md §8: one sequence number is one body of whole frames,
/// applied once, in order; duplicates are ignored; a gap waits.
/// </summary>
public class ReliableTests
{
    private static (KrampusHarness H, TestClient C, Session S) Connected()
    {
        var h = new KrampusHarness();
        var c = h.Connect(1);
        return (h, c, h.World.Sessions[h.SlotOf(c)]!);
    }

    [Test]
    public void InOrderBodyAppliesEveryFrameOnceAndAdvancesTheCursorByOne()
    {
        var (h, _, s) = Connected();
        var w = h.Team.Workers[0];
        var body = TestClient.UseFrame(41).Concat(TestClient.UseFrame(42)).Concat(TestClient.LayerFrame(43, 1)).ToArray();
        Assert.That(w.ReceiveBody(s, 1, body), Is.True);
        Assert.That(s.RecvNext, Is.EqualTo(2u));
        Assert.That(s.ParkedUses.Span.ToArray(), Is.EqualTo(new uint[] { 41, 42 }));
        Assert.That(s.ParkedLayers.Span.ToArray(), Is.EqualTo(new byte[] { 1 }));
    }

    [Test]
    public void DuplicateSequenceIsIgnored()
    {
        var (h, _, s) = Connected();
        var w = h.Team.Workers[0];
        w.ReceiveBody(s, 1, TestClient.UseFrame(7));
        w.ReceiveBody(s, 1, TestClient.UseFrame(7));
        Assert.That(s.ParkedUses.Count, Is.EqualTo(1));
        Assert.That(s.RecvNext, Is.EqualTo(2u));
    }

    [Test]
    public void AGapWaitsAndTheBufferedBodyAppliesAfterTheMissingOne()
    {
        var (h, _, s) = Connected();
        var w = h.Team.Workers[0];
        w.ReceiveBody(s, 2, TestClient.UseFrame(20)); // early
        Assert.That(s.ParkedUses.Count, Is.EqualTo(0));
        Assert.That(s.RecvNext, Is.EqualTo(1u));
        w.ReceiveBody(s, 2, TestClient.UseFrame(20)); // early duplicate: stored once
        Assert.That(s.Ooo.Count, Is.EqualTo(1));
        w.ReceiveBody(s, 1, TestClient.UseFrame(10));
        Assert.That(s.ParkedUses.Span.ToArray(), Is.EqualTo(new uint[] { 10, 20 }));
        Assert.That(s.RecvNext, Is.EqualTo(3u));
        Assert.That(s.Ooo.Count, Is.EqualTo(0));
    }

    [Test]
    public void AnEmptyBodyStillAdvancesTheCursor()
    {
        var (h, _, s) = Connected();
        h.Team.Workers[0].ReceiveBody(s, 1, ReadOnlySpan<byte>.Empty);
        Assert.That(s.RecvNext, Is.EqualTo(2u));
    }

    [Test]
    public void GreatestMoveSequenceWinsEvenFromEarlyOrDuplicateBodies()
    {
        var (h, _, s) = Connected();
        var w = h.Team.Workers[0];
        w.ReceiveBody(s, 3, TestClient.MoveFrame(30, 1, 0)); // early body: MOVE still parks
        Assert.That(s.HasMove, Is.True);
        Assert.That(s.MoveSeq, Is.EqualTo(30u));
        w.ReceiveBody(s, 1, TestClient.MoveFrame(10, 0, 1)); // older move seq: ignored
        Assert.That(s.MoveSeq, Is.EqualTo(30u));
        Assert.That(s.MoveDx, Is.EqualTo(1f));
        w.ReceiveBody(s, 1, TestClient.MoveFrame(31, 0, -1)); // duplicate body, newer move: taken
        Assert.That(s.MoveSeq, Is.EqualTo(31u));
        Assert.That(s.MoveDy, Is.EqualTo(-1f));
    }

    [Test]
    public void EarlyBodiesAreCappedAt256()
    {
        var (h, _, s) = Connected();
        var w = h.Team.Workers[0];
        for (uint seq = 2; seq < 2 + 300; seq++)
            w.ReceiveBody(s, seq, TestClient.UseFrame(seq));
        Assert.That(s.Ooo.Count, Is.EqualTo(OooBuffer.MaxBuffered));
        w.ReceiveBody(s, 1, TestClient.UseFrame(1));
        Assert.That(s.RecvNext, Is.EqualTo(2u + OooBuffer.MaxBuffered));
        Assert.That(s.ParkedUses.Count, Is.EqualTo(1 + OooBuffer.MaxBuffered));
    }

    [Test]
    public void AckInTheHeaderTrimsOutboundEvenWhenTheBodyIsDropped()
    {
        var (h, c, s) = Connected();
        var frames = Enumerable.Range(0, 3).SelectMany(i => TestClient.Frame(Opcodes.Reject, 3, 15)).ToArray();
        for (var i = 0; i < 3; i++)
            ReliableChunks.Enqueue(s, frames, h.Team.Workers[0].Pool);
        Assert.That(s.Out.Count, Is.EqualTo(3));
        Assert.That(s.SendNext, Is.EqualTo(4u));
        c.Ack = 3; // client has seq 1 and 2
        c.Data();
        h.Step();
        Assert.That(s.Out.Count, Is.EqualTo(1));
        Assert.That(s.Out[0].Seq, Is.EqualTo(3u));
        // An older ack never un-trims.
        c.Ack = 1;
        c.Data();
        h.Step();
        Assert.That(s.Out.Count, Is.EqualTo(1));
        Assert.That(s.PeerAck, Is.EqualTo(3u));
    }

    [Test]
    public void AChunkIsDueWhenNewAndAgainFiveTicksAfterTheSnapshotThatCarriedIt()
    {
        var c = new OutChunk { Sent = false };
        Assert.That(OutQueue.IsDue(c, 10), Is.True);
        c.Sent = true;
        c.SentTick = 10;
        for (uint t = 10; t < 10 + ProtocolConstants.ReliableResendTicks; t++)
            Assert.That(OutQueue.IsDue(c, t), Is.False, $"tick {t}");
        Assert.That(OutQueue.IsDue(c, 15), Is.True);
        Assert.That(OutQueue.IsDue(c, 40), Is.True);
    }

    [Test]
    public void FramesSplitIntoChunksOfWholeFramesAtMostRelMax()
    {
        // 100 INFO-sized frames of 24 bytes = 2,400 bytes -> two chunks.
        var frames = new List<byte>();
        for (var i = 0; i < 100; i++)
        {
            var payload = new byte[21];
            BinaryPrimitives.WriteUInt32LittleEndian(payload, (uint)i);
            payload[4] = 16;
            frames.AddRange(TestClient.Frame(Opcodes.Info, payload));
        }

        var bytes = frames.ToArray();
        var pool = new ChunkPool();
        var s = new Session(0, 1);
        Assert.That(ReliableChunks.Enqueue(s, bytes, pool), Is.True);
        Assert.That(s.Out.Count, Is.EqualTo(2));
        var total = 0;
        for (var i = 0; i < s.Out.Count; i++)
        {
            var chunk = s.Out[i];
            Assert.That(chunk.Length, Is.LessThanOrEqualTo(ProtocolConstants.ReliableGroupMaxBytes));
            Assert.That(chunk.Length % 24, Is.EqualTo(0));
            Assert.That(chunk.Seq, Is.EqualTo((uint)(i + 1)));
            Assert.That(chunk.Body.AsSpan(0, chunk.Length).ToArray(), Is.EqualTo(bytes.AsSpan(total, chunk.Length).ToArray()));
            total += chunk.Length;
        }

        Assert.That(total, Is.EqualTo(bytes.Length));
        Assert.That(s.Out.UnackedBytes, Is.EqualTo(bytes.Length));
    }

    [Test]
    public void BacklogPast512KbIsReported()
    {
        var pool = new ChunkPool();
        var s = new Session(0, 1);
        var frame = TestClient.Frame(Opcodes.Info, new byte[1296]); // 1,299 B: one full chunk each
        var ok = true;
        for (var i = 0; i < 600 && ok; i++)
            ok = ReliableChunks.Enqueue(s, frame, pool);
        Assert.That(ok, Is.False);
        Assert.That(s.Out.UnackedBytes, Is.GreaterThan(ProtocolConstants.MaxUnackedReliableBytes));
        s.Out.TrimBelow(s.SendNext, pool);
        Assert.That(s.Out.Count, Is.EqualTo(0));
        Assert.That(s.Out.UnackedBytes, Is.EqualTo(0));
    }

    [Test]
    public void AFullChunkRingReportsADrop()
    {
        var pool = new ChunkPool();
        var s = new Session(0, 1);
        var frame = TestClient.Frame(Opcodes.Reject, 3, 15);
        for (var i = 0; i < OutQueue.MaxChunks; i++)
            Assert.That(ReliableChunks.Enqueue(s, frame, pool), Is.True);
        Assert.That(ReliableChunks.Enqueue(s, frame, pool), Is.False);
        Assert.That(s.Out.Count, Is.EqualTo(OutQueue.MaxChunks));
        Assert.That(OutQueue.MaxChunks, Is.EqualTo(404));
    }

    [Test]
    public void OutQueueRingWrapsAndTrimsInOrder()
    {
        var pool = new ChunkPool();
        var q = new OutQueue();
        for (uint seq = 1; seq <= 1000; seq++)
        {
            q.Push(seq, new byte[] { (byte)seq }, pool);
            if (seq % 7 == 0)
                q.TrimBelow(seq - 2, pool);
        }

        Assert.That(q[0].Seq, Is.EqualTo(992u)); // last trim at seq 994 keeps >= 992
        for (var i = 0; i < q.Count; i++)
            Assert.That(q[i].Body[0], Is.EqualTo((byte)q[i].Seq));
        var allocated = pool.Allocated;
        q.Clear(pool);
        q.Push(51, new byte[] { 1 }, pool);
        Assert.That(pool.Allocated, Is.EqualTo(allocated));
    }
}
