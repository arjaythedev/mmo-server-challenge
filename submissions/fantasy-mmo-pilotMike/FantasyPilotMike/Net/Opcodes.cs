namespace FantasyPilotMike.Net;

/// <summary>Core and transport opcodes. Source: PROTOCOL.md.</summary>
public static class Opcodes
{
    public const byte UdpHello = 1;
    public const byte UdpChallenge = 2;
    public const byte UdpConnect = 3;
    public const byte UdpAccept = 4;
    public const byte UdpData = 5;
    public const byte UdpBye = 6;

    public const byte Hello = 0x01;
    public const byte Move = 0x02;
    public const byte Use = 0x03;
    public const byte Layer = 0x04;

    public const byte Welcome = 0x81;
    public const byte State = 0x82;
    public const byte Leave = 0x83;
    public const byte Info = 0x84;
    public const byte Result = 0x85;
    public const byte Hotspot = 0x86;
    public const byte TickEnd = 0x87;
    public const byte Reject = 0x88;

    public const byte ExtFirst = 0xA0;

    /// <summary>Server to client. Unreliable tail, after STATE and before TICK_END. ADR-013.</summary>
    public const byte Boss = 0xA0;

    /// <summary>Client to server. Reliable. Ignored until the aimed-cast loop. ADR-013.</summary>
    public const byte Cast = 0xA1;

    /// <summary>Server to client. Reliable, attacker only. Not sent until the aimed-cast loop. ADR-013.</summary>
    public const byte Personal = 0xA2;

    /// <summary>Server to client. Reliable. Boss story state (identity, pieces, defeated). ADR-018.</summary>
    public const byte Story = 0xA3;

    /// <summary>Client to server. Reliable. Demo teleport to the town square. Empty payload.</summary>
    public const byte Teleport = 0xA4;

    public const int HelloMinBytes = 32;
    public const int ChallengeBytes = 17;
    public const int ConnectBytes = 17;
    public const int AcceptBytes = 13;
    public const int ByeBytes = 5;
}
