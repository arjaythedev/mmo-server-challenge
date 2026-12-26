using System.Net;
using System.Net.Sockets;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using FantasyPilotMike.Transport;

namespace FantasyPilotMikeTests;

public class GsoSendTests
{
    [Test]
    public void Send_MixedRuns_ArrivesAsSeparateIntactDatagrams()
    {
        if (!OperatingSystem.IsLinux())
            Assert.Ignore("Linux only");

        using var server = new Socket(AddressFamily.InterNetwork, SocketType.Dgram, ProtocolType.Udp);
        server.Bind(new IPEndPoint(IPAddress.Loopback, 0));
        using var a = Bind();
        using var b = Bind();
        var ea = (IPEndPoint)a.LocalEndPoint!;
        var eb = (IPEndPoint)b.LocalEndPoint!;

        // a: 300,1400,1400,900 then (after b) 1400,700; b: 1000,1200.
        var plan = new (IPEndPoint To, int Len)[]
        {
            (ea, 300), (ea, 1400), (ea, 1400), (ea, 900), (eb, 1000), (eb, 1200), (ea, 1400), (ea, 700),
        };
        var batch = new PortBatch(0);
        var expected = new List<(IPEndPoint To, byte[] Data)>();
        for (var i = 0; i < plan.Length; i++)
        {
            var (buf, pinned) = batch.TakeSlot();
            for (var j = 0; j < plan[i].Len; j++)
                buf[j] = (byte)(i * 31 + j);
            batch.Datagrams.Add(new OutboundDatagram(plan[i].To, buf, plan[i].Len, pinned));
            expected.Add((plan[i].To, buf.AsSpan(0, plan[i].Len).ToArray()));
        }

        var report = PortIo.Send(server, batch, new SendVectors());
        Assert.That(report.Failures, Is.Zero);
        Assert.That(report.Datagrams, Is.EqualTo(plan.Length));
        Assert.That(PortIo.GsoEnabled, Is.True, "kernel rejected UDP_SEGMENT");

        var gotA = Drain(a, 6);
        var gotB = Drain(b, 2);
        var wantA = expected.Where(e => e.To.Equals(ea)).Select(e => e.Data).ToList();
        var wantB = expected.Where(e => e.To.Equals(eb)).Select(e => e.Data).ToList();
        Assert.That(gotA.Count, Is.EqualTo(wantA.Count));
        Assert.That(gotB.Count, Is.EqualTo(wantB.Count));
        // GSO sends the longest first, so arrival order within a destination is not the batch order.
        static string Key(byte[] d) => d.Length + ":" + Convert.ToHexString(d);
        Assert.That(gotA.Select(Key).Order().ToList(), Is.EqualTo(wantA.Select(Key).Order().ToList()));
        Assert.That(gotB.Select(Key).Order().ToList(), Is.EqualTo(wantB.Select(Key).Order().ToList()));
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
