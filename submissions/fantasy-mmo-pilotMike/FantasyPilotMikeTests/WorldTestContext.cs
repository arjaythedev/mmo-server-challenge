using System.Net;
using System.Threading.Channels;
using FantasyPilotMike.Simulation;
using FantasyPilotMike.Transport;

namespace FantasyPilotMikeTests;

internal sealed class WorldTestContext
{
    public WorldTestContext(ulong seed = 1)
    {
        MoveLanes = PortChannels.CreateMoveLanes();
        ReliableLanes = PortChannels.CreateReliableLanes();
        World = new World(seed, MoveLanes, ReliableLanes);
    }

    public World World { get; }
    public Channel<MoveInput>[] MoveLanes { get; }
    public Channel<ReliableInput>[] ReliableLanes { get; }

    public void Connect(uint sessionId, int portIndex = 0, IPEndPoint? endpoint = null)
    {
        endpoint ??= new IPEndPoint(IPAddress.Loopback, 40_000 + (int)sessionId);
        Assert.That(
            ReliableLanes[portIndex].Writer.TryWrite(
                new ReliableInput(sessionId, ReliableKind.Connect, 0, 0, 0, endpoint, null)),
            Is.True);
    }

    public void GameHello(uint sessionId, string name, uint seq = 1, int portIndex = 0)
    {
        Assert.That(
            ReliableLanes[portIndex].Writer.TryWrite(
                new ReliableInput(sessionId, ReliableKind.GameHello, seq, 0, 0, null, name)),
            Is.True);
    }

    public void Ack(uint sessionId, uint ack, int portIndex = 0)
    {
        Assert.That(
            ReliableLanes[portIndex].Writer.TryWrite(
                new ReliableInput(sessionId, ReliableKind.Ack, 0, ack, 0, null, null)),
            Is.True);
    }

    public void Bye(uint sessionId, int portIndex = 0)
    {
        Assert.That(
            ReliableLanes[portIndex].Writer.TryWrite(
                new ReliableInput(sessionId, ReliableKind.Bye, 0, 0, 0, null, null)),
            Is.True);
    }

    public void Malformed(uint sessionId, int portIndex = 0)
    {
        Assert.That(
            ReliableLanes[portIndex].Writer.TryWrite(
                new ReliableInput(sessionId, ReliableKind.Malformed, 0, 0, 0, null, null)),
            Is.True);
    }

    public PortBatch[] Step(uint tick) => World.Step(tick);
}
