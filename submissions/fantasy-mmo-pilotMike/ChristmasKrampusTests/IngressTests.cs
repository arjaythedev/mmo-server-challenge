using System.Buffers.Binary;
using ChristmasKrampus.Net;
using ChristmasKrampus.Simulation;

namespace ChristmasKrampusTests;

/// <summary>Cookie handshake, DATA routing and client drops through the real ingress (K1.3).</summary>
public class IngressTests
{
    [Test]
    public void HelloIsAnsweredWithAShorterChallengeAndAllocatesNothing()
    {
        var h = new KrampusHarness();
        var c = new TestClient(h, 3, KrampusHarness.Ep(1), 0xDEADBEEFUL);
        c.UdpHello();
        var sent = h.Step();
        Assert.That(sent, Has.Count.EqualTo(1));
        var (port, to, bytes) = sent[0];
        Assert.That(port, Is.EqualTo(3));
        Assert.That(to, Is.EqualTo(c.Endpoint));
        Assert.That(bytes, Has.Length.EqualTo(Opcodes.ChallengeBytes));
        Assert.That(bytes.Length, Is.LessThan(Opcodes.HelloMinBytes));
        Assert.That(bytes[0], Is.EqualTo(Opcodes.UdpChallenge));
        Assert.That(BinaryPrimitives.ReadUInt64LittleEndian(bytes.AsSpan(1)), Is.EqualTo(0xDEADBEEFUL));
        Assert.That(h.SlotOf(c), Is.EqualTo(-1));
        Assert.That(h.World.Players.State.All(s => s == SlotState.Free), Is.True);

        // The cookie is the jar's, bound to the client's address and port.
        var cookie = BinaryPrimitives.ReadUInt64LittleEndian(bytes.AsSpan(9));
        Assert.That(h.Cookies.Validate(c.Endpoint, 0xDEADBEEFUL, cookie, DateTimeOffset.UtcNow.ToUnixTimeSeconds()), Is.True);
        Assert.That(h.Cookies.Validate(KrampusHarness.Ep(2), 0xDEADBEEFUL, cookie, DateTimeOffset.UtcNow.ToUnixTimeSeconds()), Is.False);
    }

    [Test]
    public void ShortHelloIsIgnored()
    {
        var h = new KrampusHarness();
        var c = new TestClient(h, 0, KrampusHarness.Ep(1), 5);
        var d = new byte[Opcodes.HelloMinBytes - 1];
        d[0] = Opcodes.UdpHello;
        c.Raw(d);
        Assert.That(h.Step(), Is.Empty);
    }

    [Test]
    public void ConnectWithAValidCookieAcceptsAndCreatesAConnectedSession()
    {
        var h = new KrampusHarness();
        var c = h.Connect(1);
        var slot = h.SlotOf(c);
        Assert.That(slot, Is.GreaterThanOrEqualTo(0));
        Assert.That(h.World.Players.State[slot], Is.EqualTo(SlotState.Connected));
        Assert.That(c.SessionId & 1, Is.EqualTo(1u));
    }

    [Test]
    public void ConnectWithABadCookieIsIgnored()
    {
        var h = new KrampusHarness();
        var c = new TestClient(h, 0, KrampusHarness.Ep(1), 77);
        c.UdpConnect(12345);
        Assert.That(h.Step(), Is.Empty);
        Assert.That(h.World.Players.State.All(s => s == SlotState.Free), Is.True);
    }

    [Test]
    public void RetriedConnectGetsTheSameAcceptAndNoSecondSession()
    {
        var h = new KrampusHarness();
        var c = h.Connect(1);
        var cookie = h.Cookies.Cookie(c.Endpoint, c.Nonce, h.Cookies.Epoch(DateTimeOffset.UtcNow.ToUnixTimeSeconds()));
        c.UdpConnect(cookie);
        var sent = h.Step();
        Assert.That(sent, Has.Count.EqualTo(1));
        Assert.That(sent[0].Bytes[0], Is.EqualTo(Opcodes.UdpAccept));
        Assert.That(BinaryPrimitives.ReadUInt32LittleEndian(sent[0].Bytes.AsSpan(9)), Is.EqualTo(c.SessionId));
        Assert.That(h.World.Players.State.Count(s => s != SlotState.Free), Is.EqualTo(1));
    }

    [Test]
    public void ConnectWithANewNonceReplacesTheOldSession()
    {
        var h = new KrampusHarness();
        var first = h.Connect(1, nonce: 1);
        var oldSlot = h.SlotOf(first);
        var second = h.Connect(1, nonce: 2);
        Assert.That(second.SessionId, Is.Not.EqualTo(first.SessionId));
        var newSlot = h.SlotOf(second);
        Assert.That(newSlot, Is.Not.EqualTo(oldSlot));
        // The replaced (never welcomed) slot is freed at the next tick.
        h.Step();
        Assert.That(h.World.Players.State[oldSlot], Is.EqualTo(SlotState.Free));
        Assert.That(h.World.Players.State[newSlot], Is.EqualTo(SlotState.Connected));
    }

    [Test]
    public void DataFromAnUnknownEndpointOrWrongSessionIsIgnored()
    {
        var h = new KrampusHarness();
        var c = h.Connect(1);
        var slot = h.SlotOf(c);
        var stranger = new TestClient(h, 0, KrampusHarness.Ep(9), 1) { SessionId = c.SessionId };
        stranger.Send(TestClient.Frame(0x7F));
        var wrong = new TestClient(h, 0, c.Endpoint, 1) { SessionId = c.SessionId + 2 };
        wrong.Send(TestClient.Frame(0x7F));
        h.Step();
        Assert.That(h.World.Players.State[slot], Is.EqualTo(SlotState.Connected));
    }

    [TestCase(new byte[] { 1, 0, 0x7F }, TestName = "UnknownCoreOpcodeDrops")]
    [TestCase(new byte[] { 1, 0, 0x81 }, TestName = "ServerOpcodeFromClientDrops")]
    [TestCase(new byte[] { 0, 0 }, TestName = "ZeroLengthFrameDrops")]
    [TestCase(new byte[] { 2, 0, 0x03, 1 }, TestName = "ShortUsePayloadDrops")]
    [TestCase(new byte[] { 6, 0, 0x03, 1, 0, 0, 0, 9 }, TestName = "LongUsePayloadDrops")]
    [TestCase(new byte[] { 5, 0, 0x01, 9, (byte)'a', (byte)'b', (byte)'c' }, TestName = "HelloStrOverrunDrops")]
    [TestCase(new byte[] { 3, 0, 0x03, 1, 2, 3 }, TestName = "TruncatedTrailingFrameDrops")]
    [TestCase(new byte[] { 2, 0, 0xA4, 1 }, TestName = "TeleportWithPayloadDrops")]
    [TestCase(new byte[] { 2, 0, 0xA1, 1 }, TestName = "CastWithShortPayloadDrops")]
    public void MalformedCoreFrameDropsTheClient(byte[] body)
    {
        var h = new KrampusHarness();
        var c = h.Connect(1);
        var slot = h.SlotOf(c);
        c.Send(body);
        h.Step();
        Assert.That(h.World.Players.State[slot], Is.Not.EqualTo(SlotState.Connected));
    }

    [Test]
    public void NonFiniteMoveDropsTheClient()
    {
        var h = new KrampusHarness();
        var c = h.Connect(1);
        var slot = h.SlotOf(c);
        c.Send(TestClient.MoveFrame(1, float.NaN, 0));
        h.Step();
        Assert.That(h.World.Players.State[slot], Is.Not.EqualTo(SlotState.Connected));
    }

    [Test]
    public void ExtensionOpcodesAndZeroPaddingAreAccepted()
    {
        var h = new KrampusHarness();
        var c = h.Connect(1);
        var slot = h.SlotOf(c);
        var body = TestClient.TeleportFrame().Concat(TestClient.Frame(0xA5, 1, 2, 3)).Concat(TestClient.Frame(0xFF)).Concat(new byte[] { 0 }).ToArray();
        c.Send(body);
        h.Step();
        Assert.That(h.World.Players.State[slot], Is.EqualTo(SlotState.Connected));
        Assert.That(h.World.Sessions[slot]!.RecvNext, Is.EqualTo(2u));
    }

    [Test]
    public void TruncatedReliableHeaderDropsTheClient()
    {
        var h = new KrampusHarness();
        var c = h.Connect(1);
        var slot = h.SlotOf(c);
        var d = new byte[21 + 3];
        Wire.WriteDataHeader(d, c.SessionId, 1, 0, 1, 0, 1, 1);
        c.Raw(d);
        h.Step();
        Assert.That(h.World.Players.State[slot], Is.Not.EqualTo(SlotState.Connected));
    }

    [Test]
    public void ByeClosesAndAWrongByeDoesNot()
    {
        var h = new KrampusHarness();
        var c = h.Connect(1);
        var slot = h.SlotOf(c);
        var wrong = new TestClient(h, 0, c.Endpoint, 1) { SessionId = c.SessionId ^ 0x100 };
        wrong.Bye();
        h.Step();
        Assert.That(h.World.Players.State[slot], Is.EqualTo(SlotState.Connected));
        c.Bye();
        h.Step();
        Assert.That(h.World.Players.State[slot], Is.Not.EqualTo(SlotState.Connected));
    }

    [Test]
    public void ConnectedWithoutHelloTimesOutAfterFiveSeconds()
    {
        var h = new KrampusHarness();
        var c = h.Connect(1); // accepted on tick 1
        var slot = h.SlotOf(c);
        // Keep it non-silent: an empty DATA every tick does not count as a game HELLO.
        while (h.Tick <= 100)
        {
            c.Data();
            h.Step();
        }

        Assert.That(h.World.Players.State[slot], Is.EqualTo(SlotState.Connected)); // tick 100: 99 ticks connected
        c.Data();
        h.Step(); // tick 101: 101 - 1 >= 100
        Assert.That(h.World.Players.State[slot], Is.Not.EqualTo(SlotState.Connected));
    }

    [Test]
    public void SilenceTimesOutAndTheSlotIsReused()
    {
        var h = new KrampusHarness();
        var c = h.Connect(1);
        var slot = h.SlotOf(c);
        h.StepTo(1 + 100);
        Assert.That(h.World.Players.State[slot], Is.Not.EqualTo(SlotState.Connected));
        h.Step();
        Assert.That(h.World.Players.State[slot], Is.EqualTo(SlotState.Free));
        var again = h.Connect(2);
        Assert.That(h.SlotOf(again), Is.EqualTo(slot));
    }

    [Test]
    public void SlotsAreStripedByWorker()
    {
        var h = new KrampusHarness(workers: 2, cap: 64);
        var a = h.Connect(1, port: 0);
        var b = h.Connect(2, port: 1);
        var c = h.Connect(3, port: 2);
        Assert.That(h.SlotOf(a) % 2, Is.EqualTo(0));
        Assert.That(h.SlotOf(b) % 2, Is.EqualTo(1));
        Assert.That(h.SlotOf(c) % 2, Is.EqualTo(0));
        Assert.That(h.SlotOf(c), Is.Not.EqualTo(h.SlotOf(a)));
    }
}
