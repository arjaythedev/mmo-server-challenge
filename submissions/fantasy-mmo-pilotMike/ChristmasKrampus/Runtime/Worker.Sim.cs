using ChristmasKrampus.Contracts;
using ChristmasKrampus.Game;
using ChristmasKrampus.Net;
using ChristmasKrampus.Sessions;
using ChristmasKrampus.Simulation;
using ChristmasKrampus.Terrain;

namespace ChristmasKrampus.Runtime;

/// <summary>
/// P1 after ingress: session signals (pending closes, the 5 s timeout), then game inputs in the contract
/// order (Plan.md §7, ADR-010): a game HELLO queues a join (spawned in P2), then for welcomed players
/// LAYER and USE. CAST, demo TELEPORT, and movement run serially in P2 so the shared boss HP stays ordered. Ported from the old <c>World</c>.
/// </summary>
public sealed partial class Worker
{
    /// <summary>One past the highest own slot ever used (P2 scans the table up to the max over workers).</summary>
    internal int SlotHighWater;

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

                if (state == SlotState.Connected)
                {
                    // Inputs before the welcome stay parked until P2 spawns the player.
                    if (s.HelloParked)
                    {
                        s.HelloParked = false;
                        Joins.Add(slot);
                    }

                    continue;
                }

                s.HelloParked = false; // a second game HELLO is ignored
                ApplyLayersAndUses(s, tick);
            }
        }
    }

    /// <summary>
    /// P2 (called on worker 0 while this worker waits at barrier A): welcome this worker's joins in slot order:
    /// player id, sanitized name, uniform spawn, then the same LAYER / USE a welcomed player gets.
    /// CAST, TELEPORT, and movement follow for every welcomed slot.
    /// </summary>
    internal void SpawnJoins(uint tick)
    {
        var joins = Joins.Items;
        var count = Joins.Count;
        for (var i = 1; i < count; i++)
        {
            var v = joins[i];
            var j = i - 1;
            while (j >= 0 && joins[j] > v)
            {
                joins[j + 1] = joins[j];
                j--;
            }

            joins[j + 1] = v;
        }

        var p = _players;
        for (var i = 0; i < count; i++)
        {
            var slot = joins[i];
            if (p.State[slot] != SlotState.Connected)
                continue;
            var s = _world.Sessions[slot]!;
            var id = _world.NextPlayerId++;
            p.Id[slot] = id;
            Frames.WriteSanitizedName(p.Names.AsSpan(slot * PlayerTable.NameStride, PlayerTable.NameStride),
                s.HelloName.AsSpan(0, s.HelloNameLength), id);
            var (x, y) = _world.DrawUniformSpawn();
            p.X[slot] = x;
            p.Y[slot] = y;
            p.Dx[slot] = 0f;
            p.Dy[slot] = 0f;
            p.LastMoveSeq[slot] = 0;
            p.Layer[slot] = 0;
            p.Flags[slot] = 0;
            p.Unlocked[slot] = _world.Terrain?.FreeMask ?? TerrainMap.OpenFreeMask;
            p.State[slot] = SlotState.Welcomed;
            s.NeedsWelcome = true;
            s.NeedsHotspot = true;
            s.NeedsStory = true;
            OnWelcomed(s);
            Stats.Welcomes++;
            ApplyLayersAndUses(s, tick);
        }

        Joins.Clear();
    }

    private void ApplyLayersAndUses(Session s, uint tick)
    {
        var slot = s.Slot;
        if (s.ParkedLayers.Count > 0)
            ApplyLayers(s, slot);
        if (s.ParkedUses.Count > 0)
            ApplyUses(s, tick);
    }

    /// <summary>P2 serial: CAST against the current boss, then TELEPORT and one movement step.</summary>
    internal void ApplyCastThenMove(int slot, uint tick)
    {
        if (_players.State[slot] != SlotState.Welcomed)
            return;
        var s = _world.Sessions[slot]!;
        if (s.ParkedCasts.Count > 0)
            ApplyCasts(s, slot, tick);
        ApplyParkedTeleport(s, slot);
        ApplyMove(s, slot, tick);
    }

    /// <summary>Old <c>ApplyParkedCasts</c>: cooldown, range, defeated miss, then aimed hit.</summary>
    private void ApplyCasts(Session s, int slot, uint tick)
    {
        var p = _players;
        var boss = _world.Boss;
        var anchor = BossAnchors.ForPeriod(boss.PeriodIndex);
        var casts = s.ParkedCasts;
        for (var i = 0; i < casts.Count; i++)
        {
            if (s.NextCastTick != 0 && tick < s.NextCastTick)
            {
                Frames.WritePersonal(s.Reply.Extend(Frames.PersonalBytes), PersonalOutcome.Cooldown, boss.HpBand);
                continue;
            }

            s.NextCastTick = tick + (uint)ProtocolConstants.CastCooldownTicks;
            var x = p.X[slot];
            var y = p.Y[slot];
            if (!CastGeometry.InRange(x, y, anchor.X, anchor.Y))
            {
                Frames.WritePersonal(s.Reply.Extend(Frames.PersonalBytes), PersonalOutcome.OutOfRange, boss.HpBand);
                continue;
            }

            if (boss.Defeated || boss.Hp == 0)
            {
                Frames.WritePersonal(s.Reply.Extend(Frames.PersonalBytes), PersonalOutcome.Miss, boss.HpBand);
                continue;
            }

            var hit = CastGeometry.Hits(CastGeometry.PlayerBolt, x, y, anchor.X, anchor.Y, casts.Items[i]);
            if (!hit)
            {
                Frames.WritePersonal(s.Reply.Extend(Frames.PersonalBytes), PersonalOutcome.Miss, boss.HpBand);
                continue;
            }

            _world.Boss.ApplyHit(BossRoster.PlayerHitDamage);
            boss = _world.Boss;
            Frames.WritePersonal(s.Reply.Extend(Frames.PersonalBytes), PersonalOutcome.Hit, boss.HpBand);
        }

        casts.Clear();
    }

    private void ApplyMove(Session s, int slot, uint tick)
    {
        var p = _players;
        if (s.StunUntilTick != 0 && tick <= s.StunUntilTick)
        {
            if (s.HasMove && s.MoveSeq > p.LastMoveSeq[slot])
                p.LastMoveSeq[slot] = s.MoveSeq;
            s.HasMove = false;
            p.Dx[slot] = 0f;
            p.Dy[slot] = 0f;
            return;
        }

        if (s.HasMove)
        {
            if (s.MoveSeq > p.LastMoveSeq[slot])
            {
                var (ndx, ndy) = Movement.UnitDir(s.MoveDx, s.MoveDy);
                p.Dx[slot] = ndx;
                p.Dy[slot] = ndy;
                p.LastMoveSeq[slot] = s.MoveSeq;
            }

            s.HasMove = false;
        }

        var terrain = _world.Terrain;
        var (nx, ny) = terrain is null
            ? Movement.StepPos(p.X[slot], p.Y[slot], p.Dx[slot], p.Dy[slot])
            : Movement.StepTerrain(p.X[slot], p.Y[slot], p.Dx[slot], p.Dy[slot], p.Layer[slot], terrain);
        p.X[slot] = nx;
        p.Y[slot] = ny;
    }

    /// <summary>Old <c>ApplyParkedTeleport</c>: town square and a cleared direction. A parked MOVE on the same tick still applies after this.</summary>
    private void ApplyParkedTeleport(Session s, int slot)
    {
        if (!s.ParkedTeleport)
            return;
        s.ParkedTeleport = false;
        var p = _players;
        p.X[slot] = World.TownX;
        p.Y[slot] = World.TownY;
        p.Dx[slot] = 0f;
        p.Dy[slot] = 0f;
    }

    /// <summary>Old <c>ApplyParkedLayers</c>: same layer is a no-op; map first (16), then lock (17).</summary>
    private void ApplyLayers(Session s, int slot)
    {
        var p = _players;
        var layers = s.ParkedLayers;
        for (var i = 0; i < layers.Count; i++)
        {
            var layer = layers.Items[i];
            if (layer == p.Layer[slot])
                continue;
            if (layer >= TerrainMap.LayerCount || !CellAllows(slot, layer))
            {
                Frames.WriteReject(s.Reply.Extend(Frames.RejectBytes), Opcodes.Layer, ProtocolConstants.RejectLayerNotAllowed);
                continue;
            }

            if ((p.Unlocked[slot] & (1 << layer)) == 0)
            {
                Frames.WriteReject(s.Reply.Extend(Frames.RejectBytes), Opcodes.Layer, ProtocolConstants.RejectLayerLocked);
                continue;
            }

            p.Layer[slot] = layer;
        }

        layers.Clear();
    }

    private bool CellAllows(int slot, byte layer)
    {
        var terrain = _world.Terrain;
        if (terrain is null)
            return layer == 0;
        return terrain.Allows(_players.X[slot], _players.Y[slot], layer);
    }

    /// <summary>Old <c>ApplyParkedUses</c>: cooldown 20 ticks else REJECT(3, 15); roll, add, RESULT the same tick.</summary>
    private void ApplyUses(Session s, uint tick)
    {
        var uses = s.ParkedUses;
        for (var i = 0; i < uses.Count; i++)
        {
            if (s.NextUseTick != 0 && tick < s.NextUseTick)
            {
                Frames.WriteReject(s.Reply.Extend(Frames.RejectBytes), Opcodes.Use, ProtocolConstants.RejectUseTooSoon);
                continue;
            }

            s.NextUseTick = tick + (uint)ProtocolConstants.UseCooldownTicks;
            var outcome = (ushort)UseTable.Roll(UseRng.NextF64());
            s.Balance += UseTable.Reward(outcome);
            Frames.WriteResult(s.Reply.Extend(Frames.ResultBytes), uses.Items[i], outcome, s.Balance);
        }

        uses.Clear();
    }
}
