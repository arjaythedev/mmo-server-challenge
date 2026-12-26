using FantasyPilotMike.Hosting;
using FantasyPilotMike.Transport;

namespace FantasyPilotMike.Simulation;

/// <summary>
/// Tick-thread reliable sequencing: recv cursor, ooo buffer, ack trim of outbound chunks.
/// Does not own port scratch or datagram packing.
/// </summary>
internal sealed class ReliablePipe
{
    internal const int MaxOooBuffered = 256;

    internal static bool IsMoveOnly(PendingBody body)
    {
        if (body.Frames.Count == 0)
            return false;
        for (int i = 0; i < body.Frames.Count; i++)
        {
            var frame = body.Frames[i];
            if (frame.Kind is not (ReliableKind.RecvAdvance or ReliableKind.ChunkCommit))
                return false;
        }

        return true;
    }

    /// <summary>
    /// Drop the acked prefix in one shift once it is long enough to matter.
    /// A single ack does not slide the live tail.
    /// </summary>
    internal static void CompactOutbound(SessionRow row)
    {
        var head = row.OutboundHead;
        if (head == 0)
            return;
        if (head < 64 && head * 2 < row.Outbound.Count)
            return;

        row.Outbound.RemoveRange(0, head);
        if (row.HotspotOutboundIndex >= 0)
            row.HotspotOutboundIndex -= head;
        row.OutboundHead = 0;
    }

    internal void ApplySequencedExact(World world, SessionRow row, in ReliableInput input)
    {
        switch (input.Kind)
        {
            case ReliableKind.GameHello:
                row.ParkedHelloName = input.Name ?? "";
                row.ParkedHello = true;
                break;
            case ReliableKind.RecvAdvance:
                break;
            case ReliableKind.Use:
                row.ParkedUses.Add(input.PayloadSeq);
                break;
            case ReliableKind.Cast:
                row.ParkedCasts.Add(input.Aim);
                break;
            case ReliableKind.Teleport:
                row.ParkedTeleport = true;
                break;
            case ReliableKind.Layer:
                row.ParkedLayers.Add(input.Layer);
                world.Stats.TickCounts.LayerParked++;
                break;
        }
    }

    internal void ParkOoo(World world, SessionRow row, in ReliableInput input)
    {
        if (row.Ooo.TryGetValue(input.Seq, out var existing))
        {
            if (existing.Closed)
                return;
            existing.Frames.Add(input);
            if (input.Kind == ReliableKind.ChunkCommit)
                existing.Closed = true;
            if (input.Kind == ReliableKind.Layer)
            {
                world.Stats.TickCounts.LayerOooBuffered++;
                GameMetrics.NoteOooDepth(row.Ooo.Count);
            }

            return;
        }

        if (row.Ooo.Count >= MaxOooBuffered
            && input.Kind is ReliableKind.Layer or ReliableKind.Use or ReliableKind.Cast or ReliableKind.Teleport)
        {
            // Prefer probe-sensitive messages over MOVE-only bodies when full.
            uint? evict = null;
            foreach (var (k, body) in row.Ooo)
            {
                if (!IsMoveOnly(body))
                    continue;
                evict = k;
                break;
            }

            if (evict is { } key)
            {
                row.Ooo.Remove(key);
                world.Stats.TickCounts.OooEvictRecvAdvance++;
            }
        }

        if (row.Ooo.Count >= MaxOooBuffered)
        {
            if (input.Kind == ReliableKind.Layer)
                world.Stats.TickCounts.LayerOooDropped++;
            return;
        }

        var pending = new PendingBody();
        pending.Frames.Add(input);
        if (input.Kind == ReliableKind.ChunkCommit)
            pending.Closed = true;
        row.Ooo.Add(input.Seq, pending);
        if (input.Kind == ReliableKind.Layer)
        {
            world.Stats.TickCounts.LayerOooBuffered++;
            GameMetrics.NoteOooDepth(row.Ooo.Count);
        }
    }

    internal void AcceptInOrder(World world, SessionRow row, in ReliableInput input)
    {
        if (input.Seq < row.RecvNext)
        {
            if (input.Kind == ReliableKind.Layer)
                world.Stats.TickCounts.LayerDuplicate++;
            return;
        }

        if (input.Seq > row.RecvNext)
        {
            ParkOoo(world, row, input);
            return;
        }

        if (input.Kind == ReliableKind.ChunkCommit)
        {
            row.RecvNext++;
            return;
        }

        ApplySequencedExact(world, row, input);
    }

    internal void DrainOoo(World world, SessionRow row)
    {
        while (row.Ooo.Remove(row.RecvNext, out var pending))
        {
            for (int i = 0; i < pending.Frames.Count; i++)
            {
                var frame = pending.Frames[i];
                AcceptInOrder(world, row, frame);
            }
        }
    }

    internal void TrimAcked(World world, SessionRow row, uint tick)
    {
        while (row.OutboundHead < row.Outbound.Count
               && row.Outbound[row.OutboundHead].Seq < row.PeerAck)
        {
            var index = row.OutboundHead;
            var head = row.Outbound[index];
            row.Outbound[index] = default;
            row.OutboundHead = index + 1;
            if (row.HotspotOutboundIndex == index)
                row.HotspotOutboundIndex = -1;
            if (head.LayerRejectFrames > 0)
            {
                GameMetrics.NoteRejectAcked(head.LayerRejectFrames, head.CreatedTick, tick);
                if (!head.SlowNoted)
                {
                    GameMetrics.NoteLayerRejectProbe(new GameMetrics.LayerRejectProbe(
                        row.PlayerId,
                        head.Seq,
                        head.CreatedTick,
                        head.ChunksAhead,
                        tick,
                        Trimmed: true));
                }
            }

            if (head.Pooled && head.Body is not null)
                world.Packer.ReturnReliableBody(row, head.Body);
        }

        CompactOutbound(row);
    }

    /// <summary>
    /// Plan §8: one reliable sequence is one body. Every frame in the body is applied
    /// once; <see cref="ReliableKind.ChunkCommit"/> then advances RecvNext by one.
    /// Duplicates are ignored. Gaps wait in a small ooo buffer (Tidepool caps at 64).
    /// </summary>
    internal void ApplySequencedReliable(World world, uint tick, in ReliableInput input)
    {
        if (!world.BySession.TryGetValue(input.SessionId, out var slot))
            return;

        var row = world.Sessions[slot];
        row.LastActivityTick = tick;
        var recvBefore = row.RecvNext;
        AcceptInOrder(world, row, input);
        if (row.RecvNext != recvBefore)
            DrainOoo(world, row);
    }

    internal void ApplyReliableSignal(World world, int port, uint tick, in ReliableInput input)
    {
        switch (input.Kind)
        {
            case ReliableKind.Connect:
                if (input.Endpoint is null)
                    return;
                if (world.BySession.ContainsKey(input.SessionId))
                    return;
                world.Soa.EnsureCapacity(world.Sessions.Count + 1);
                var slot = world.Sessions.Count;
                var connected = new SessionRow
                {
                    SessionId = input.SessionId,
                    PlayerId = 0,
                    PortIndex = port,
                    Endpoint = input.Endpoint,
                    Phase = SessionPhase.Connected,
                    Name = "",
                    LastActivityTick = tick,
                    ConnectedTick = tick,
                    RecvNext = 1,
                    SendNext = 1,
                };
                world.Soa.Clear(slot);
                world.Sessions.Add(connected);
                world.BySession[input.SessionId] = slot;
                break;

            case ReliableKind.Ack:
                if (world.BySession.TryGetValue(input.SessionId, out var ackSlot))
                {
                    var ackRow = world.Sessions[ackSlot];
                    ackRow.LastActivityTick = tick;
                    ackRow.PeerAck = Math.Max(ackRow.PeerAck, input.Ack);
                    TrimAcked(world, ackRow, tick);
                }
                break;

            case ReliableKind.Bye:
            case ReliableKind.Malformed:
                if (world.BySession.TryGetValue(input.SessionId, out var deadSlot))
                {
                    var dead = world.Sessions[deadSlot];
                    dead.LastActivityTick = tick;
                    dead.Closing = true;
                }
                break;

            case ReliableKind.GameHello:
            case ReliableKind.RecvAdvance:
            case ReliableKind.Use:
            case ReliableKind.Cast:
            case ReliableKind.Teleport:
            case ReliableKind.Layer:
            case ReliableKind.ChunkCommit:
                ApplySequencedReliable(world, tick, input);
                break;
        }
    }
}
