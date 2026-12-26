using System.Net;
using System.Net.Sockets;
using ChristmasKrampus.Simulation;
using ChristmasKrampus.Transport;

namespace ChristmasKrampusTests;

/// <summary>GSO train send (adapted PortIo.SendTrainMmsg) and the small math tables copied with it.</summary>
public sealed class PortIoTrainTests
{
    [Test]
    public void SendTrainMmsg_TwoTrains_ArriveAsIntactSegments()
    {
        if (!OperatingSystem.IsLinux())
            Assert.Ignore("Linux only");

        using var server = new Socket(AddressFamily.InterNetwork, SocketType.Dgram, ProtocolType.Udp);
        server.Bind(new IPEndPoint(IPAddress.Loopback, 0));
        using var a = Bind();
        using var b = Bind();
        var ea = (IPEndPoint)a.LocalEndPoint!;
        var eb = (IPEndPoint)b.LocalEndPoint!;
        const int seg = PortIo.TrainSegmentBytes;
        // a: 3 segments (last 500 B); b: 1 segment of 700 B.
        var lenA = 2 * seg + 500;
        var lenB = 700;
        var buffer = new byte[lenA + lenB];
        for (var i = 0; i < buffer.Length; i++)
            buffer[i] = (byte)(i * 7 + 3);
        var trains = new[]
        {
            new OutboundTrain(ea, 0, lenA, 3, seg),
            new OutboundTrain(eb, lenA, lenB, 1, seg),
        };

        var report = PortIo.SendTrainMmsg((int)server.Handle, buffer, trains, new SendVectors());
        Assert.That(report.Failures, Is.Zero);
        Assert.That(report.Datagrams, Is.EqualTo(4));

        var gotA = Drain(a, 3);
        var gotB = Drain(b, 1);
        Assert.That(gotA.Select(d => d.Length).Order(), Is.EqualTo(new[] { 500, seg, seg }));
        Assert.That(gotB.Single(), Is.EqualTo(buffer.AsSpan(lenA, lenB).ToArray()));
        var wantA = new[] { buffer[..seg], buffer[seg..(2 * seg)], buffer[(2 * seg)..lenA] };
        static string Key(byte[] d) => Convert.ToHexString(d);
        Assert.That(gotA.Select(Key).Order(), Is.EqualTo(wantA.Select(Key).Order()));
    }

    [Test]
    public void SplitMix64_SeedZero_MatchesReferenceVector()
    {
        var rng = new SplitMix64(0);
        Assert.That(rng.NextU64(), Is.EqualTo(0xE220A8397B1DCDAFUL));
    }

    [Test]
    public void UseTable_RollBoundaries()
    {
        using (Assert.EnterMultipleScope())
        {
            Assert.That(UseTable.Roll(0.0), Is.Zero);
            Assert.That(UseTable.Roll(0.5999), Is.Zero);
            Assert.That(UseTable.Roll(0.6), Is.EqualTo(1));
            Assert.That(UseTable.Roll(0.9999), Is.EqualTo(5));
            Assert.That(UseTable.Reward(5), Is.EqualTo(10_000ul));
        }
    }

    private static Socket Bind()
    {
        var s = new Socket(AddressFamily.InterNetwork, SocketType.Dgram, ProtocolType.Udp);
        s.Bind(new IPEndPoint(IPAddress.Loopback, 0));
        s.ReceiveTimeout = 1000;
        return s;
    }

    private static List<byte[]> Drain(Socket s, int max)
    {
        var list = new List<byte[]>();
        var buf = new byte[4096];
        try
        {
            while (list.Count < max)
            {
                var n = s.Receive(buf);
                list.Add(buf.AsSpan(0, n).ToArray());
            }
        }
        catch (SocketException)
        {
        }

        return list;
    }
}
