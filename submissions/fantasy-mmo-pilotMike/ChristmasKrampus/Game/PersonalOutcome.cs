namespace ChristmasKrampus.Game;

/// <summary>Payload byte 0 of <c>0xA2</c> PERSONAL. Attacker only.</summary>
internal static class PersonalOutcome
{
    internal const byte Hit = 0;
    internal const byte Miss = 1;
    internal const byte OutOfRange = 2;
    internal const byte Cooldown = 3;
}
