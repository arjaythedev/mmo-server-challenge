namespace FantasyPilotMike.Simulation;

public readonly record struct SessionSnapshot(
    uint SessionId,
    uint PlayerId,
    SessionPhase Phase,
    float X,
    float Y,
    string Name,
    float Dx = 0f,
    float Dy = 0f,
    uint LastMoveSeq = 0,
    byte Layer = 0,
    ulong Balance = 0);
