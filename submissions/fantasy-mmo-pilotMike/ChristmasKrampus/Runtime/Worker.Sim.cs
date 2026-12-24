using ChristmasKrampus.Sessions;
using ChristmasKrampus.Simulation;

namespace ChristmasKrampus.Runtime;

/// <summary>
/// P1 after ingress: session signals (pending closes, the 5 s timeout), then game inputs in the contract
/// order (Plan.md §7): game HELLO queues a join (spawned in P2), then LAYER, USE and movement for welcomed players.
/// </summary>
public sealed partial class Worker
{
    private void ApplyOwnInputs(uint tick)
    {
        foreach (var port in Ports)
        {
            var list = _portSlots[port]!;
            for (var i = 0; i < _portSlotCount[port]; i++)
            {
                var slot = list[i];
                var s = _world.Sessions[slot]!;
                var state = _players.State[slot];
                if (state == SlotState.Closing)
                    continue;
                if (s.PendingClose)
                {
                    s.PendingClose = false;
                    CloseSession(s);
                    continue;
                }

                var silent = tick - s.LastActivityTick >= TimeoutTicks;
                var noHello = state == SlotState.Connected && tick - s.ConnectedTick >= TimeoutTicks;
                if (silent || noHello)
                {
                    Stats.Timeouts++;
                    CloseSession(s);
                    continue;
                }
            }
        }
    }

    /// <summary>A slot leaves the worker: clear what other phases keep per slot.</summary>
    private void OnSlotFreed(Session s)
    {
    }
}
