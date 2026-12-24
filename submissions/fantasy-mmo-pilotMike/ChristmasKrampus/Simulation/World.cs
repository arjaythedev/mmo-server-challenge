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
            Sessions[slot] = new Session(slot);
        Hotspot = new HotspotPath(config.HotspotSeed, terrain);
    }

    public KrampusConfig Config { get; }

    public TerrainMap? Terrain { get; }

    /// <summary>Null when the team runs without a network (unit tests of the runtime only).</summary>
    public PacketIo? Io { get; }

    public CookieJar Cookies { get; }

    public PlayerTable Players { get; }

    internal Session?[] Sessions { get; }

    public HotspotPath Hotspot { get; }

    /// <summary>Unix seconds for the cookie epoch, sampled once per tick by worker 0 at the start barrier.</summary>
    public long UnixSecondsNow;
}
