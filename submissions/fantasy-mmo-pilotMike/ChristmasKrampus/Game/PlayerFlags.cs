namespace ChristmasKrampus.Game;

/// <summary>
/// Bits in the <c>STATE</c> and <c>TICK_END</c> flags byte. Bots discard the byte.
/// Bits 1–7 stay 0. <see cref="Engaged"/> is written on <c>TICK_END</c> only.
/// </summary>
internal static class PlayerFlags
{
    internal const byte Engaged = 1;
}
