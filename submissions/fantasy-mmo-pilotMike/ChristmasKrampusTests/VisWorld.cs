using ChristmasKrampus.Contracts;
using ChristmasKrampus.Runtime;
using ChristmasKrampus.Simulation;
using ChristmasKrampus.Visibility;

namespace ChristmasKrampusTests;

/// <summary>
/// A network-free world for visibility tests and the micro-benchmark: players are written straight into the
/// <see cref="PlayerTable"/>, moved by bounded random walks, closed (4 ticks in Closing, as the runtime's stripe
/// residues), freed and reused with a fresh id, and the grid is rebuilt per tick exactly as P2 does.
/// </summary>
internal sealed class VisWorld
{
    public readonly World World;
    public readonly PlayerTable P;
    public readonly int Cap;
    public readonly ulong[][] Known;
    public readonly int[] ClosedAt;
    private readonly float[] _hx;
    private readonly float[] _hy;
    private readonly Random _rng;
    public uint Tick;

    public VisWorld(int cap, float keep, int seed)
    {
        Cap = cap;
        World = new World(new KrampusConfig { SlotCap = cap, KeepRadius = keep, Workers = 1, Pin = false, HotspotSeed = 1 },
            null, null);
        P = World.Players;
        Known = new ulong[cap][];
        ClosedAt = new int[cap];
        _hx = new float[cap];
        _hy = new float[cap];
        _rng = new Random(seed);
    }

    public Random Rng => _rng;

    /// <summary>Allocate a known array per slot for one engine family (call once per engine).</summary>
    public ulong[][] NewKnownSet() => Enumerable.Range(0, Cap).Select(_ => new ulong[GridVisibility.Words(Cap)]).ToArray();

    public void Spawn(int slot, float x, float y)
    {
        P.State[slot] = SlotState.Welcomed;
        P.Id[slot] = World.NextPlayerId++;
        P.X[slot] = Math.Clamp(x, 0f, ProtocolConstants.WorldSize);
        P.Y[slot] = Math.Clamp(y, 0f, ProtocolConstants.WorldSize);
        var a = _rng.NextDouble() * Math.PI * 2;
        _hx[slot] = (float)Math.Cos(a);
        _hy[slot] = (float)Math.Sin(a);
        if (slot >= World.HighWater)
            World.HighWater = slot + 1;
    }

    public void Close(int slot)
    {
        P.State[slot] = SlotState.Closing;
        ClosedAt[slot] = (int)Tick;
    }

    /// <summary>Move every welcomed player by at most 5 units (heading persists, sometimes turns or stops).</summary>
    public void Move(float turnProb = 0.1f, float stopProb = 0.05f)
    {
        for (var s = 0; s < World.HighWater; s++)
        {
            if (P.State[s] != SlotState.Welcomed)
                continue;
            var r = _rng.NextSingle();
            if (r < turnProb)
            {
                var a = _rng.NextDouble() * Math.PI * 2;
                _hx[s] = (float)Math.Cos(a);
                _hy[s] = (float)Math.Sin(a);
            }
            else if (r < turnProb + stopProb)
            {
                continue;
            }

            P.X[s] = Math.Clamp(P.X[s] + _hx[s] * ProtocolConstants.StepUnits, 0f, ProtocolConstants.WorldSize);
            P.Y[s] = Math.Clamp(P.Y[s] + _hy[s] * ProtocolConstants.StepUnits, 0f, ProtocolConstants.WorldSize);
        }
    }

    /// <summary>Move every welcomed player 5 units toward a point (stop when within <paramref name="stopAt"/>).</summary>
    public void MoveToward(float tx, float ty, float stopAt)
    {
        for (var s = 0; s < World.HighWater; s++)
        {
            if (P.State[s] != SlotState.Welcomed)
                continue;
            var dx = tx - P.X[s];
            var dy = ty - P.Y[s];
            var d = MathF.Sqrt(dx * dx + dy * dy);
            if (d <= stopAt)
            {
                var a = _rng.NextSingle() * MathF.PI * 2;
                dx = MathF.Cos(a);
                dy = MathF.Sin(a);
                d = 1f;
            }

            P.X[s] = Math.Clamp(P.X[s] + dx / d * ProtocolConstants.StepUnits, 0f, ProtocolConstants.WorldSize);
            P.Y[s] = Math.Clamp(P.Y[s] + dy / d * ProtocolConstants.StepUnits, 0f, ProtocolConstants.WorldSize);
        }
    }

    /// <summary>Free closers that had all four residues (the runtime frees at P1 four ticks after the close).</summary>
    public IEnumerable<int> FreeFinished()
    {
        for (var s = 0; s < World.HighWater; s++)
        {
            if (P.State[s] == SlotState.Closing && Tick - ClosedAt[s] >= 4)
            {
                P.State[s] = SlotState.Free;
                P.Id[s] = 0;
                yield return s;
            }
        }
    }

    public void BuildGrid() => World.Grid.Build(P, World.HighWater);
}
