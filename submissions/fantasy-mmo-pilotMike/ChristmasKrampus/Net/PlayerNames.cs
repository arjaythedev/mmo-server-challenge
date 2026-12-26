using System.Text;

namespace ChristmasKrampus.Net;

/// <summary>Game HELLO name rules from PROTOCOL.md / Plan.md section 8.</summary>
public static class PlayerNames
{
    public static string Sanitize(ReadOnlySpan<byte> utf8Name, uint playerId)
    {
        string raw;
        try
        {
            raw = Encoding.UTF8.GetString(utf8Name);
        }
        catch (ArgumentException)
        {
            return DefaultName(playerId);
        }

        return Sanitize(raw, playerId);
    }

    public static string Sanitize(string raw, uint playerId)
    {
        Span<char> buf = stackalloc char[raw.Length];
        var n = 0;
        foreach (var c in raw)
        {
            if (IsAllowed(c))
                buf[n++] = c;
        }

        if (n == 0 || n > 16)
            return DefaultName(playerId);

        return new string(buf[..n]);
    }

    public static string DefaultName(uint playerId) => $"p{playerId}";

    private static bool IsAllowed(char c) =>
        c is (>= 'A' and <= 'Z') or (>= 'a' and <= 'z') or (>= '0' and <= '9') or ' ' or '_' or '-' or '.';
}
