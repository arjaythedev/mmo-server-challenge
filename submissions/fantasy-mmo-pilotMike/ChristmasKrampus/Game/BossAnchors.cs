namespace ChristmasKrampus.Game;

/// <summary>
/// Fixed boss period anchors (ADR-015). Period 4 phase 1 (Krampus) shares the
/// period-4 anchor. The core hotspot stays separate and is the present shower.
/// Public so tools/GenProtocolJs can export the table to web/protocol.js.
/// </summary>
public static class BossAnchors
{
    public readonly record struct Anchor(float X, float Y);

    private static readonly Anchor[] Anchors =
    [
        new(5000f, 4350f), // 0 Goblin King: open snow just south of the center pad/hotspot bubble
        new(5000f, 5650f), // 1 Arakokra: open snow north of the center pad
        new(5400f, 4600f), // 2 Medusa: frozen mere center
        new(4600f, 5400f), // 3 Tannenbaum: tree at the square center
        new(4600f, 5400f), // 4 Santa / Krampus: market / square
    ];

    public static ReadOnlySpan<Anchor> All => Anchors;

    public static Anchor ForPeriod(byte periodIndex) => Anchors[periodIndex];
}
