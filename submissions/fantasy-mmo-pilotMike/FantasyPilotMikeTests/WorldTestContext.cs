using System.Net;
using System.Threading.Channels;
using FantasyPilotMike.Simulation;
using FantasyPilotMike.Terrain;
using FantasyPilotMike.Transport;

namespace FantasyPilotMikeTests;

internal sealed class WorldTestContext
{
    public WorldTestContext(ulong seed = 1, TerrainMap? terrain = null)
    {
        MoveLanes = PortChannels.CreateMoveLanes();
        ReliableLanes = PortChannels.CreateReliableLanes();
        World = new World(seed, MoveLanes, ReliableLanes, terrain);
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

    /// <summary>
    /// Enqueue a MOVE direction. Optionally also advance the inbound reliable cursor
    /// the way IngressActor does for a MOVE reliable group.
    /// </summary>
    public void Move(
        uint sessionId,
        uint moveSeq,
        float dx,
        float dy,
        int portIndex = 0,
        uint? reliableSeq = null)
    {
        Assert.That(
            MoveLanes[portIndex].Writer.TryWrite(new MoveInput(sessionId, moveSeq, dx, dy)),
            Is.True);
        if (reliableSeq is { } seq)
        {
            Assert.That(
                ReliableLanes[portIndex].Writer.TryWrite(
                    new ReliableInput(sessionId, ReliableKind.RecvAdvance, seq, 0, 0, null, null)),
                Is.True);
        }
    }

    public void Use(uint sessionId, uint reliableSeq, uint payloadSeq, int portIndex = 0)
    {
        Assert.That(
            ReliableLanes[portIndex].Writer.TryWrite(
                new ReliableInput(sessionId, ReliableKind.Use, reliableSeq, 0, 0, null, null, payloadSeq)),
            Is.True);
    }

    public void Layer(uint sessionId, uint reliableSeq, byte layer, int portIndex = 0)
    {
        Assert.That(
            ReliableLanes[portIndex].Writer.TryWrite(
                new ReliableInput(sessionId, ReliableKind.Layer, reliableSeq, 0, layer, null, null)),
            Is.True);
    }

    public PortBatch[] Step(uint tick) => World.Step(tick);

    public void Welcome(uint sessionId, string name = "Ada", uint tick = 0)
    {
        Connect(sessionId);
        Step(tick);
        GameHello(sessionId, name);
        Step(tick + 1);
    }
}
