using System.Net;
using System.Threading;
using System.Threading.Channels;
using FantasyPilotMike.Contracts;

namespace FantasyPilotMike.Transport;

/// <summary>
/// One pair of lanes per UDP port. The ingress actor is the only writer.
/// The tick thread is the only reader. Callers use <c>TryWrite</c> and never <c>WriteAsync</c>.
/// A failed reliable write means stop reading that socket. A failed move write is a counted drop.
/// Acks and reliable frames are not placed on the move lane, so a dropped direction cannot drop an ack.
/// </summary>
public static class PortChannels
{
    public const int MoveCapacity = 1_024;
    public const int ReliableCapacity = 16_384;

    public static Channel<MoveInput>[] CreateMoveLanes() => Create<MoveInput>(MoveCapacity);

    public static Channel<ReliableInput>[] CreateReliableLanes() => Create<ReliableInput>(ReliableCapacity);

    private static Channel<T>[] Create<T>(int capacity) where T : struct
    {
        var lanes = new Channel<T>[ProtocolConstants.PortCount];
        for (int i = 0; i < lanes.Length; i++)
            lanes[i] = CreateLane<T>(capacity);
        return lanes;
    }

    /// <summary>
    /// The bounded channel stores items in a deque that starts empty and doubles.
    /// Fill it to capacity once so the steady-state <c>TryWrite</c> does not allocate.
    /// The fill is drained before the lane is returned.
    /// </summary>
    internal static Channel<T> CreateLane<T>(int capacity) where T : struct
    {
        var channel = Channel.CreateBounded<T>(new BoundedChannelOptions(capacity)
        {
            SingleReader = true,
            SingleWriter = true,
            FullMode = BoundedChannelFullMode.DropWrite,
            AllowSynchronousContinuations = false,
        });
        var writer = channel.Writer;
        var reader = channel.Reader;
        for (var i = 0; i < capacity; i++)
        {
            if (!writer.TryWrite(default))
                throw new InvalidOperationException("Lane warmup failed to fill.");
        }

        while (reader.TryRead(out _))
        {
        }

        return channel;
    }
}

public readonly record struct MoveInput(uint SessionId, uint Seq, float Dx, float Dy);

public readonly record struct ReliableInput(
    uint SessionId,
    ReliableKind Kind,
    uint Seq,
    uint Ack,
    byte Layer,
    IPEndPoint? Endpoint,
    string? Name,
    uint PayloadSeq = 0,
    short Aim = 0);

public enum ReliableKind
{
    Ack = 0,
    Use = 1,
    Layer = 2,
    GameHello = 3,
    Bye = 4,
    Malformed = 5,
    Connect = 6,
    /// <summary>MOVE inside a reliable body. The direction is on the move lane; <see cref="ChunkCommit"/> advances RecvNext.</summary>
    RecvAdvance = 7,
    /// <summary>End of one reliable body. Every frame in the body is applied, then RecvNext advances by one.</summary>
    ChunkCommit = 8,
    /// <summary>Aimed cast. Direction in <see cref="ReliableInput.Aim"/>.</summary>
    Cast = 9,
    /// <summary>Demo teleport to the town square. Empty payload.</summary>
    Teleport = 10,
}

/// <summary>Shared ingress diagnostics. Move-lane drops are counted here; reliable never drops.</summary>
public sealed class LaneStats
{
    private long _inboundDroppedMove;
    private long _reliablePauseCount;
    private int _heldPeak;

    public long InboundDroppedMove => Interlocked.Read(ref _inboundDroppedMove);

    public void NoteDroppedMove() => Interlocked.Increment(ref _inboundDroppedMove);

    public long ExchangeDroppedMove() => Interlocked.Exchange(ref _inboundDroppedMove, 0);

    public void NoteReliablePause() => Interlocked.Increment(ref _reliablePauseCount);

    public void NoteHeldDepth(int depth)
    {
        var cur = Volatile.Read(ref _heldPeak);
        while (depth > cur)
        {
            var prev = Interlocked.CompareExchange(ref _heldPeak, depth, cur);
            if (prev == cur)
                break;
            cur = prev;
        }
    }

    public int ExchangeHeldPeak() => Interlocked.Exchange(ref _heldPeak, 0);

    public long ExchangeReliablePauseCount() => Interlocked.Exchange(ref _reliablePauseCount, 0);
}
