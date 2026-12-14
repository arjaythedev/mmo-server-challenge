using System.Collections;

namespace FantasyPilotMike.Simulation;

/// <summary>
/// Cold session registry: id→slot map, AoS rows, and player-id→slot index.
/// Hot columns stay on <see cref="HotSoA"/>.
/// </summary>
internal sealed class SessionTable : IEnumerable<SessionRow>
{
    private const int InitialCapacity = 64;

    internal readonly Dictionary<uint, int> BySession = new();
    internal readonly List<SessionRow> Rows = new();
    internal int[] SlotOf = CreateSlotOf(InitialCapacity);
    internal uint NextPlayerId = 1;
    /// <summary>A welcomed player is <see cref="SessionPhase.Closing"/> after the last <see cref="CloseExpired"/>.</summary>
    internal bool LeavingPlayer;

    internal int Count => Rows.Count;

    internal SessionRow this[int index]
    {
        get => Rows[index];
        set => Rows[index] = value;
    }

    internal void Add(SessionRow row) => Rows.Add(row);
    
    public List<SessionRow>.Enumerator GetEnumerator() => Rows.GetEnumerator();

    IEnumerator<SessionRow> IEnumerable<SessionRow>.GetEnumerator() => Rows.GetEnumerator();

    IEnumerator IEnumerable.GetEnumerator() => Rows.GetEnumerator();

    internal void EnsurePlayerIdCapacity(uint id)
    {
        var needed = (int)id + 1;
        if (needed <= SlotOf.Length)
            return;

        var cap = SlotOf.Length;
        while (cap < needed)
            cap *= 2;

        var oldSlot = SlotOf.Length;
        Array.Resize(ref SlotOf, cap);
        Array.Fill(SlotOf, -1, oldSlot, cap - oldSlot);
    }

    internal void CloseExpired(uint tick, int timeoutTicks)
    {
        LeavingPlayer = false;
        for (int i = 0; i < Rows.Count; i++)
        {
            var row = Rows[i];
            if (row.Phase == SessionPhase.Closing)
            {
                if (row.PlayerId != 0)
                    LeavingPlayer = true;
                continue;
            }

            var silent = tick - row.LastActivityTick >= (uint)timeoutTicks;
            var noHello = row.Phase == SessionPhase.Connected
                          && tick - row.ConnectedTick >= (uint)timeoutTicks;
            if (row.Closing || silent || noHello)
            {
                row.Closing = true;
                row.Phase = SessionPhase.Closing;
                if (row.PlayerId != 0)
                    LeavingPlayer = true;
            }
        }
        // Disconnect LEAVE is emitted by interest. Closing slots are off the grid,
        // so the stripe walk misses them and queues LEAVE. A banded near walk drops
        // ids World stamped in DropStamp; it does not distance-check the middle band.
    }

    /// <summary>
    /// Swap-remove closed rows after leave snapshots packed. Mutates matching SoA slots.
    /// </summary>
    internal bool RemoveClosing(HotSoA soa, Action<SessionRow> returnOutbound, List<uint>? removedPlayerIds = null)
    {
        var removedPlayer = false;
        for (var i = Rows.Count - 1; i >= 0; i--)
        {
            var row = Rows[i];
            if (row.Phase != SessionPhase.Closing)
                continue;
            if (row.PlayerId != 0)
            {
                removedPlayer = true;
                removedPlayerIds?.Add(row.PlayerId);
            }
            BySession.Remove(row.SessionId);
            if (row.PlayerId != 0 && row.PlayerId < SlotOf.Length)
                SlotOf[row.PlayerId] = -1;
            returnOutbound(row);
            var last = Rows.Count - 1;
            if (i != last)
            {
                soa.Swap(i, last);
                Rows[i] = Rows[last];
                BySession[Rows[i].SessionId] = i;
                if (Rows[i].PlayerId != 0)
                    SlotOf[Rows[i].PlayerId] = i;
            }

            Rows.RemoveAt(last);
        }

        return removedPlayer;
    }

    private static int[] CreateSlotOf(int capacity)
    {
        var slots = new int[capacity];
        Array.Fill(slots, -1);
        return slots;
    }
}
