using ChristmasKrampus.Game;
using ChristmasKrampus.Runtime;
using ChristmasKrampus.Sessions;
using ChristmasKrampus.Terrain;
using ChristmasKrampus.Transport;

namespace ChristmasKrampus.Simulation;

/// <summary>
/// State shared by the whole team: configuration, terrain, the global SoA player table, the hotspot,
/// the grid and record table (P2), the stateless cookie and the packet I/O. Per-session cold state lives
/// in <see cref="Sessions"/>, indexed by slot; each entry is touched only by the slot's owning worker.
/// </summary>
public sealed class World
{
    public World(KrampusConfig config, TerrainMap? terrain, PacketIo? io, CookieJar? cookies = null)
    {
        Config = config;
        Terrain = terrain;
        Io = io;
        Cookies = cookies ?? new CookieJar();
        Players = new PlayerTable(config.SlotCap);
        // Every session row (and its buffers) exists from startup: a join never allocates one.
        Sessions = new Session?[config.SlotCap];
        for (var slot = 0; slot < config.SlotCap; slot++)
            Sessions[slot] = new Session(slot, Visibility.GridVisibility.Words(config.SlotCap));
        Hotspot = new HotspotPath(config.HotspotSeed, terrain);
        SpawnRng = new SplitMix64(config.HotspotSeed ^ SpawnSeedXor);
        Grid = new GridIndex(config.SlotCap);
    }

    /// <summary>Same xor as the old server, so spawns match it for the same seed and join order.</summary>
    internal const ulong SpawnSeedXor = 0xA5A5_5A5A_C3C3_3C3CUL;

    /// <summary>Demo town square. Matches the old server and the market / period 3–4 boss anchor.</summary>
    public const float TownX = 4600f;
    public const float TownY = 5400f;

    /// <summary>Spawn generator. Used only in P2 (worker 0, serial).</summary>
    internal SplitMix64 SpawnRng;

    /// <summary>One past the highest slot any worker has used; set in P2.</summary>
    public int HighWater;

    /// <summary>Next wire player id. Assigned in P2 only (monotonic, never reused).</summary>
    public uint NextPlayerId = 1;

    /// <summary>Set in P2 when the hotspot period advanced this tick: every welcomed player gets HOTSPOT.</summary>
    public bool HotspotChanged;

    /// <summary>The one boss (ADR-011 / ADR-018). Mutated only in P2 on worker 0.</summary>
    internal BossSim Boss;

    /// <summary>Last <see cref="BossSim.StateVersion"/> broadcast as STORY.</summary>
    internal uint LastStoryVersion;

    /// <summary>The cell-ordered grid and STATE record table, rebuilt in P2 and read by every worker in P3.</summary>
    public GridIndex Grid { get; }

    /// <summary>
    /// Uniform spawn onto the legal-spawn mask (ADR-016/017), else layer 0, else anywhere on the open map.
    /// Copied from the old <c>World.DrawUniformSpawn</c>.
    /// </summary>
    internal (float X, float Y) DrawUniformSpawn()
    {
        var size = (float)Contracts.ProtocolConstants.WorldSize;
        var terrain = Terrain;
        var useLegalSpawn = terrain is not null && terrain.HasLegalSpawn;
        for (var attempt = 0; attempt < 100_000; attempt++)
        {
            var u = SpawnRng.NextF64();
            var v = SpawnRng.NextF64();
            var x = Math.Clamp((float)(u * size), 0f, size);
            var y = Math.Clamp((float)(v * size), 0f, size);
            if (terrain is null || (useLegalSpawn ? terrain.AllowsSpawn(x, y) : terrain.Allows(x, y, 0)))
                return (x, y);
        }

        throw new InvalidOperationException(useLegalSpawn
            ? "No legal-spawn cell accepted a spawn draw."
            : "No layer-0 cell accepted a spawn draw.");
    }

    /// <summary>P2: advance the hotspot to <c>tick / 1200</c> (one period at a time) and note a change.</summary>
    internal void AdvanceHotspot(uint tick)
    {
        var period = tick / (uint)Contracts.ProtocolConstants.HotspotPeriodTicks;
        var before = Hotspot.Period;
        Hotspot.Seek(period);
        HotspotChanged = Hotspot.Period != before;
    }

    /// <summary>P2: advance the boss and mark welcomed sessions for STORY when identity, pieces, or defeat changes.</summary>
    internal void SyncBoss(uint tick)
    {
        Boss.Sync(tick);
        ApplyBossHits(tick);
        if (Boss.StateVersion == LastStoryVersion)
            return;
        LastStoryVersion = Boss.StateVersion;
        var high = HighWater;
        for (var slot = 0; slot < high; slot++)
        {
            if (Players.State[slot] == SlotState.Welcomed)
                Sessions[slot]!.NeedsStory = true;
        }
    }

    /// <summary>On the resolve tick, stun every welcomed player standing in the live telegraph.</summary>
    private void ApplyBossHits(uint tick)
    {
        if (!Boss.Spawned || Boss.Defeated || Boss.CastPhase != BossCastPhase.Resolve)
            return;

        var anchor = BossAnchors.ForPeriod(Boss.PeriodIndex);
        var high = HighWater;
        for (var slot = 0; slot < high; slot++)
        {
            if (Players.State[slot] != SlotState.Welcomed)
                continue;
            if (!BossOffense.Hits(Boss.CastId, anchor.X, anchor.Y, Boss.Aim, Players.X[slot], Players.Y[slot], Boss.CastPattern))
                continue;
            Sessions[slot]!.StunUntilTick = tick + BossRoster.StunTicks;
            Players.Dx[slot] = 0f;
            Players.Dy[slot] = 0f;
        }
    }

    public KrampusConfig Config { get; }

    public TerrainMap? Terrain { get; }

    /// <summary>Null when the team runs without a network (unit tests of the runtime only).</summary>
    public PacketIo? Io { get; }

    public CookieJar Cookies { get; }

    public PlayerTable Players { get; }

    internal Session?[] Sessions { get; }

    public HotspotPath Hotspot { get; }

}
