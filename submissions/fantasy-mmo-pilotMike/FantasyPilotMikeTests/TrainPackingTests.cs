using System.Buffers.Binary;
using System.Net;
using System.Net.Sockets;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Net;
using FantasyPilotMike.Transport;

namespace FantasyPilotMikeTests;

/// <summary>
/// GSO trains: one contiguous buffer per port, equal 1,395-byte segments, reliable frames before
/// STATE, TICK_END last, and one sendmmsg entry per viewer chunk (46 segments max per message).
/// </summary>
public sealed class TrainPackingTests
{
    private bool _previousTrainSend;

    [SetUp]
    public void EnableTrains()
    {
        _previousTrainSend = FantasyPilotMike.Simulation.SnapshotPacker.TrainSend;
        FantasyPilotMike.Simulation.SnapshotPacker.TrainSend = true;
    }

    [TearDown]
    public void RestoreTrains() => FantasyPilotMike.Simulation.SnapshotPacker.TrainSend = _previousTrainSend;

    [Test]
    public void Train_IsContiguousEqualSegments_WithReliableStateAndTickEndInOrder()
    {
        var ctx = new WorldTestContext();
        uint tick = 0;
        ctx.Connect(40);
        ctx.Step(tick++);
        ctx.GameHello(40, "Obs");
        ctx.Step(tick++);
        ctx.Ack(40, ack: 2);
        ctx.Connect(41);
        ctx.Step(tick++);
        ctx.GameHello(41, "Tgt");
        ctx.Step(tick++);
        ctx.Ack(41, ack: 2);
        ctx.Step(tick++);
        Assert.That(ctx.World.TrySetPosition(40, 100f, 100f), Is.True);
        Assert.That(ctx.World.TrySetPosition(41, 9000f, 9000f), Is.True);
        ctx.Step(tick++);
        ctx.World.AckAllForBench(tick);
        ctx.Step(tick++);

        Assert.That(ctx.World.TrySetPosition(41, 120f, 100f), Is.True);
        var batches = ctx.Step(tick);
        var batch = batches.Single(b => b.Trains.Count > 0);
        var observerTrain = batch.Trains.Single(t => t.Endpoint.Port == 40_040);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(observerTrain.Segments, Is.GreaterThanOrEqualTo(1));
            Assert.That(observerTrain.Length, Is.GreaterThan((observerTrain.Segments - 1) * PortBatch.TrainSegmentBytes));
            Assert.That(observerTrain.Length, Is.LessThanOrEqualTo(observerTrain.Segments * PortBatch.TrainSegmentBytes));
            Assert.That(batch.Datagrams.Count, Is.EqualTo(batch.Trains.Sum(t => t.Segments)));
        }

        var frames = new List<(byte Opcode, byte[] Payload)>();
        for (var seg = 0; seg < observerTrain.Segments; seg++)
        {
            var offset = observerTrain.Offset + seg * PortBatch.TrainSegmentBytes;
            var length = seg == observerTrain.Segments - 1
                ? observerTrain.Length - seg * PortBatch.TrainSegmentBytes
                : PortBatch.TrainSegmentBytes;
            var span = batch.TrainBuffer.AsSpan(offset, length);
            Assert.That(
                Wire.TryParseDataHeader(span, out _, out _, out _, out _, out var headerSeg, out var headerNseg, out _, out _),
                Is.True);
            using (Assert.EnterMultipleScope())
            {
                Assert.That(headerSeg, Is.EqualTo((byte)seg));
                Assert.That(headerNseg, Is.EqualTo((byte)observerTrain.Segments));
            }

            frames.AddRange(FrameInspector.ExtractGameFrames(span));
        }

        using (Assert.EnterMultipleScope())
        {
            Assert.That(frames.Any(f => f.Opcode == Opcodes.Info), Is.True);
            Assert.That(frames.Any(f => f.Opcode == Opcodes.State), Is.True);
            Assert.That(
                frames.FindIndex(f => f.Opcode == Opcodes.Info),
                Is.LessThan(frames.FindIndex(f => f.Opcode == Opcodes.State)));
            Assert.That(frames[^1].Opcode, Is.EqualTo(Opcodes.TickEnd));
        }
    }

    [Test]
    public void Train_Over46Segments_SplitsAcrossGsoMessages_AndKeepsShortFinalSegment()
    {
        if (!OperatingSystem.IsLinux())
            return;

        using var source = BindLoopback();
        using var sink = BindLoopback();
        sink.ReceiveTimeout = 2000;
        var remote = (IPEndPoint)sink.LocalEndPoint!;

        const int segments = 47;
        var finalLength = 100;
        var totalLength = (segments - 1) * PortBatch.TrainSegmentBytes + finalLength;
        var batch = new PortBatch(0);
        var buffer = batch.EnsureTrainCapacity(totalLength);
        for (var i = 0; i < segments; i++)
        {
            var offset = i * PortBatch.TrainSegmentBytes;
            BinaryPrimitives.WriteInt32LittleEndian(buffer.AsSpan(offset), i);
        }

        batch.Trains.Add(new OutboundTrain(remote, 0, totalLength, segments, PortBatch.TrainSegmentBytes));
        batch.TrainLength = totalLength;

        var report = PortIo.Send(source, batch, new SendVectors());
        using (Assert.EnterMultipleScope())
        {
            Assert.That(report.Datagrams, Is.EqualTo(segments));
            Assert.That(report.Failures, Is.Zero);
            Assert.That(report.Syscalls, Is.GreaterThanOrEqualTo(1));
        }

        var vectors = new RecvVectors();
        var seen = 0;
        var lengths = new List<int>();
        var markers = new List<int>();
        while (seen < segments)
        {
            var count = PortIo.RecvMmsg(sink, vectors);
            Assert.That(count, Is.GreaterThan(0));
            for (var i = 0; i < count && seen < segments; i++)
            {
                var n = vectors.Lengths[i];
                var bytes = vectors.Buffer(i, n);
                lengths.Add(n);
                markers.Add(BinaryPrimitives.ReadInt32LittleEndian(bytes));
                seen++;
            }
        }

        using (Assert.EnterMultipleScope())
        {
            for (var i = 0; i < segments - 1; i++)
                Assert.That(lengths[i], Is.EqualTo(PortBatch.TrainSegmentBytes), $"segment {i}");
            Assert.That(lengths[^1], Is.EqualTo(finalLength));
            Assert.That(markers, Is.EqualTo(Enumerable.Range(0, segments).ToArray()));
        }
    }

    [Test]
    public void ProductionMode_SkipsSegmentViewsAndProbes_ButCountsTrains()
    {
        var ctx = new WorldTestContext();
        uint tick = 0;
        ctx.Connect(50);
        ctx.Connect(51);
        ctx.Step(tick++);
        ctx.GameHello(50, "Obs");
        ctx.GameHello(51, "Tgt");
        ctx.Step(tick++);
        ctx.Ack(50, ack: 2);
        ctx.Ack(51, ack: 2);
        ctx.Step(tick++);
        Assert.That(ctx.World.TrySetPosition(50, 5000f, 5000f), Is.True);
        Assert.That(ctx.World.TrySetPosition(51, 5010f, 5000f), Is.True);
        ctx.Step(tick++);
        ctx.World.AckAllForBench(tick);
        ctx.Step(tick++);

        ctx.World.CollectObserverProbes = false;
        ctx.World.MaterializeDatagrams = false;
        var batches = ctx.Step(tick);

        var totalDatagrams = 0;
        var totalBytes = 0L;
        var portDatagrams = 0;
        var portBytes = 0L;
        for (var port = 0; port < batches.Length; port++)
        {
            var batch = batches[port];
            if (batch.Trains.Count > 0)
                Assert.That(batch.Datagrams, Is.Empty, $"port {port} materialized segment views");
            foreach (var train in batch.Trains)
            {
                totalDatagrams += train.Segments;
                totalBytes += train.Length;
            }

            portDatagrams += ctx.World.PortDatagrams[port];
            portBytes += ctx.World.PortBytes[port];
        }

        using (Assert.EnterMultipleScope())
        {
            Assert.That(totalDatagrams, Is.GreaterThan(0));
            Assert.That(portDatagrams, Is.EqualTo(totalDatagrams));
            Assert.That(portBytes, Is.EqualTo(totalBytes));
            Assert.That(ctx.World.LastStep.VisiblePairs, Is.GreaterThan(0));
            Assert.That(ctx.World.LastStep.StateRecords, Is.GreaterThan(0));
            Assert.That(ctx.World.LastStep.VisHotCount, Is.Zero);
            Assert.That(ctx.World.LastStep.BytesHotCount, Is.Zero);
        }
    }

    private static Socket BindLoopback()
    {
        var socket = new Socket(AddressFamily.InterNetwork, SocketType.Dgram, ProtocolType.Udp);
        socket.Bind(new IPEndPoint(IPAddress.Loopback, 0));
        return socket;
    }
}
