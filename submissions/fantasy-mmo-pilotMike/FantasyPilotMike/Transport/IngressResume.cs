namespace FantasyPilotMike.Transport;

/// <summary>
/// Process-wide resume epoch for ingress routers. The tick thread advances it once after
/// draining the reliable lanes, instead of telling all sixteen ingress actors every tick.
/// A paused router resumes when it observes a newer epoch.
/// </summary>
internal static class IngressResume
{
    private static int _epoch;

    internal static int Epoch => Volatile.Read(ref _epoch);

    /// <summary>Tick thread: reliable lanes have been drained; paused routers may read again.</summary>
    internal static void Advance() => Interlocked.Increment(ref _epoch);
}
