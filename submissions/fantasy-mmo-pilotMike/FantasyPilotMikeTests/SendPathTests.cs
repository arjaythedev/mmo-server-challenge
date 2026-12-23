using System.Buffers.Binary;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Threading.Channels;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Net;
using FantasyPilotMike.Transport;

namespace FantasyPilotMikeTests;

public class SendPathTests
{
    [Test]
    public void EndpointId_SameSocketAddress_MatchesWithoutAllocating()
    {
        var endpoint = new IPEndPoint(IPAddress.Parse("203.0.113.8"), 4242);
        var first = EndpointId.From(endpoint);
        for (var i = 0; i < 8; i++)
            _ = EndpointId.From(endpoint);

        var before = GC.GetAllocatedBytesForCurrentThread();
        for (var i = 0; i < 1000; i++)
        {
            var again = EndpointId.From(endpoint);
            if (!again.Equals(first) || again.Port != 4242)
                Assert.Fail("endpoint id drifted");
        }

        var allocated = GC.GetAllocatedBytesForCurrentThread() - before;
        Assert.That(allocated, Is.Zero);
    }

    [Test]
    public void EndpointId_DifferentPort_DoesNotMatch()
    {
        var left = EndpointId.From(new IPEndPoint(IPAddress.Loopback, 1));
        var right = EndpointId.From(new IPEndPoint(IPAddress.Loopback, 2));
        Assert.That(left.Equals(right), Is.False);
    }

    [Test]
    public void FrameReader_TwoMoveFrames_ReadsBothAndRejectsZeroLength()
    {
        Span<byte> body = stackalloc byte[30];
        WriteMoveFrame(body, 0, 3);
        WriteMoveFrame(body, 15, 4);
        var reader = new Wire.FrameReader(body[..30]);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(reader.MoveNext(), Is.True);
            Assert.That(reader.Opcode, Is.EqualTo(Opcodes.Move));
            Assert.That(BinaryPrimitives.ReadUInt32LittleEndian(reader.Payload), Is.EqualTo(3u));
        }

        Assert.That(reader.MoveNext(), Is.True);
        Assert.That(BinaryPrimitives.ReadUInt32LittleEndian(reader.Payload), Is.EqualTo(4u));
        Assert.That(reader.MoveNext(), Is.False);
        Assert.That(reader.StoppedClean, Is.True);

        Span<byte> zero = stackalloc byte[2];
        Assert.That(Wire.ForEachFrame(zero, (_, _) => true), Is.False);
    }

    [Test]
    public void IngressRouter_MoveDatagram_WritesLanesWithoutAllocating()
    {
        using var server = BindLoopback();
        using var client = BindLoopback();
        var moves = PortChannels.CreateLane<MoveInput>(128);
        var reliable = PortChannels.CreateLane<ReliableInput>(128);
        var jar = new CookieJar();
        var router = new IngressRouter(0, jar, moves.Writer, reliable.Writer, new LaneStats());
        var endpoint = (IPEndPoint)client.LocalEndPoint!;
        var id = EndpointId.From(endpoint);
        var sessionId = Connect(router, jar, id, endpoint, server, client);

        Span<byte> packet = stackalloc byte[64];
        var length = PackMove(packet, sessionId, moveSeq: 9, dx: 1f, dy: 0f);
        var copy = packet[..length].ToArray();
        Assert.That(router.Handle(copy, id, null, server), Is.True);
        Drain(reliable);
        Drain(moves);

        for (var i = 0; i < 4; i++)
            Assert.That(router.Handle(copy, id, null, server), Is.True);
        Drain(reliable);
        Drain(moves);

        var before = GC.GetAllocatedBytesForCurrentThread();
        var ok = true;
        for (var i = 0; i < 32; i++)
            ok &= router.Handle(copy, id, null, server);
        var allocated = GC.GetAllocatedBytesForCurrentThread() - before;
        using (Assert.EnterMultipleScope())
        {
            Assert.That(ok, Is.True);

            Assert.That(allocated, Is.Zero);
            Assert.That(moves.Reader.TryRead(out var move), Is.True);
            Assert.That(move.Seq, Is.EqualTo(9u));
            Assert.That(move.Dx, Is.EqualTo(1f));
            Assert.That(reliable.Reader.TryRead(out var ack), Is.True);
            Assert.That(ack.Kind, Is.EqualTo(ReliableKind.Ack));
            Assert.That(reliable.Reader.TryRead(out var advance), Is.True);
            Assert.That(advance.Kind, Is.EqualTo(ReliableKind.RecvAdvance));
        }

    }

    [Test]
    public void IngressRouter_FullReliableLane_Pauses()
    {
        using var server = BindLoopback();
        using var client = BindLoopback();
        var moves = Create<MoveInput>(8);
        // Wait, not the live DropWrite mode: DropWrite's TryWrite returns true and drops.
        // This fixture checks the router stops when the writer actually refuses.
        var reliable = Channel.CreateBounded<ReliableInput>(new BoundedChannelOptions(1)
        {
            SingleReader = true,
            SingleWriter = true,
            FullMode = BoundedChannelFullMode.Wait,
        });
        var jar = new CookieJar();
        var router = new IngressRouter(0, jar, moves.Writer, reliable.Writer, new LaneStats());
        var endpoint = (IPEndPoint)client.LocalEndPoint!;
        var id = EndpointId.From(endpoint);
        var sessionId = Connect(router, jar, id, endpoint, server, client);

        Span<byte> packet = stackalloc byte[64];
        var length = PackMove(packet, sessionId, moveSeq: 1, dx: 0f, dy: 1f);
        var copy = packet[..length].ToArray();

        using (Assert.EnterMultipleScope())
        {
            Assert.That(router.Handle(copy, id, null, server), Is.False);
            Assert.That(router.Paused, Is.True);
        }


        router.Resume();
        Assert.That(router.Paused, Is.False);
    }

    [Test]
    public void IngressResume_Epoch_ResumesPausedRouterAndKeepsQueuedReliable()
    {
        using var server = BindLoopback();
        using var client = BindLoopback();
        var moves = Create<MoveInput>(8);
        var reliable = Channel.CreateBounded<ReliableInput>(new BoundedChannelOptions(3)
        {
            SingleReader = true,
            SingleWriter = true,
            FullMode = BoundedChannelFullMode.Wait,
        });
        var jar = new CookieJar();
        var router = new IngressRouter(0, jar, moves.Writer, reliable.Writer, new LaneStats());
        var endpoint = (IPEndPoint)client.LocalEndPoint!;
        var id = EndpointId.From(endpoint);
        var sessionId = Connect(router, jar, id, endpoint, server, client);

        Span<byte> packet = stackalloc byte[64];
        var length = PackMove(packet, sessionId, moveSeq: 1, dx: 0f, dy: 1f);
        var copy = packet[..length].ToArray();

        using (Assert.EnterMultipleScope())
        {
            Assert.That(router.Handle(copy, id, null, server), Is.False);
            Assert.That(router.Paused, Is.True);
        }

        IngressResume.Advance();
        using (Assert.EnterMultipleScope())
        {
            Assert.That(router.Paused, Is.False);
            Assert.That(reliable.Reader.TryRead(out var connect), Is.True);
            Assert.That(connect.Kind, Is.EqualTo(ReliableKind.Connect));
            Assert.That(reliable.Reader.TryRead(out var ack), Is.True);
            Assert.That(ack.Kind, Is.EqualTo(ReliableKind.Ack));
            Assert.That(reliable.Reader.TryRead(out var advance), Is.True);
            Assert.That(advance.Kind, Is.EqualTo(ReliableKind.RecvAdvance));
            Assert.That(router.Handle(copy, id, null, server), Is.True);
            Assert.That(reliable.Reader.TryRead(out var ack2), Is.True);
            Assert.That(ack2.Kind, Is.EqualTo(ReliableKind.Ack));
            Assert.That(reliable.Reader.TryRead(out var advance2), Is.True);
            Assert.That(advance2.Kind, Is.EqualTo(ReliableKind.RecvAdvance));
            Assert.That(reliable.Reader.TryRead(out var commit), Is.True);
            Assert.That(commit.Kind, Is.EqualTo(ReliableKind.ChunkCommit));
        }
    }

    [Test]
    public void PortIo_Send_DeliversDatagramsAndDoesNotAllocate()
    {
        using var source = BindLoopback();
        using var sink = BindLoopback();
        sink.ReceiveTimeout = 1000;
        var remote = (IPEndPoint)sink.LocalEndPoint!;
        var batch = new PortBatch(0);
        for (var i = 0; i < 3; i++)
        {
            var (buffer, pinned) = batch.TakeSlot();
            buffer[0] = (byte)(10 + i);
            buffer[1] = 0x5A;
            batch.Datagrams.Add(new OutboundDatagram(remote, buffer, 32, pinned: pinned));
        }

        var vectors = new SendVectors();
        vectors.Ensure(3);
        var warmup = PortIo.Send(source, batch, vectors);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(warmup.Datagrams, Is.EqualTo(3));
            Assert.That(warmup.Failures, Is.Zero);
        }

        Drain(sink, 3);

        var before = GC.GetAllocatedBytesForCurrentThread();
        var report = PortIo.Send(source, batch, vectors);
        var allocated = GC.GetAllocatedBytesForCurrentThread() - before;

        using (Assert.EnterMultipleScope())
        {
            Assert.That(report.Failures, Is.Zero);
            Assert.That(report.Datagrams, Is.EqualTo(3));
            Assert.That(report.Syscalls, Is.EqualTo(OperatingSystem.IsLinux() ? 1 : 3));
            Assert.That(allocated, Is.EqualTo(0));
        }


        var received = new byte[64];
        var addr = new byte[128];
        for (var i = 0; i < 3; i++)
        {
            var n = PortIo.RecvFrom(sink, received, addr, out var id);
            using (Assert.EnterMultipleScope())
            {
                Assert.That(n, Is.EqualTo(32), $"datagram {i}");
                Assert.That(received[0], Is.EqualTo((byte)(10 + i)));
                Assert.That(received[1], Is.EqualTo(0x5A));
                Assert.That(id.Port, Is.EqualTo(((IPEndPoint)source.LocalEndPoint!).Port));
            }

        }
    }

    [Test]
    public void PortIo_RecvMmsg_ReceivesBatchWithLengthsAndIds()
    {
        if (!OperatingSystem.IsLinux())
            return;

        using var source = BindLoopback();
        using var sink = BindLoopback();
        sink.ReceiveTimeout = 1000;
        var remote = (IPEndPoint)sink.LocalEndPoint!;

        const int sent = 5;
        var batch = new PortBatch(0);
        for (var i = 0; i < sent; i++)
        {
            var (buffer, pinned) = batch.TakeSlot();
            buffer[0] = (byte)(20 + i);
            buffer[1] = 0x7E;
            buffer[2] = (byte)i;
            batch.Datagrams.Add(new OutboundDatagram(remote, buffer, 36 - i, pinned: pinned)); // descending: GSO keeps this order
        }

        var send = PortIo.Send(source, batch, new SendVectors());
        Assert.That(send.Datagrams, Is.EqualTo(sent));

        var vectors = new RecvVectors();
        var sourcePort = ((IPEndPoint)source.LocalEndPoint!).Port;
        var seen = 0;
        var lengths = new List<int>();
        var firsts = new List<byte>();
        while (seen < sent)
        {
            var count = PortIo.RecvMmsg(sink, vectors);
            Assert.That(count, Is.GreaterThan(0));
            for (var i = 0; i < count && seen < sent; i++)
            {
                var n = vectors.Lengths[i];
                var bytes = vectors.Buffer(i, n);
                using (Assert.EnterMultipleScope())
                {
                    Assert.That(bytes[1], Is.EqualTo((byte)0x7E));
                    Assert.That(bytes[2], Is.EqualTo((byte)seen));
                    Assert.That(vectors.Ids[i].Port, Is.EqualTo(sourcePort));
                }

                lengths.Add(n);
                firsts.Add(bytes[0]);
                seen++;
            }
        }

        Assert.That(lengths, Is.EqualTo(new[] { 36, 35, 34, 33, 32 }));
        Assert.That(firsts, Is.EqualTo(new byte[] { 20, 21, 22, 23, 24 }));
    }

    [Test]
    public void PortIo_RecvMmsg_PartialBatchReturnsPromptly()
    {
        if (!OperatingSystem.IsLinux())
            return;

        using var source = BindLoopback();
        using var sink = BindLoopback();
        // Three seconds is the fallback timeout: the old blocking recvmmsg (no
        // MSG_WAITFORONE) waited for the whole 64-datagram batch or this timeout.
        sink.ReceiveTimeout = 3000;
        var remote = (IPEndPoint)sink.LocalEndPoint!;

        var sent = source.SendTo(new byte[] { 0x33, 0x7E }, remote);
        Assert.That(sent, Is.EqualTo(2));

        var vectors = new RecvVectors();
        var started = System.Diagnostics.Stopwatch.GetTimestamp();
        var count = PortIo.RecvMmsg(sink, vectors);
        var elapsedMs = (System.Diagnostics.Stopwatch.GetTimestamp() - started) * 1000.0
            / System.Diagnostics.Stopwatch.Frequency;

        using (Assert.EnterMultipleScope())
        {
            Assert.That(count, Is.EqualTo(1));
            Assert.That(vectors.Lengths[0], Is.EqualTo(2));
            Assert.That(vectors.Buffer(0, 2)[0], Is.EqualTo((byte)0x33));
            Assert.That(elapsedMs, Is.LessThan(1000.0), $"RecvMmsg waited {elapsedMs:F0} ms for one datagram");
        }
    }

    [Test]
    public void PortBatch_TakeSlot_ReturnsAddressOfItsOwnBuffer()
    {
        var batch = new PortBatch(0);
        var (first, firstAddress) = batch.TakeSlot();
        var (second, secondAddress) = batch.TakeSlot();
        first[0] = 0xA5;
        second[0] = 0x5A;

        var probe = new byte[1];
        Marshal.Copy(firstAddress, probe, 0, 1);
        var firstByte = probe[0];
        Marshal.Copy(secondAddress, probe, 0, 1);
        var secondByte = probe[0];

        using (Assert.EnterMultipleScope())
        {
            Assert.That(firstAddress, Is.Not.EqualTo(IntPtr.Zero));
            Assert.That(secondAddress, Is.Not.EqualTo(IntPtr.Zero));
            Assert.That(secondAddress, Is.Not.EqualTo(firstAddress));
            Assert.That(firstByte, Is.EqualTo(0xA5));
            Assert.That(secondByte, Is.EqualTo(0x5A));
        }
    }

    [Test]
    public void PortBatch_Clear_ReusesSlotsAtTheSameAddress()
    {
        var batch = new PortBatch(0);
        var (first, firstAddress) = batch.TakeSlot();

        batch.Clear();
        var (reused, reusedAddress) = batch.TakeSlot();

        using (Assert.EnterMultipleScope())
        {
            Assert.That(reused, Is.SameAs(first));
            Assert.That(reusedAddress, Is.EqualTo(firstAddress));
        }
    }

    [Test]
    public void WorldStep_RecordsInterestAndPackTicks()
    {
        var ctx = new WorldTestContext();
        for (uint id = 1; id <= 4; id++)
        {
            ctx.Connect(id);
            ctx.GameHello(id, "p" + id);
        }

        ctx.World.Step(1);
        ctx.World.Step(2);

        using (Assert.EnterMultipleScope())
        {
            Assert.That(ctx.World.LastStep.InterestTicks, Is.GreaterThan(0));
            Assert.That(ctx.World.LastStep.PackTicks, Is.GreaterThan(0));
            Assert.That(ctx.World.LastStep.DrainTicks, Is.GreaterThanOrEqualTo(0));
            Assert.That(ctx.World.LastStep.GridTicks, Is.GreaterThan(0));
        }

    }

    private static uint Connect(
        IngressRouter router,
        CookieJar jar,
        EndpointId id,
        IPEndPoint endpoint,
        Socket server,
        Socket client)
    {
        var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        const ulong nonce = 11;
        var cookie = jar.Cookie(endpoint, nonce, jar.Epoch(now));
        Span<byte> connect = stackalloc byte[Opcodes.ConnectBytes];
        connect[0] = Opcodes.UdpConnect;
        BinaryPrimitives.WriteUInt64LittleEndian(connect.Slice(1), nonce);
        BinaryPrimitives.WriteUInt64LittleEndian(connect.Slice(9), cookie);
        Assert.That(router.Handle(connect, id, endpoint, server), Is.True);

        Span<byte> accept = stackalloc byte[Opcodes.AcceptBytes];
        var remote = (EndPoint)new IPEndPoint(IPAddress.Any, 0);
        var n = client.ReceiveFrom(accept, ref remote);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(n, Is.EqualTo(Opcodes.AcceptBytes));
            Assert.That(accept[0], Is.EqualTo(Opcodes.UdpAccept));
        }

        return BinaryPrimitives.ReadUInt32LittleEndian(accept.Slice(9));
    }

    private static Socket BindLoopback()
    {
        var socket = new Socket(AddressFamily.InterNetwork, SocketType.Dgram, ProtocolType.Udp);
        socket.Bind(new IPEndPoint(IPAddress.Loopback, 0));
        return socket;
    }

    private static Channel<T> Create<T>(int capacity) =>
        Channel.CreateBounded<T>(new BoundedChannelOptions(capacity)
        {
            SingleReader = true,
            SingleWriter = true,
            FullMode = BoundedChannelFullMode.DropWrite,
        });

    private static void WriteMoveFrame(Span<byte> dest, int at, uint seq)
    {
        dest[at] = 13;
        dest[at + 1] = 0;
        dest[at + 2] = Opcodes.Move;
        BinaryPrimitives.WriteUInt32LittleEndian(dest.Slice(at + 3), seq);
        BinaryPrimitives.WriteSingleLittleEndian(dest.Slice(at + 7), 1f);
        BinaryPrimitives.WriteSingleLittleEndian(dest.Slice(at + 11), 0f);
    }

    private static int PackMove(Span<byte> dest, uint sessionId, uint moveSeq, float dx, float dy)
    {
        Span<byte> body = stackalloc byte[15];
        body[0] = 13;
        body[1] = 0;
        body[2] = Opcodes.Move;
        BinaryPrimitives.WriteUInt32LittleEndian(body.Slice(3), moveSeq);
        BinaryPrimitives.WriteSingleLittleEndian(body.Slice(7), dx);
        BinaryPrimitives.WriteSingleLittleEndian(body.Slice(11), dy);
        return Wire.PackData(
            dest,
            sessionId,
            ack: 0,
            tick: 1,
            relNext: 1,
            seg: 0,
            nseg: 1,
            reliableSeq: 1,
            body,
            ReadOnlySpan<byte>.Empty);
    }

    private static void Drain<T>(Channel<T> channel)
    {
        while (channel.Reader.TryRead(out _))
        {
        }
    }

    private static void Drain(Socket socket, int count)
    {
        var buffer = new byte[64];
        EndPoint remote = new IPEndPoint(IPAddress.Any, 0);
        for (var i = 0; i < count; i++)
            socket.ReceiveFrom(buffer, ref remote);
    }
}
