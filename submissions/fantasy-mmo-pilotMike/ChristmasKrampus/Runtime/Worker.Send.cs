using ChristmasKrampus.Sessions;

namespace ChristmasKrampus.Runtime;

/// <summary>P3: snapshot build and inline send.</summary>
public sealed partial class Worker
{
    private void BuildAndSend(uint tick)
    {
    }

    /// <summary>A player was welcomed (P2): reset per-viewer state.</summary>
    private void OnWelcomed(Session s)
    {
    }

    /// <summary>A slot leaves the worker: clear what other phases keep per slot.</summary>
    private void OnSlotFreed(Session s)
    {
    }
}
