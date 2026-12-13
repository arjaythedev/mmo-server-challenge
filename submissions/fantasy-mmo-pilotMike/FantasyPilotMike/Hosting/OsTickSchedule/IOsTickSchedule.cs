namespace FantasyPilotMike.Hosting.TickSchedule;

public interface IOsTickSchedule
{
    bool TickScheduleApplied { get; }

    /// <summary>
    /// Interactive QoS does not stop timer coalescing for a background launch:
    /// <c>Sleep(50)</c> returns about 125 ms, the clock catch-up publishes two
    /// snapshots back to back, and the slot drops the one egress has not taken.
    /// A preemptible time constraint keeps that sleep on the 50 ms grid.
    /// </summary>
    /// <returns>Whether an application was performed</returns>
    void ApplyTickScheduling();
}