using ChristmasKrampus.Contracts;

namespace ChristmasKrampus.Runtime;

/// <summary>
/// One pinned worker (PLAN.md §3.1). Worker <c>w</c> of <c>N</c> owns UDP port indices <c>p</c> with
/// <c>p % N == w</c> and player slots <c>w + N*k</c>. Everything it mutates in P1, P3 and P4 is its own;
/// shared tables are read only after the barrier that publishes them. At N = 1 this is the whole server.
/// </summary>
public sealed class Worker
{
    public Worker(Team team, int index)
    {
        Team = team;
        Index = index;
        var n = team.WorkerCount;
        var ports = new List<int>();
        for (var p = 0; p < ProtocolConstants.PortCount; p++)
        {
            if (p % n == index)
                ports.Add(p);
        }

        Ports = ports.ToArray();
    }

    public Team Team { get; }

    /// <summary>Worker index <c>w</c>.</summary>
    public int Index { get; }

    /// <summary>Port indices this worker owns (<c>p % N == w</c>).</summary>
    public int[] Ports { get; }

    /// <summary>P1: ingress on own sockets, handshake, parse, apply inputs, step own players, publish X/Y.</summary>
    public void Phase1(uint tick)
    {
    }

    /// <summary>P3: per own viewer, reliable frames, then STATE(T), then TICK_END(T), built and sent inline.</summary>
    public void Phase3(uint tick)
    {
    }

    /// <summary>P4: housekeeping on own sessions (timeouts, frees, counters).</summary>
    public void Phase4(uint tick)
    {
    }
}
