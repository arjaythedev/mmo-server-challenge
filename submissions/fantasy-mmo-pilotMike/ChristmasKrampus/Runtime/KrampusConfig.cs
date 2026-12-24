using System.Globalization;
using ChristmasKrampus.Contracts;

namespace ChristmasKrampus.Runtime;

/// <summary>
/// Process configuration from the environment. Parsed once in <c>Main</c>; nothing on the tick path reads env.
/// </summary>
public sealed class KrampusConfig
{
    /// <summary>First UDP port. The server binds <c>Port..Port+15</c>.</summary>
    public int Port { get; init; } = 7000;

    /// <summary>splitmix64 seed of the hotspot path (CORE.md).</summary>
    public ulong HotspotSeed { get; init; } = 1;

    /// <summary>Terrain file path, or null for <c>terrain.txt</c> next to the binary (open map if missing).</summary>
    public string? TerrainPath { get; init; }

    /// <summary>Worker threads. Default <see cref="Environment.ProcessorCount"/>; K1 is conformant at 1.</summary>
    public int Workers { get; init; } = 1;

    /// <summary>Pin worker <c>w</c> to <see cref="CpuMap"/>[w] (or CPU w). <c>KRAMPUS_PIN=0</c> disables.</summary>
    public bool Pin { get; init; } = true;

    /// <summary><c>KRAMPUS_CPU_MAP=0,2,4,6,1,3,5,7</c>: CPU per worker. Null means CPU <c>w</c>.</summary>
    public int[]? CpuMap { get; init; }

    /// <summary>TICK_CATCHUP=K (default 1; 0 never skips). Same rule as <c>TickSchedule.NextIndexAfter</c>.</summary>
    public int TickCatchup { get; init; } = 1;

    /// <summary>Hysteresis keep radius (KEEP_RADIUS, default 155; scoring run.sh sets 150).</summary>
    public float KeepRadius { get; init; } = ProtocolConstants.KeepRadius;

    /// <summary>Player slot cap (KRAMPUS_CAP, default 40,000). A CONNECT past the cap is ignored.</summary>
    public int SlotCap { get; init; } = 40_000;

    /// <summary>Socket buffer sizes in bytes (KRAMPUS_RCVBUF / KRAMPUS_SNDBUF).</summary>
    public int RecvBufferBytes { get; init; } = 8 << 20;

    public int SendBufferBytes { get; init; } = 8 << 20;

    /// <summary>KRAMPUS_STATS=1 prints one stats line per 5 s on stdout (default off, like the scoring run).</summary>
    public bool Stats { get; init; }

    public static KrampusConfig FromEnvironment() => FromLookup(Environment.GetEnvironmentVariable);

    /// <summary>Parse from any lookup (tests pass a dictionary).</summary>
    public static KrampusConfig FromLookup(Func<string, string?> env)
    {
        var workers = ParseInt(env("KRAMPUS_WORKERS"), Environment.ProcessorCount);
        if (workers < 1)
            workers = 1;
        if (workers > ProtocolConstants.PortCount)
            workers = ProtocolConstants.PortCount;

        var keep = ProtocolConstants.KeepRadius;
        var keepRaw = env("KEEP_RADIUS");
        if (!string.IsNullOrWhiteSpace(keepRaw)
            && float.TryParse(keepRaw, NumberStyles.Float, CultureInfo.InvariantCulture, out var k)
            && k >= ProtocolConstants.EnterRadius && k <= ProtocolConstants.KeepRadius)
            keep = k;

        return new KrampusConfig
        {
            Port = ParseInt(env("PORT"), 7000),
            HotspotSeed = ulong.TryParse(env("HOTSPOT_SEED"), NumberStyles.Integer, CultureInfo.InvariantCulture, out var seed)
                ? seed
                : 1UL,
            TerrainPath = string.IsNullOrWhiteSpace(env("TERRAIN")) ? null : env("TERRAIN"),
            Workers = workers,
            Pin = env("KRAMPUS_PIN") != "0",
            CpuMap = ParseCpuMap(env("KRAMPUS_CPU_MAP")),
            TickCatchup = Math.Max(0, ParseInt(env("TICK_CATCHUP"), 1)),
            KeepRadius = keep,
            SlotCap = Math.Clamp(ParseInt(env("KRAMPUS_CAP"), 40_000), 64, 1 << 20),
            RecvBufferBytes = ParseInt(env("KRAMPUS_RCVBUF"), 8 << 20),
            SendBufferBytes = ParseInt(env("KRAMPUS_SNDBUF"), 8 << 20),
            Stats = env("KRAMPUS_STATS") == "1",
        };
    }

    private static int ParseInt(string? raw, int fallback) =>
        int.TryParse(raw, NumberStyles.Integer, CultureInfo.InvariantCulture, out var v) ? v : fallback;

    private static int[]? ParseCpuMap(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw))
            return null;
        var parts = raw.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        var map = new int[parts.Length];
        for (var i = 0; i < parts.Length; i++)
        {
            if (!int.TryParse(parts[i], NumberStyles.Integer, CultureInfo.InvariantCulture, out map[i]) || map[i] < 0)
                return null;
        }

        return map.Length == 0 ? null : map;
    }

    public override string ToString() =>
        $"port {Port}-{Port + ProtocolConstants.PortCount - 1} seed {HotspotSeed} workers {Workers} pin {(Pin ? 1 : 0)} "
        + $"cpu_map {(CpuMap is null ? "identity" : string.Join(',', CpuMap))} catchup {TickCatchup} keep {KeepRadius} cap {SlotCap}";
}
