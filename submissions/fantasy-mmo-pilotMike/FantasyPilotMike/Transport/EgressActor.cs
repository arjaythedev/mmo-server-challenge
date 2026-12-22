using System.Net.Sockets;
using Akka.Actor;
using FantasyPilotMike.Hosting;

namespace FantasyPilotMike.Transport;

/// <summary>
/// Owns outbound sends for one UDP port when <see cref="EgressThreads"/> is off. A flush tell
/// wakes it to take the published slot. It sends that batch to completion and does not decide
/// visibility. With dedicated threads on it only hands the socket over.
/// </summary>
public sealed class EgressActor : UntypedActor
{
    private readonly EgressPort _port;

    public EgressActor(TickTelemetry telemetry, PortBatchPool pool, int port)
    {
        _port = EgressThreads.Active is { } threads
            ? threads.Port(port)
            : new EgressPort(telemetry, pool, port);
    }

    public static Props Props(TickTelemetry telemetry, PortBatchPool pool, int port) =>
        Akka.Actor.Props.Create(() => new EgressActor(telemetry, pool, port))
            .WithDispatcher("akka.actor.egress-dispatcher");

    protected override void OnReceive(object message)
    {
        switch (message)
        {
            case SocketReady ready:
                _port.Socket = ready.Socket;
                break;
            case FlushSignal:
                _port.Flush();
                break;
        }
    }
}
