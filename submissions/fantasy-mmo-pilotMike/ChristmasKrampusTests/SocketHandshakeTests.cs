using System.Buffers.Binary;
using System.Net;
using System.Net.Sockets;
using ChristmasKrampus.Net;
using ChristmasKrampus.Runtime;
using ChristmasKrampus.Simulation;
using ChristmasKrampus.Transport;

namespace ChristmasKrampusTests;

/// <summary>The handshake over real loopback sockets: recvmmsg in, sendto out.</summary>
public class SocketHandshakeTests
{
    [Test]
    public void HandshakeOverLoopbackSockets()
    {
        using var ports = UdpPorts.Bind(0, 1 << 20, 1 << 20, IPAddress.Loopback);
        var world = new World(new KrampusConfig { Workers = 1, Pin = false, SlotCap = 256 }, null, new SocketIo(ports));
        var team = new Team(world, 1);
        using var client = new Socket(AddressFamily.InterNetwork, SocketType.Dgram, ProtocolType.Udp);
        client.Bind(new IPEndPoint(IPAddress.Loopback, 0));
        client.ReceiveTimeout = 2000;
        var server = new IPEndPoint(IPAddress.Loopback, ports.LocalPort(5));

        var hello = new byte[Opcodes.HelloMinBytes];
        hello[0] = Opcodes.UdpHello;
        BinaryPrimitives.WriteUInt64LittleEndian(hello.AsSpan(1), 42);
        client.SendTo(hello, server);
        var buf = new byte[2048];
        var n = ReceiveAfterTick(team, client, buf, 0);
        Assert.That(n, Is.EqualTo(Opcodes.ChallengeBytes));
        Assert.That(buf[0], Is.EqualTo(Opcodes.UdpChallenge));
        var cookie = BinaryPrimitives.ReadUInt64LittleEndian(buf.AsSpan(9));

        var connect = new byte[Opcodes.ConnectBytes];
        connect[0] = Opcodes.UdpConnect;
        BinaryPrimitives.WriteUInt64LittleEndian(connect.AsSpan(1), 42);
        BinaryPrimitives.WriteUInt64LittleEndian(connect.AsSpan(9), cookie);
        client.SendTo(connect, server);
        n = ReceiveAfterTick(team, client, buf, 1);
        Assert.That(n, Is.EqualTo(Opcodes.AcceptBytes));
        Assert.That(buf[0], Is.EqualTo(Opcodes.UdpAccept));
        Assert.That(BinaryPrimitives.ReadUInt64LittleEndian(buf.AsSpan(1)), Is.EqualTo(42UL));
        Assert.That(world.Players.State.Count(s => s == SlotState.Connected), Is.EqualTo(1));
    }

    private static int ReceiveAfterTick(Team team, Socket client, byte[] buf, uint tick)
    {
        Thread.Sleep(20); // let loopback deliver before P1 drains the socket
        team.RunTickSerial(tick);
        EndPoint from = new IPEndPoint(IPAddress.Any, 0);
        return client.ReceiveFrom(buf, ref from);
    }
}
