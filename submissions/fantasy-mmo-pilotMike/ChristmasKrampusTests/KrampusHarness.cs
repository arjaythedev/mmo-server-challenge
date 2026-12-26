using System.Buffers.Binary;
using ChristmasKrampus.Contracts;
using ChristmasKrampus.Net;
using ChristmasKrampus.Runtime;
using ChristmasKrampus.Simulation;
using ChristmasKrampus.Terrain;
using ChristmasKrampus.Transport;

namespace ChristmasKrampusTests;

/// <summary>In-memory <see cref="PacketIo"/>: tests queue inbound datagrams per port and read what the server sent.</summary>
internal sealed class TestIo : PacketIo
{
    public readonly Queue<(EndpointId From, byte[] Bytes)>[] Inbound =
        Enumerable.Range(0, ProtocolConstants.PortCount).Select(_ => new Queue<(EndpointId, byte[])>()).ToArray();

    public readonly List<(int Port, EndpointId To, byte[] Bytes)> Sent = new();

    internal override int Receive(int port, RecvVectors vectors)
    {
        var q = Inbound[port];
        var n = 0;
        while (n < RecvVectors.Batch && q.TryDequeue(out var item))
        {
            item.Bytes.CopyTo(vectors.Buffers.AsSpan(n * RecvVectors.DatagramBytes));
            vectors.Lengths[n] = item.Bytes.Length;
            vectors.Ids[n] = item.From;
            n++;
        }

        return n;
    }

    internal override bool SendRaw(int port, in EndpointId to, ReadOnlySpan<byte> datagram)
    {
        lock (Sent)
            Sent.Add((port, to, datagram.ToArray()));
        return true;
    }

    /// <summary>Every segment of every train, as the datagram the kernel would emit (GSO split).</summary>
    public readonly List<(int Port, EndpointId To, byte[] Bytes)> Datagrams = new();

    internal override SendCounts SendTrains(int port, byte[] buffer, ReadOnlySpan<Train> trains)
    {
        var n = 0;
        foreach (var t in trains)
        {
            for (var i = 0; i < t.Segments; i++)
            {
                var off = t.Offset + i * PortIo.TrainSegmentBytes;
                var len = i == t.Segments - 1 ? t.Length - i * PortIo.TrainSegmentBytes : PortIo.TrainSegmentBytes;
                lock (Datagrams) // workers send concurrently in threaded tests
                    Datagrams.Add((port, t.To, buffer.AsSpan(off, len).ToArray()));
                n++;
            }
        }

        return new SendCounts { Datagrams = n };
    }
}

/// <summary>One simulated client: drives the UDP handshake and DATA bodies through the real ingress.</summary>
internal sealed class TestClient
{
    private readonly KrampusHarness _h;

    public TestClient(KrampusHarness h, int port, EndpointId endpoint, ulong nonce)
    {
        _h = h;
        Port = port;
        Endpoint = endpoint;
        Nonce = nonce;
    }

    public int Port { get; }
    public EndpointId Endpoint { get; }
    public ulong Nonce { get; }
    public uint SessionId { get; set; }
    public uint NextSeq { get; set; } = 1;
    /// <summary>Next reliable seq we expect from the server (our ack).</summary>
    public uint Ack { get; set; } = 1;

    public void Raw(byte[] bytes) => _h.Io.Inbound[Port].Enqueue((Endpoint, bytes));

    public void UdpHello()
    {
        var d = new byte[Opcodes.HelloMinBytes];
        d[0] = Opcodes.UdpHello;
        BinaryPrimitives.WriteUInt64LittleEndian(d.AsSpan(1), Nonce);
        Raw(d);
    }

    public void UdpConnect(ulong cookie)
    {
        var d = new byte[Opcodes.ConnectBytes];
        d[0] = Opcodes.UdpConnect;
        BinaryPrimitives.WriteUInt64LittleEndian(d.AsSpan(1), Nonce);
        BinaryPrimitives.WriteUInt64LittleEndian(d.AsSpan(9), cookie);
        Raw(d);
    }

    public void Bye()
    {
        var d = new byte[Opcodes.ByeBytes];
        d[0] = Opcodes.UdpBye;
        BinaryPrimitives.WriteUInt32LittleEndian(d.AsSpan(1), SessionId);
        Raw(d);
    }

    /// <summary>Send one DATA datagram with the given reliable bodies (seq, frames).</summary>
    public void Data(params (uint Seq, byte[] Body)[] bodies)
    {
        var d = new List<byte>();
        var hdr = new byte[ProtocolConstants.DataHeaderBytes];
        Wire.WriteDataHeader(hdr, SessionId, Ack, 0, NextSeq, 0, 1, (ushort)bodies.Length);
        d.AddRange(hdr);
        foreach (var (seq, body) in bodies)
        {
            var rh = new byte[6];
            BinaryPrimitives.WriteUInt32LittleEndian(rh, seq);
            BinaryPrimitives.WriteUInt16LittleEndian(rh.AsSpan(4), (ushort)body.Length);
            d.AddRange(rh);
            d.AddRange(body);
        }

        Raw(d.ToArray());
    }

    /// <summary>Send frames as the next reliable body.</summary>
    public uint Send(byte[] frames)
    {
        var seq = NextSeq++;
        Data((seq, frames));
        return seq;
    }

    public static byte[] Frame(byte op, params byte[] payload)
    {
        var f = new byte[3 + payload.Length];
        BinaryPrimitives.WriteUInt16LittleEndian(f, (ushort)(1 + payload.Length));
        f[2] = op;
        payload.CopyTo(f, 3);
        return f;
    }

    public static byte[] HelloFrame(string name)
    {
        var n = System.Text.Encoding.UTF8.GetBytes(name);
        var p = new byte[1 + n.Length];
        p[0] = (byte)n.Length;
        n.CopyTo(p, 1);
        return Frame(Opcodes.Hello, p);
    }

    public static byte[] MoveFrame(uint seq, float dx, float dy)
    {
        var p = new byte[12];
        BinaryPrimitives.WriteUInt32LittleEndian(p, seq);
        BinaryPrimitives.WriteSingleLittleEndian(p.AsSpan(4), dx);
        BinaryPrimitives.WriteSingleLittleEndian(p.AsSpan(8), dy);
        return Frame(Opcodes.Move, p);
    }

    public static byte[] UseFrame(uint seq)
    {
        var p = new byte[4];
        BinaryPrimitives.WriteUInt32LittleEndian(p, seq);
        return Frame(Opcodes.Use, p);
    }

    public static byte[] LayerFrame(uint seq, byte layer)
    {
        var p = new byte[5];
        BinaryPrimitives.WriteUInt32LittleEndian(p, seq);
        p[4] = layer;
        return Frame(Opcodes.Layer, p);
    }

    public static byte[] TeleportFrame() => Frame(Opcodes.Teleport);

    public static byte[] CastFrame(short aim)
    {
        var p = new byte[2];
        BinaryPrimitives.WriteInt16LittleEndian(p, aim);
        return Frame(Opcodes.Cast, p);
    }
}

/// <summary>A one-worker (or N-worker, serial) server driven tick by tick on the test thread.</summary>
internal sealed class KrampusHarness
{
    public KrampusHarness(ulong seed = 1, TerrainMap? terrain = null, int workers = 1, float keepRadius = 155f, int cap = 4096,
        bool threaded = false)
    {
        Threaded = threaded;
        Io = new TestIo();
        Cookies = new CookieJar(new byte[32], DateTimeOffset.UtcNow.ToUnixTimeSeconds());
        var config = new KrampusConfig { HotspotSeed = seed, Workers = workers, Pin = false, KeepRadius = keepRadius, SlotCap = cap };
        World = new World(config, terrain, Io, Cookies);
        Team = new Team(World, workers);
    }

    public TestIo Io { get; }
    public CookieJar Cookies { get; }
    public World World { get; }
    public Team Team { get; }
    public uint Tick { get; private set; }

    /// <summary>Run each tick on N real threads with the real barriers (<see cref="Team.RunTickThreaded"/>).</summary>
    public bool Threaded { get; }

    /// <summary>Run tick <see cref="Tick"/> and advance. Returns what was sent during it.</summary>
    public List<(int Port, EndpointId To, byte[] Bytes)> Step()
    {
        Io.Sent.Clear();
        Io.Datagrams.Clear();
        if (Threaded)
            Team.RunTickThreaded(Tick);
        else
            Team.RunTickSerial(Tick);
        Tick++;
        return Io.Sent.Concat(Io.Datagrams).ToList();
    }

    public List<(int Port, EndpointId To, byte[] Bytes)> StepTo(uint tick)
    {
        var all = new List<(int, EndpointId, byte[])>();
        while (Tick <= tick)
            all.AddRange(Step());
        return all;
    }

    public static EndpointId Ep(int n) => new(0x7F000001u, 40_000 + n);

    /// <summary>Full UDP handshake for a new client (two ticks). The client is connected, not welcomed.</summary>
    public TestClient Connect(int n, int port = 0, ulong? nonce = null)
    {
        var c = new TestClient(this, port, Ep(n), nonce ?? (ulong)(1000 + n));
        c.UdpHello();
        var challenge = Step().Single(s => s.To.Equals(c.Endpoint) && s.Bytes[0] == Opcodes.UdpChallenge);
        c.UdpConnect(BinaryPrimitives.ReadUInt64LittleEndian(challenge.Bytes.AsSpan(9)));
        var accept = Step().Single(s => s.To.Equals(c.Endpoint) && s.Bytes[0] == Opcodes.UdpAccept);
        c.SessionId = BinaryPrimitives.ReadUInt32LittleEndian(accept.Bytes.AsSpan(9));
        return c;
    }

    /// <summary>Find the slot of a client by session id.</summary>
    public int SlotOf(TestClient c)
    {
        for (var i = 0; i < World.Sessions.Length; i++)
        {
            var s = World.Sessions[i];
            if (s is not null && s.SessionId == c.SessionId && World.Players.State[i] != SlotState.Free)
                return i;
        }

        return -1;
    }
}
